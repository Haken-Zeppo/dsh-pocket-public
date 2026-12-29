use std::{error::Error, net::Ipv4Addr};

use bytes::Bytes;
use iroh::{
    Endpoint, RelayMode,
    endpoint::{Connection, presets},
};
use pocket_net::{FrameDecoder, LinkMessage, MessageKind, POCKET_ALPN, SequencedLinkFrame};

async fn loopback_endpoint() -> Result<Endpoint, Box<dyn Error + Send + Sync>> {
    let endpoint = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr((Ipv4Addr::LOCALHOST, 0))
        .map_err(|error| error.to_string())?
        .alpns(vec![POCKET_ALPN.to_vec()])
        .bind()
        .await?;
    Ok(endpoint)
}

async fn accept_one(endpoint: &Endpoint) -> Result<Connection, Box<dyn Error + Send + Sync>> {
    let incoming = endpoint
        .accept()
        .await
        .ok_or("endpoint closed before accepting")?;
    Ok(incoming.await?)
}

fn text(seq: u64, body: &str) -> SequencedLinkFrame {
    SequencedLinkFrame::new(
        seq,
        LinkMessage::new(MessageKind::Text, Bytes::copy_from_slice(body.as_bytes())).unwrap(),
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pocket_alpn_and_sequenced_messages_round_trip_over_iroh()
-> Result<(), Box<dyn Error + Send + Sync>> {
    let host = loopback_endpoint().await?;
    let phone = loopback_endpoint().await?;
    let host_addr = host.addr();

    let (client_result, server_result) =
        tokio::join!(phone.connect(host_addr, POCKET_ALPN), accept_one(&host),);
    let client_conn = client_result?;
    let server_conn = server_result?;
    assert_eq!(client_conn.remote_id(), host.id());
    assert_eq!(server_conn.remote_id(), phone.id());

    let hello = text(0, "hello from phone");
    let follow_up = SequencedLinkFrame::new(
        1,
        LinkMessage::new(MessageKind::Binary, Bytes::from_static(&[0, 1, 2, 255])).unwrap(),
    );

    let (client_result, server_result) = tokio::join!(
        async {
            let (mut send, mut recv) = client_conn.open_bi().await?;
            send.write_all(&hello.encode()).await?;
            send.write_all(&follow_up.encode()).await?;
            send.finish()?;
            let response = recv.read_to_end(1024).await?;
            Ok::<_, Box<dyn Error + Send + Sync>>(response)
        },
        async {
            let (mut send, mut recv) = server_conn.accept_bi().await?;
            let mut decoder = FrameDecoder::new();
            let mut received = Vec::new();
            let mut buffer = [0u8; 7];
            loop {
                let count = recv.read(&mut buffer).await?.unwrap_or(0);
                if count == 0 {
                    break;
                }
                decoder.push(&buffer[..count]);
                while let Some(frame) = decoder.next_frame()? {
                    received.push(frame);
                }
            }
            assert_eq!(received, vec![hello.clone(), follow_up.clone()]);
            let response = text(0, "received");
            send.write_all(&response.encode()).await?;
            send.finish()?;
            Ok::<_, Box<dyn Error + Send + Sync>>(())
        },
    );
    let response_bytes = client_result?;
    server_result?;
    let response = SequencedLinkFrame::decode(&response_bytes)?;
    assert_eq!(response, text(0, "received"));

    client_conn.close(0u32.into(), b"test done");
    server_conn.close(0u32.into(), b"test done");
    phone.close().await;
    host.close().await;
    Ok(())
}
