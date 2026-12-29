//! DSH Pocket 原生链路的消息与切路最小核心。
//!
//! 端点、打洞和 dsh-pocket-relay 使用固定版本的传输依赖；这个 crate 只承载 DSH 自己的
//! 协议隔离、鉴权摘要和跨连接消息续传，不复制远程桌面业务模块。

pub mod auth;
pub mod bridge;
pub mod client;
pub mod cutover;
pub mod handshake;
pub mod identity;
pub mod message;
pub mod server;
pub mod transport;

use std::sync::atomic::{AtomicU64, Ordering};

/// QUIC 应用层心跳间隔（毫秒）；0 表示停止应用层心跳。
/// 由原生层按应用前后台阶段设置，新端点构建时读取。
static KEEP_ALIVE_MS: AtomicU64 = AtomicU64::new(5_000);

pub fn set_keep_alive_ms(ms: u64) {
    KEEP_ALIVE_MS.store(ms, Ordering::Relaxed);
}

pub fn keep_alive_ms() -> u64 {
    KEEP_ALIVE_MS.load(Ordering::Relaxed)
}

pub use auth::{
    AUTH_DOMAIN, AuthMethod, TRUSTED_PEER_CREDENTIAL, is_valid_pairing_code, proof, proof_for,
    verify,
};
pub use bridge::{BridgeError, BridgeExit, close_bridge_socket, connect_bridge, pump_bridge};
pub use client::{
    ClientConnection, ClientError, connect_client, connect_client_with_addrs, connect_lan_first,
    connect_using_config,
};
pub use cutover::{CutoverError, Delivery, DeliveryCursor, ReplayLimits, ReplayWindow};
pub use handshake::{
    AuthError, client_authenticate_pairing_code, client_authenticate_trusted_peer,
    host_authenticate, host_methods,
};
pub use identity::{IdentityError, load_or_create_secret};
pub use message::{
    FrameDecoder, LinkMessage, MAX_PAYLOAD_BYTES, MessageError, MessageKind, SequencedLinkFrame,
    WIRE_HEADER_BYTES,
};
pub use server::{
    ServerError, ServerHealth, endpoint_config_from_health, fetch_health, fetch_health_cached,
};
pub use transport::{
    DSH_FEATURE_BITS, PathSnapshot, PocketEndpoint, PocketSession, TransportError,
};

/// DSH Pocket 的 ALPN；与传输依赖原有的 ALPN 相互隔离。
pub const POCKET_ALPN: &[u8] = b"dshpocket/1";
