use std::str::Utf8Error;
use std::time::Duration;

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http::Uri;
use http::header::{AUTHORIZATION, HeaderValue};
use thiserror::Error;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_websockets::{ClientBuilder, MaybeTlsStream, Message, WebSocketStream};

use crate::message::MessageKind;
use crate::transport::{PocketSession, TransportError};

#[derive(Debug, Error)]
pub enum BridgeError {
    #[error("transport while bridging: {0}")]
    Transport(#[from] TransportError),
    #[error("loopback WebSocket: {0}")]
    Websocket(#[from] tokio_websockets::Error),
    #[error("invalid loopback bridge URL: {0}")]
    InvalidUrl(String),
    #[error("loopback bridge must use ws:// and a loopback IP address")]
    NotLoopback,
    #[error("bridge token cannot be represented as an HTTP header")]
    InvalidToken,
    #[error("DSH text message is not valid UTF-8: {0}")]
    InvalidText(#[from] Utf8Error),
    #[error("unsupported non-data WebSocket frame")]
    UnsupportedFrame,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeExit {
    SessionClosed,
    BridgeClosed,
}

fn is_loopback_host(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']);
    host == "127.0.0.1" || host == "::1"
}

/// sidecar 以一次性 token 连接插件的回环 WebSocket 桥。
///
/// token 只放在授权头里；桥地址本身必须是明文 ws:// 和字面环回地址，防止凭据被带出本机。
pub async fn connect_bridge(
    url: &str,
    token: &str,
) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, BridgeError> {
    let uri: Uri = url
        .parse()
        .map_err(|error: http::uri::InvalidUri| BridgeError::InvalidUrl(error.to_string()))?;
    if uri.scheme_str() != Some("ws") {
        return Err(BridgeError::NotLoopback);
    }
    let host = uri.host().ok_or(BridgeError::NotLoopback)?;
    if !is_loopback_host(host) {
        return Err(BridgeError::NotLoopback);
    }
    let mut value =
        HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| BridgeError::InvalidToken)?;
    value.set_sensitive(true);
    let (socket, _) = ClientBuilder::from_uri(uri)
        .add_header(AUTHORIZATION, value)?
        .connect()
        .await?;
    Ok(socket)
}

/// 结束回环 WebSocket：发送 Close 帧并关闭写端，让插件侧立即移除会话。
pub async fn close_bridge_socket<S>(socket: &mut WebSocketStream<S>)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let _ = tokio::time::timeout(Duration::from_secs(1), socket.close()).await;
}

/// 在一条已鉴权的 DSH 会话与插件侧 WebSocket 之间原样转发文本和二进制消息。
///
/// 文本必须是 UTF-8，二进制不解释内容；WebSocket 同时只会承载一条手机会话。
pub async fn pump_bridge<S>(
    session: &mut PocketSession,
    socket: &mut WebSocketStream<S>,
) -> Result<BridgeExit, BridgeError>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    loop {
        tokio::select! {
            linked = session.recv_link() => {
                let Some(linked) = linked? else {
                    return Ok(BridgeExit::SessionClosed);
                };
                let frame = match linked.kind() {
                    MessageKind::Text => {
                        let text = std::str::from_utf8(linked.payload())?;
                        Message::text(text.to_owned())
                    }
                    MessageKind::Binary => Message::binary(linked.payload().to_vec()),
                };
                socket.send(frame).await?;
            }
            bridge = socket.next() => {
                match bridge {
                    Some(Ok(message)) if message.is_text() => {
                        let text = message
                            .as_text()
                            .expect("is_text guarantees UTF-8 text")
                            .to_owned();
                        session.send_text(text).await?;
                    }
                    Some(Ok(message)) if message.is_binary() => {
                        let bytes: Bytes = message.into_payload().into();
                        session.send_binary(bytes).await?;
                    }
                    Some(Ok(message)) if message.is_ping() => {
                        let payload = message.into_payload();
                        socket.send(Message::pong(payload)).await?;
                    }
                    Some(Ok(message)) if message.is_pong() => {}
                    Some(Ok(message)) if message.is_close() => {
                        return Ok(BridgeExit::BridgeClosed);
                    }
                    Some(Ok(_)) => return Err(BridgeError::UnsupportedFrame),
                    Some(Err(error)) => return Err(BridgeError::Websocket(error)),
                    None => return Ok(BridgeExit::BridgeClosed),
                }
            }
        }
    }
}
