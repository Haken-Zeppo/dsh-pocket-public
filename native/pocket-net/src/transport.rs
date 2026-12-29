use std::time::{Duration, Instant};

use bytes::Bytes;
use nndesk_application::ports::transport::{PeerAddress, PeerTransport, TransportEndpoint};
use nndesk_domain::{EndpointIdentity, P2pUpgradePhase, TransportPathKind};
use nndesk_protocol::{ControlMessage, FEAT_OOB_P2P_UPGRADE, FEAT_TRAVERSAL_V2};
use nndesk_transport::{EndpointConfig, IrohPeerTransport, IrohTransportEndpoint};
use thiserror::Error;

use crate::cutover::{CutoverError, Delivery, DeliveryCursor};
use crate::message::{LinkMessage, MessageError, MessageKind, SequencedLinkFrame};

pub const DSH_FEATURE_BITS: u64 = FEAT_OOB_P2P_UPGRADE | FEAT_TRAVERSAL_V2;

#[derive(Debug, Error)]
pub enum TransportError {
    #[error("DSH Pocket transport: {0}")]
    Upstream(String),
    #[error("message frame: {0}")]
    Message(#[from] MessageError),
    #[error("delivery cursor: {0}")]
    Cutover(#[from] CutoverError),
    #[error("peer closed the DSH session")]
    Closed,
    #[error("unexpected control message during DSH link receive")]
    UnexpectedControl,
}

fn upstream(error: nndesk_application::AppError) -> TransportError {
    TransportError::Upstream(error.to_string())
}

/// 当前线缆路径与升级阶段的快照，值来自上游 `PeerTransport::stats`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PathSnapshot {
    pub path_kind: TransportPathKind,
    pub rtt_ms: u32,
    pub remote_addr: Option<String>,
    pub upgrade_phase: P2pUpgradePhase,
    pub diagnostic: String,
}

/// Iroh 端点的薄适配：配置、寻址和连接生命周期都交给固定版本的传输实现。
pub struct PocketEndpoint {
    inner: IrohTransportEndpoint,
}

impl PocketEndpoint {
    pub async fn bind(config: EndpointConfig) -> Result<Self, TransportError> {
        let inner = IrohTransportEndpoint::bind(config)
            .await
            .map_err(upstream)?;
        Ok(Self { inner })
    }

    pub fn local_endpoint_id(&self) -> EndpointIdentity {
        self.inner.local_endpoint_id()
    }

    pub fn local_peer_address(&self) -> Result<PeerAddress, TransportError> {
        self.inner.local_peer_address().map_err(upstream)
    }

    pub async fn connect(
        &self,
        target: PeerAddress,
        deadline: Instant,
    ) -> Result<PocketSession, TransportError> {
        let peer = self
            .inner
            .connect_peer(target, deadline)
            .await
            .map_err(upstream)?;
        PocketSession::start(peer, true).await
    }

    pub async fn accept(&self) -> Result<PocketSession, TransportError> {
        let peer = self.inner.accept_peer().await.map_err(upstream)?;
        PocketSession::start(peer, false).await
    }

    pub async fn shutdown(&self, deadline: Instant) -> Result<(), TransportError> {
        self.inner.shutdown(deadline).await.map_err(upstream)
    }
}

/// 一条逻辑 DSH 会话的传输适配。
///
/// DSH 链接消息被封装成 `ControlMessage::DshLink`，因此在直连切换时直接复用上游
/// `ControlPlane` 的切换栅栏、累计回执和有界重放；这个结构不再自行重传字节。
pub struct PocketSession {
    peer: IrohPeerTransport,
    delivery: DeliveryCursor,
    next_seq: u64,
    initiator: bool,
    auto_upgrade: bool,
    remote_bits: Option<u64>,
    upgrade_started: bool,
}

impl PocketSession {
    async fn start(peer: IrohPeerTransport, initiator: bool) -> Result<Self, TransportError> {
        let session = Self {
            peer,
            delivery: DeliveryCursor::new(),
            next_seq: 0,
            initiator,
            auto_upgrade: true,
            remote_bits: None,
            upgrade_started: false,
        };
        session
            .peer
            .send_control(&ControlMessage::PeerCapabilitiesExt {
                feature_bits: DSH_FEATURE_BITS,
                hw_encode: false,
                capture_backend: "dsh-pocket".to_owned(),
            })
            .await
            .map_err(upstream)?;
        Ok(session)
    }

