use std::error::Error;
use std::time::{Duration, Instant};

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http::header::AUTHORIZATION;
use nndesk_transport::EndpointConfig;
use pocket_net::{
    BridgeError, BridgeExit, MessageKind, PocketEndpoint, client_authenticate_pairing_code,
    close_bridge_socket, connect_bridge, host_authenticate, pump_bridge,
};
use tokio::net::TcpListener;
use tokio_websockets::{Message, ServerBuilder};

const CODE: &str = "ABCDEF-234567";

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn authenticated_session_bridges_text_and_binary_over_a_token_protected_socket()
-> Result<(), Box<dyn Error + Send + Sync>> {
    let host_ep =
        PocketEndpoint::bind(EndpointConfig::loopback().with_secret_key([0x71; 32])).await?;
    let phone_ep =
        PocketEndpoint::bind(EndpointConfig::loopback().with_secret_key([0x72; 32])).await?;
    let (host, phone) = tokio::join!(
        host_ep.accept(),
        phone_ep.connect(
            host_ep.local_peer_address()?,
            Instant::now() + Duration::from_secs(15)
        )
    );
    let mut host = host?;
    let mut phone = phone?;
    host.set_auto_upgrade(false);
    phone.set_auto_upgrade(false);
    let (host_auth, phone_auth) = tokio::join!(
        host_authenticate(&mut host, CODE, &[]),
        client_authenticate_pairing_code(&mut phone, CODE)
    );
    host_auth?;
    phone_auth?;

    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let address = listener.local_addr()?;
    let token = "bridge-test-token";
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await?;
        let (request, mut socket) = ServerBuilder::new().accept(stream).await?;
        let authorization = request
            .headers()
            .get(AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        assert_eq!(authorization, format!("Bearer {token}"));

        let first = socket.next().await.transpose()?.expect("text frame");
        assert!(first.is_text());
        assert_eq!(first.as_text(), Some("hello via websocket"));
        socket
            .send(Message::text("echo:hello via websocket"))
            .await?;

        let second = socket.next().await.transpose()?.expect("binary frame");
        assert!(second.is_binary());
        let mut reversed: Vec<u8> = second.into_payload().to_vec();
        reversed.reverse();
        socket.send(Message::binary(reversed)).await?;
        socket.send(Message::close(None, "bridge done")).await?;
        Ok::<(), Box<dyn Error + Send + Sync>>(())
    });

    let bridge = tokio::spawn(async move {
        let mut socket = connect_bridge(&format!("ws://{address}/bridge"), token).await?;
        let exit = pump_bridge(&mut host, &mut socket).await?;
        host.close("bridge done", Duration::from_secs(2)).await?;
        Ok::<BridgeExit, BridgeError>(exit)
    });

    let phone_seq = phone.send_text("hello via websocket").await?;
    assert!(
        phone_seq >= 1,
        "authentication frames precede application messages"
    );
    let echoed = tokio::time::timeout(Duration::from_secs(3), phone.recv_link())
        .await??
        .expect("echoed text");
    assert_eq!(echoed.kind(), MessageKind::Text);
    assert_eq!(echoed.payload(), b"echo:hello via websocket");

    let binary = Bytes::from_static(&[1, 2, 3, 4, 5, 6]);
    phone.send_binary(binary).await?;
    let reversed = tokio::time::timeout(Duration::from_secs(3), phone.recv_link())
        .await??
        .expect("reversed binary");
    assert_eq!(reversed.kind(), MessageKind::Binary);
    assert_eq!(reversed.payload(), &[6, 5, 4, 3, 2, 1]);

    server.await??;
    assert_eq!(bridge.await??, BridgeExit::BridgeClosed);
    let closed = tokio::time::timeout(Duration::from_secs(3), phone.recv_link()).await??;
    assert!(closed.is_none());
    Ok(())
}

#[tokio::test]
async fn loopback_bridge_refuses_non_loopback_targets() {
    assert!(matches!(
        connect_bridge("ws://192.0.2.1:8788/bridge", "token").await,
        Err(BridgeError::NotLoopback)
    ));
    assert!(matches!(
        connect_bridge("wss://127.0.0.1:8788/bridge", "token").await,
        Err(BridgeError::NotLoopback)
    ));
}

#[tokio::test]
async fn close_bridge_socket_sends_close_frame_to_peer() -> Result<(), Box<dyn Error + Send + Sync>>
{
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let address = listener.local_addr()?;
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await?;
        let (_, mut socket) = ServerBuilder::new().accept(stream).await?;
        let frame = socket.next().await.transpose()?.expect("close frame");
        assert!(frame.is_close());
        Ok::<(), Box<dyn Error + Send + Sync>>(())
    });
    let mut socket = connect_bridge(&format!("ws://{address}/bridge"), "token").await?;
    close_bridge_socket(&mut socket).await;
    server.await??;
    Ok(())
}
