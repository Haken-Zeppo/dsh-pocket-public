use std::collections::VecDeque;

use thiserror::Error;

use crate::message::{LinkMessage, SequencedLinkFrame, WIRE_HEADER_BYTES};

/// 重放缓存的硬上限，与传输层控制流的 256 条 / 8 MiB 默认值一致。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReplayLimits {
    pub max_messages: usize,
    pub max_bytes: usize,
}

impl ReplayLimits {
    pub const UPSTREAM_DEFAULT: Self = Self {
        max_messages: 256,
        max_bytes: 8 * 1024 * 1024,
    };
}

impl Default for ReplayLimits {
    fn default() -> Self {
        Self::UPSTREAM_DEFAULT
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum CutoverError {
    #[error(
        "replay window is full: {messages} messages / {bytes} bytes, incoming {incoming_bytes} bytes"
    )]
    WindowFull {
        messages: usize,
        bytes: usize,
        incoming_bytes: usize,
    },
    #[error("message of {bytes} bytes exceeds replay byte limit {limit}")]
    MessageTooLarge { bytes: usize, limit: usize },
    #[error("acknowledged delivery {delivered} is ahead of next sequence {next_seq}")]
    AckAhead { delivered: u64, next_seq: u64 },
    #[error("receiver is only at {delivered}, but resume asks to start at {acknowledged}")]
    ResumeAckAhead { delivered: u64, acknowledged: u64 },
    #[error("received sequence {received}, expected {expected}")]
    SequenceGap { expected: u64, received: u64 },
}

/// 发送端日志：每个逻辑消息按序号保存，直到收到接收端的累计确认。
///
/// 它不负责定时重传或拥塞控制；这些由 QUIC 处理。切路时调用方用
/// [`ReplayWindow::pending_frames`] 在新连接上重放未确认消息。
#[derive(Debug)]
pub struct ReplayWindow {
    limits: ReplayLimits,
    acknowledged: u64,
    next_seq: u64,
    pending: VecDeque<SequencedLinkFrame>,
    pending_bytes: usize,
}

impl ReplayWindow {
    pub fn new(limits: ReplayLimits) -> Self {
        Self {
            limits,
            acknowledged: 0,
            next_seq: 0,
            pending: VecDeque::new(),
            pending_bytes: 0,
        }
    }

    pub fn limits(&self) -> ReplayLimits {
        self.limits
    }

    pub fn acknowledged(&self) -> u64 {
        self.acknowledged
    }

    pub fn next_seq(&self) -> u64 {
        self.next_seq
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    pub fn pending_bytes(&self) -> usize {
        self.pending_bytes
    }

    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    /// 将消息登记到发送日志并返回带会话序号的完整线缆帧。
    ///
    /// 满额时返回 [`CutoverError::WindowFull`]。当前实现选择与上游一致的策略：
    /// 调用方关闭直连写端并回退旧主连接重放，而不是无限缓存或阻塞。
    pub fn enqueue(&mut self, message: LinkMessage) -> Result<SequencedLinkFrame, CutoverError> {
        let frame_len = WIRE_HEADER_BYTES + message.payload().len();
        if frame_len > self.limits.max_bytes {
            return Err(CutoverError::MessageTooLarge {
                bytes: frame_len,
                limit: self.limits.max_bytes,
            });
        }
        let next_bytes =
            self.pending_bytes
                .checked_add(frame_len)
                .ok_or(CutoverError::WindowFull {
                    messages: self.pending.len(),
                    bytes: self.pending_bytes,
                    incoming_bytes: frame_len,
                })?;
        if self.pending.len() >= self.limits.max_messages || next_bytes > self.limits.max_bytes {
            return Err(CutoverError::WindowFull {
                messages: self.pending.len(),
                bytes: self.pending_bytes,
                incoming_bytes: frame_len,
            });
        }
        let next_seq = self.next_seq;
        let frame = SequencedLinkFrame::new(next_seq, message);
        self.next_seq = next_seq.checked_add(1).expect("sequence space exhausted");
        self.pending_bytes = next_bytes;
        self.pending.push_back(frame.clone());
        Ok(frame)
    }

    /// 应用接收端的累计确认，返回释放的缓存字节数。
    ///
    /// 重复或乱序到来的旧确认不会倒回确认游标；确认超过已发送序号则拒绝。
    pub fn acknowledge(&mut self, delivered: u64) -> Result<usize, CutoverError> {
        if delivered < self.acknowledged {
            return Ok(0);
        }
        if delivered > self.next_seq {
            return Err(CutoverError::AckAhead {
                delivered,
                next_seq: self.next_seq,
            });
        }
        let remove = usize::try_from(delivered - self.acknowledged)
            .expect("pending count must fit in memory");
        let mut released = 0usize;
        for _ in 0..remove {
            let frame = self
                .pending
                .pop_front()
                .expect("acknowledged range stays contiguous");
            released += frame.encoded_len();
        }
        self.pending_bytes -= released;
        self.acknowledged = delivered;
        Ok(released)
    }

    /// 返回从累计确认位置开始的全部未确认帧；它们必须在新的逻辑承载上按序重放。
    pub fn pending_frames(&self) -> Vec<SequencedLinkFrame> {
        self.pending.iter().cloned().collect()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Delivery {
    Delivered(SequencedLinkFrame),
    Duplicate,
}

/// 接收端游标：只按序交付，旧连接或重放中的已交付消息被识别为重复。
#[derive(Debug, Default)]
pub struct DeliveryCursor {
    delivered: u64,
}

impl DeliveryCursor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn delivered(&self) -> u64 {
        self.delivered
    }

    /// 接收端回给发送端的累计确认：已连续交付的消息数。
    pub fn receipt(&self) -> u64 {
        self.delivered
    }

    /// 切换到新承载前声明从哪个累计确认位置开始重放。
    ///
    /// 接收端可能已经交付了更多消息，重放前缀随后会由 [`DeliveryCursor::receive`] 识别为重复；
    /// 若声明的位置超过本端实际交付位置，说明状态不一致，必须拒绝而不能跳过未交付消息。
    pub fn on_resume(&mut self, acknowledged: u64) -> Result<u64, CutoverError> {
        if acknowledged > self.delivered {
            return Err(CutoverError::ResumeAckAhead {
                delivered: self.delivered,
                acknowledged,
            });
        }
        Ok(self.delivered - acknowledged)
    }

    pub fn receive(&mut self, frame: SequencedLinkFrame) -> Result<Delivery, CutoverError> {
        if frame.seq() < self.delivered {
            return Ok(Delivery::Duplicate);
        }
        if frame.seq() > self.delivered {
            return Err(CutoverError::SequenceGap {
                expected: self.delivered,
                received: frame.seq(),
            });
        }
        self.delivered += 1;
        Ok(Delivery::Delivered(frame))
    }
}