    pub fn remote_endpoint_id(&self) -> EndpointIdentity {
        self.peer.remote_endpoint_id()
    }

    pub fn next_sequence(&self) -> u64 {
        self.next_seq
    }

    pub fn delivered_sequence(&self) -> u64 {
        self.delivery.delivered()
    }

    pub fn set_auto_upgrade(&mut self, enabled: bool) {
        self.auto_upgrade = enabled;
    }

    pub fn path_snapshot(&self) -> PathSnapshot {
        let stats = self.peer.stats();
        PathSnapshot {
            path_kind: stats.path_kind,
            rtt_ms: stats.rtt_ms,
            remote_addr: stats.remote_addr,
            upgrade_phase: stats.p2p_upgrade_phase,
            diagnostic: stats.p2p_diagnostics,
        }
    }

    pub fn request_upgrade(&mut self) -> bool {
        let started = self.peer.trigger_p2p_upgrade();
        self.upgrade_started |= started;
        started
    }

    /// 将一条 DSH 文本或二进制消息送入上游可靠控制面。
    pub async fn send_link(&mut self, message: LinkMessage) -> Result<u64, TransportError> {
        let seq = self.next_seq;
        let frame = SequencedLinkFrame::new(seq, message).encode();
        self.peer
            .send_control(&ControlMessage::DshLink {
                payload: frame.to_vec(),
            })
            .await
            .map_err(upstream)?;
        self.next_seq = seq.checked_add(1).expect("sequence space exhausted");
        Ok(seq)
    }

    pub async fn send_text(&mut self, text: impl AsRef<str>) -> Result<u64, TransportError> {
        let message = LinkMessage::new(
            MessageKind::Text,
            Bytes::copy_from_slice(text.as_ref().as_bytes()),
        )?;
        self.send_link(message).await
    }

    pub async fn send_binary(&mut self, payload: impl Into<Bytes>) -> Result<u64, TransportError> {
        let message = LinkMessage::new(MessageKind::Binary, payload.into())?;
        self.send_link(message).await
    }

    /// 接收下一条 DSH 消息；期间收到能力、升级信令和其它控制消息在内部消费。
    pub async fn recv_link(&mut self) -> Result<Option<LinkMessage>, TransportError> {
        loop {
            let Some(control) = self.peer.recv_control().await.map_err(upstream)? else {
                return Ok(None);
            };
            match control {
                ControlMessage::DshLink { payload } => {
                    let frame = SequencedLinkFrame::decode(&payload)?;
                    match self.delivery.receive(frame)? {
                        Delivery::Delivered(frame) => return Ok(Some(frame.into_message())),
                        Delivery::Duplicate => continue,
                    }
                }
                ControlMessage::PeerCapabilitiesExt { feature_bits, .. } => {
                    self.remote_bits = Some(feature_bits);
                    self.peer.configure_p2p_upgrade(feature_bits);
                    self.maybe_start_upgrade();
                }
                other => {
                    let _ = self.peer.route_p2p_control(&other);
                }
            }
        }
    }

    fn maybe_start_upgrade(&mut self) {
        if !self.initiator || !self.auto_upgrade || self.upgrade_started {
            return;
        }
        let Some(bits) = self.remote_bits else {
            return;
        };
        if bits & FEAT_OOB_P2P_UPGRADE == 0 {
            return;
        }
        if self.peer.trigger_p2p_upgrade() {
            self.upgrade_started = true;
        }
    }

    pub async fn close(self, reason: &str, budget: Duration) -> Result<(), TransportError> {
        self.peer
            .close(reason, Instant::now() + budget)
            .await
            .map_err(upstream)
    }
}
