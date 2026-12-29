use std::time::{Duration, Instant};

use nndesk_application::ports::transport::{PeerAddress, RelayPolicy};
use nndesk_domain::EndpointIdentity;
use nndesk_transport::EndpointConfig;
use thiserror::Error;

use crate::handshake::{AuthError, client_authenticate_pairing_code};
use crate::message::LinkMessage;
use crate::server::{ServerError, ServerHealth, endpoint_config_from_health};
use crate::transport::{PathSnapshot, PocketEndpoint, PocketSession, TransportError};

#[derive(Debug, Error)]
pub enum ClientError {
    #[error("server configuration: {0}")]
    Server(#[from] ServerError),
    #[error("transport: {0}")]
    Transport(#[from] TransportError),
    #[error("authentication: {0}")]
    Auth(#[from] AuthError),
    #[error("invalid host EndpointId: {0}")]
    InvalidEndpoint(String),
    #[error("authentication timed out")]
    AuthTimeout,
}

/// 局域网直连尝试的时间上限；超时即放弃并回退到中继引导。
const LAN_FIRST_BUDGET: Duration = Duration::from_secs(3);
/// 鉴权握手的时间上限；握手卡在不通的路径上时尽快失败重试，而不是等空闲超时。
const AUTH_TIMEOUT: Duration = Duration::from_secs(8);

/// 手机端一条已鉴权的 DSH 逻辑会话；端点身份与会话一起存活到关闭。
pub struct ClientConnection {
    endpoint: PocketEndpoint,
    session: PocketSession,
}

impl ClientConnection {
    pub fn session(&self) -> &PocketSession {
        &self.session
    }

    pub fn session_mut(&mut self) -> &mut PocketSession {
        &mut self.session
    }

    pub fn local_endpoint_id(&self) -> EndpointIdentity {
        self.endpoint.local_endpoint_id()
    }

    pub fn path_snapshot(&self) -> PathSnapshot {
        self.session.path_snapshot()
    }

    pub fn set_auto_upgrade(&mut self, enabled: bool) {
        self.session.set_auto_upgrade(enabled);
    }

    pub fn request_upgrade(&mut self) -> bool {
        self.session.request_upgrade()
    }

    pub async fn send_text(&mut self, text: impl AsRef<str>) -> Result<u64, TransportError> {
        self.session.send_text(text).await
    }

    pub async fn send_binary(
        &mut self,
        payload: impl Into<bytes::Bytes>,
    ) -> Result<u64, TransportError> {
        self.session.send_binary(payload).await
    }

    pub async fn send_link(&mut self, message: LinkMessage) -> Result<u64, TransportError> {
        self.session.send_link(message).await
    }

    pub async fn recv_link(&mut self) -> Result<Option<LinkMessage>, TransportError> {
        self.session.recv_link().await
    }

    pub async fn shutdown(self, budget: Duration) -> Result<(), TransportError> {
        self.session.close("client closing", budget).await?;
        self.endpoint.shutdown(Instant::now() + budget).await
    }
}

/// 使用已构造的端点配置发起连接并完成 DSH 配对码鉴权；任一步失败都归还端点占用的套接字。
pub async fn connect_using_config(
    config: EndpointConfig,
    target: PeerAddress,
    pairing_code: &str,
    deadline: Instant,
) -> Result<ClientConnection, ClientError> {
    let endpoint = PocketEndpoint::bind(config).await?;
    let mut session = match endpoint.connect(target, deadline).await {
        Ok(session) => session,
        Err(error) => {
            let _ = endpoint
                .shutdown(Instant::now() + Duration::from_millis(300))
                .await;
            return Err(error.into());
        }
    };
    match tokio::time::timeout(
        AUTH_TIMEOUT,
        client_authenticate_pairing_code(&mut session, pairing_code),
    )
    .await
    {
        Ok(Ok(())) => Ok(ClientConnection { endpoint, session }),
        Ok(Err(error)) => {
            let _ = session
                .close("authentication failed", Duration::from_millis(300))
                .await;
            let _ = endpoint
                .shutdown(Instant::now() + Duration::from_millis(300))
                .await;
            Err(error.into())
        }
        Err(_) => {
            let _ = session
                .close("authentication timed out", Duration::from_millis(300))
                .await;
            let _ = endpoint
                .shutdown(Instant::now() + Duration::from_millis(300))
                .await;
            Err(ClientError::AuthTimeout)
        }
    }
}

/// 仅通过局域网 mDNS 发现并直连主机，不依赖公网中继与健康接口。
///
/// 冷启动时中继引导可能选中一条实际不通的路径，鉴权数据在空闲超时后才失败；同网段内优先
/// 直连可绕开这条坏路径，直连不通时由调用方回退到中继。
#[allow(clippy::field_reassign_with_default)]
pub async fn connect_lan_first(
    secret_key: [u8; 32],
    host_endpoint_id: &str,
    pairing_code: &str,
    deadline: Instant,
) -> Result<ClientConnection, ClientError> {
    let endpoint_id = EndpointIdentity::parse(host_endpoint_id)
        .map_err(|error| ClientError::InvalidEndpoint(error.to_string()))?;
    let mut config = EndpointConfig::default();
    config.secret_key = Some(secret_key);
    config.relay_policy = RelayPolicy::Disabled;
    config.enable_mdns = true;
    config.accept_incoming = false;
    config.online_timeout = Duration::ZERO;
    config.enable_domestic_stun_probe = false;
    apply_keep_alive(&mut config);
    let target = PeerAddress {
        endpoint_id,
        direct_addrs: Vec::new(),
        relay_url: None,
    };
    let lan_deadline = deadline.min(Instant::now() + LAN_FIRST_BUDGET);
    connect_using_config(config, target, pairing_code, lan_deadline).await
}

/// 读取 health 通告后连接指定主机；`relay_only = true` 时只走中继。
pub async fn connect_client(
    secret_key: [u8; 32],
    health: &ServerHealth,
    relay_only: bool,
    host_endpoint_id: &str,
    pairing_code: &str,
    deadline: Instant,
) -> Result<ClientConnection, ClientError> {
    connect_client_with_addrs(
        secret_key,
        health,
        relay_only,
        host_endpoint_id,
        pairing_code,
        Vec::new(),
        deadline,
    )
    .await
}

/// 与 [`connect_client`] 相同，但带上已知的主机直连地址，跳过 mDNS 发现。
pub async fn connect_client_with_addrs(
    secret_key: [u8; 32],
    health: &ServerHealth,
    relay_only: bool,
    host_endpoint_id: &str,
    pairing_code: &str,
    direct_addrs: Vec<String>,
    deadline: Instant,
) -> Result<ClientConnection, ClientError> {
    let endpoint_id = EndpointIdentity::parse(host_endpoint_id)
        .map_err(|error| ClientError::InvalidEndpoint(error.to_string()))?;
    let mut config = endpoint_config_from_health(health, secret_key, relay_only)?;
    config.accept_incoming = false;
    apply_keep_alive(&mut config);
    let target = PeerAddress {
        endpoint_id,
        direct_addrs,
        relay_url: health.relay_url.clone(),
    };
    connect_using_config(config, target, pairing_code, deadline).await
}

/// 将当前阶段的心跳强度写入端点配置；停心跳时把 OOB 维护降到 30 秒一次。
fn apply_keep_alive(config: &mut EndpointConfig) {
    let interval = crate::keep_alive_ms();
    config.keep_alive_ms = interval;
    config.oob_timing.direct_heartbeat_interval = if interval == 0 {
        Duration::from_secs(30)
    } else {
        Duration::from_millis(interval).min(Duration::from_millis(250))
    };
}
