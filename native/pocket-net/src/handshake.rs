use nndesk_domain::EndpointIdentity;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::auth::{self, AuthMethod, TRUSTED_PEER_CREDENTIAL};
use crate::message::{LinkMessage, MessageError, MessageKind};
use crate::transport::{PocketSession, TransportError};

const MAX_AUTH_FRAME_BYTES: usize = 4096;

#[derive(Debug, Error)]
pub enum AuthError {
    #[error("transport during authentication: {0}")]
    Transport(#[from] TransportError),
    #[error("authentication frame: {0}")]
    Message(#[from] MessageError),
    #[error("peer closed before authentication completed")]
    Closed,
    #[error("invalid authentication frame: {0}")]
    InvalidFrame(String),
    #[error("pairing code is missing or has an invalid format")]
    InvalidPairingCode,
    #[error("authentication method is not available: {0:?}")]
    MethodUnavailable(AuthMethod),
    #[error("peer rejected authentication: {0}")]
    Rejected(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum AuthFrame {
    Challenge {
        server_nonce: [u8; 32],
        methods: Vec<AuthMethod>,
    },
    Response {
        method: AuthMethod,
        client_nonce: [u8; 16],
        proof: [u8; 32],
    },
    Result {
        accepted: bool,
        reason: Option<String>,
    },
}

/// 主机端可用的鉴权方式：配对码始终可用；同账号信任只对已核验的 TLS EndpointId 开放。
pub fn host_methods(
    remote: EndpointIdentity,
    trusted_peers: &[EndpointIdentity],
) -> Vec<AuthMethod> {
    let mut methods = vec![AuthMethod::PairingCode];
    if trusted_peers.contains(&remote) {
        methods.push(AuthMethod::TrustedPeer);
    }
    methods
}

async fn send(session: &mut PocketSession, frame: &AuthFrame) -> Result<(), AuthError> {
    let payload =
        serde_json::to_vec(frame).map_err(|error| AuthError::InvalidFrame(error.to_string()))?;
    let payload = LinkMessage::new(MessageKind::Text, payload)?;
    session.send_link(payload).await?;
    Ok(())
}

async fn receive(session: &mut PocketSession) -> Result<AuthFrame, AuthError> {
    let message = session.recv_link().await?.ok_or(AuthError::Closed)?;
    if message.kind() != MessageKind::Text || message.payload().len() > MAX_AUTH_FRAME_BYTES {
        return Err(AuthError::InvalidFrame(
            "authentication requires a bounded text frame".to_owned(),
        ));
    }
    serde_json::from_slice(message.payload())
        .map_err(|error| AuthError::InvalidFrame(error.to_string()))
}

fn random_bytes<const N: usize>() -> Result<[u8; N], AuthError> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes)
        .map_err(|error| AuthError::InvalidFrame(format!("random source failed: {error}")))?;
    Ok(bytes)
}

/// 主机先发挑战，再核验客户端证明，只有成功才返回 `Ok(method)`。
///
/// 一次连接只有一次响应机会；暴力猜测防护与超时由调用方在会话外层实施。
pub async fn host_authenticate(
    session: &mut PocketSession,
    pairing_code: &str,
    trusted_peers: &[EndpointIdentity],
) -> Result<AuthMethod, AuthError> {
    if !auth::is_valid_pairing_code(pairing_code) {
        return Err(AuthError::InvalidPairingCode);
    }
    let methods = host_methods(session.remote_endpoint_id(), trusted_peers);
    let server_nonce = random_bytes::<32>()?;
    send(
        session,
        &AuthFrame::Challenge {
            server_nonce,
            methods: methods.clone(),
        },
    )
    .await?;

    let response = match receive(session).await? {
        AuthFrame::Response {
            method,
            client_nonce,
            proof,
        } if methods.contains(&method) => (method, client_nonce, proof),
        AuthFrame::Response { method, .. } => return Err(AuthError::MethodUnavailable(method)),
        _ => {
            return Err(AuthError::InvalidFrame(
                "expected an authentication response".to_owned(),
            ));
        }
    };
    let (method, client_nonce, candidate) = response;
    let credential: &[u8] = match method {
        AuthMethod::PairingCode => pairing_code.as_bytes(),
        AuthMethod::TrustedPeer => TRUSTED_PEER_CREDENTIAL,
    };
    let expected = auth::proof(&server_nonce, &client_nonce, credential);
    let accepted = auth::verify(&expected, &candidate);
    let reason = (!accepted).then(|| "authentication failed".to_owned());
    send(session, &AuthFrame::Result { accepted, reason }).await?;
    if accepted {
        Ok(method)
    } else {
        Err(AuthError::Rejected("authentication failed".to_owned()))
    }
}

async fn client_authenticate(
    session: &mut PocketSession,
    method: AuthMethod,
    credential: &[u8],
) -> Result<(), AuthError> {
    let methods = match receive(session).await? {
        AuthFrame::Challenge {
            server_nonce,
            methods,
        } => {
            let client_nonce = random_bytes::<16>()?;
            if !methods.contains(&method) {
                return Err(AuthError::MethodUnavailable(method));
            }
            let proof = auth::proof(&server_nonce, &client_nonce, credential);
            send(
                session,
                &AuthFrame::Response {
                    method,
                    client_nonce,
                    proof,
                },
            )
            .await?;
            methods
        }
        _ => {
            return Err(AuthError::InvalidFrame(
                "expected an authentication challenge".to_owned(),
            ));
        }
    };
    let _ = methods;
    match receive(session).await? {
        AuthFrame::Result { accepted: true, .. } => Ok(()),
        AuthFrame::Result {
            accepted: false,
            reason,
        } => Err(AuthError::Rejected(
            reason.unwrap_or_else(|| "authentication failed".to_owned()),
        )),
        _ => Err(AuthError::InvalidFrame(
            "expected an authentication result".to_owned(),
        )),
    }
}

/// 客户端用二维码或手动输入的配对码应答主机挑战。
pub async fn client_authenticate_pairing_code(
    session: &mut PocketSession,
    pairing_code: &str,
) -> Result<(), AuthError> {
    if !auth::is_valid_pairing_code(pairing_code) {
        return Err(AuthError::InvalidPairingCode);
    }
    client_authenticate(session, AuthMethod::PairingCode, pairing_code.as_bytes()).await
}

/// 客户端只能用 Iroh TLS 层的本机身份应答；主机静态白名单中不存在则拒绝。
pub async fn client_authenticate_trusted_peer(
    session: &mut PocketSession,
) -> Result<(), AuthError> {
    client_authenticate(session, AuthMethod::TrustedPeer, TRUSTED_PEER_CREDENTIAL).await
}
