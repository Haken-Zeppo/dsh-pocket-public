use bytes::{BufMut, Bytes, BytesMut};
use thiserror::Error;

/// 一条已排序链接消息的定长头：seq(8) + kind(1) + payload 长度(4)。
pub const WIRE_HEADER_BYTES: usize = 13;
/// 当前文件块上限为 256 KiB，为控制消息留余量后限制单条消息最大 1 MiB。
pub const MAX_PAYLOAD_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum MessageKind {
    Text = 1,
    Binary = 2,
}

impl MessageKind {
    pub fn from_byte(value: u8) -> Result<Self, MessageError> {
        match value {
            1 => Ok(Self::Text),
            2 => Ok(Self::Binary),
            other => Err(MessageError::UnknownKind(other)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkMessage {
    kind: MessageKind,
    payload: Bytes,
}

impl LinkMessage {
    pub fn new(kind: MessageKind, payload: impl Into<Bytes>) -> Result<Self, MessageError> {
        let payload = payload.into();
        if payload.len() > MAX_PAYLOAD_BYTES {
            return Err(MessageError::PayloadTooLarge {
                actual: payload.len(),
                limit: MAX_PAYLOAD_BYTES,
            });
        }
        Ok(Self { kind, payload })
    }

    pub fn kind(&self) -> MessageKind {
        self.kind
    }

    pub fn payload(&self) -> &[u8] {
        &self.payload
    }

    pub fn into_payload(self) -> Bytes {
        self.payload
    }
}

/// 越过 QUIC 流的应用消息边界；序号属于整个逻辑会话，不随连接切换归零。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SequencedLinkFrame {
    seq: u64,
    message: LinkMessage,
}

impl SequencedLinkFrame {
    pub fn new(seq: u64, message: LinkMessage) -> Self {
        Self { seq, message }
    }

    pub fn seq(&self) -> u64 {
        self.seq
    }

    pub fn message(&self) -> &LinkMessage {
        &self.message
    }

    pub fn into_message(self) -> LinkMessage {
        self.message
    }

    pub fn encoded_len(&self) -> usize {
        WIRE_HEADER_BYTES + self.message.payload.len()
    }

    pub fn encode(&self) -> Bytes {
        let mut out = BytesMut::with_capacity(self.encoded_len());
        out.put_u64(self.seq);
        out.put_u8(self.message.kind as u8);
        let payload_len =
            u32::try_from(self.message.payload.len()).expect("payload was bounded at construction");
        out.put_u32(payload_len);
        out.put_slice(&self.message.payload);
        out.freeze()
    }

    pub fn decode(data: &[u8]) -> Result<Self, MessageError> {
        if data.len() < WIRE_HEADER_BYTES {
            return Err(MessageError::TruncatedHeader);
        }
        let seq = u64::from_be_bytes(data[..8].try_into().expect("slice is eight bytes"));
        let kind = MessageKind::from_byte(data[8])?;
        let declared =
            u32::from_be_bytes(data[9..13].try_into().expect("slice is four bytes")) as usize;
        if declared > MAX_PAYLOAD_BYTES {
            return Err(MessageError::PayloadTooLarge {
                actual: declared,
                limit: MAX_PAYLOAD_BYTES,
            });
        }
        let total = WIRE_HEADER_BYTES + declared;
        if data.len() < total {
            return Err(MessageError::TruncatedPayload {
                declared,
                available: data.len() - WIRE_HEADER_BYTES,
            });
        }
        if data.len() > total {
            return Err(MessageError::TrailingBytes {
                extra: data.len() - total,
            });
        }
        let message = LinkMessage::new(kind, Bytes::copy_from_slice(&data[WIRE_HEADER_BYTES..]))?;
        Ok(Self { seq, message })
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum MessageError {
    #[error("payload is {actual} bytes, limit is {limit}")]
    PayloadTooLarge { actual: usize, limit: usize },
    #[error("unknown message kind {0}")]
    UnknownKind(u8),
    #[error("sequenced frame header is truncated")]
    TruncatedHeader,
    #[error("payload declares {declared} bytes but only {available} are available")]
    TruncatedPayload { declared: usize, available: usize },
    #[error("frame has {extra} trailing bytes")]
    TrailingBytes { extra: usize },
}

/// 从可能被任意分片的字节流中取出完整消息；不完整时保留缓冲并等待更多数据。
#[derive(Debug, Default)]
pub struct FrameDecoder {
    buffer: BytesMut,
}

impl FrameDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn buffered_len(&self) -> usize {
        self.buffer.len()
    }

    pub fn push(&mut self, bytes: &[u8]) {
        self.buffer.extend_from_slice(bytes);
    }

    pub fn next_frame(&mut self) -> Result<Option<SequencedLinkFrame>, MessageError> {
        if self.buffer.len() < WIRE_HEADER_BYTES {
            return Ok(None);
        }
        let kind = MessageKind::from_byte(self.buffer[8])?;
        let declared =
            u32::from_be_bytes(self.buffer[9..13].try_into().expect("slice is four bytes"))
                as usize;
        if declared > MAX_PAYLOAD_BYTES {
            return Err(MessageError::PayloadTooLarge {
                actual: declared,
                limit: MAX_PAYLOAD_BYTES,
            });
        }
        let total = WIRE_HEADER_BYTES + declared;
        if self.buffer.len() < total {
            return Ok(None);
        }
        let bytes = self.buffer.split_to(total).freeze();
        let seq = u64::from_be_bytes(bytes[..8].try_into().expect("slice is eight bytes"));
        let message = LinkMessage::new(kind, bytes.slice(WIRE_HEADER_BYTES..))?;
        Ok(Some(SequencedLinkFrame::new(seq, message)))
    }
}
