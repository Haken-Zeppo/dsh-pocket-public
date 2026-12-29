use std::error::Error;
use std::time::{Duration, Instant};

use bytes::Bytes;
use nndesk_transport::EndpointConfig;
use pocket_net::{MessageKind, PocketEndpoint, connect_using_config, host_authenticate};

const CODE: &str = "ABCDEF-234567";

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn configured_client_connects_authenticates_and_exchanges_links()
-> Result<(), Box<dyn Error + Send + Sync>> {
    let host_ep =
        PocketEndpoint::bind(EndpointConfig::loopback().with_secret_key([0x81; 32])).await?;
    let host_addr = host_ep.local_peer_address()?;
    let host_future = async move {
        let mut host = host_ep.accept().await?;
        host_authenticate(&mut host, CODE, &[]).await?;
        Ok::<_, Box<dyn Error + Send + Sync>>((host, host_ep))
    };
    let client_future = connect_using_config(
        EndpointConfig::loopback().with_secret_key([0x82; 32]),
        host_addr,
        CODE,
        Instant::now() + Duration::from_secs(15),
    );
    let (host_result, client_result) = tokio::join!(host_future, client_future);
    let (mut host, _host_ep) = host_result?;
    let mut client = client_result?;
    host.set_auto_upgrade(false);
    client.set_auto_upgrade(false);

    client.send_text("client ready").await?;
    let message = host.recv_link().await?.expect("client link");
    assert_eq!(message.kind(), MessageKind::Text);
    assert_eq!(message.payload(), b"client ready");

    host.send_binary(Bytes::from_static(&[0, 127, 255])).await?;
    let message = client.recv_link().await?.expect("host link");
    assert_eq!(message.kind(), MessageKind::Binary);
    assert_eq!(message.payload(), &[0, 127, 255]);
    assert_ne!(
        client.path_snapshot().path_kind,
        nndesk_domain::TransportPathKind::Connecting
    );
    client.shutdown(Duration::from_secs(2)).await?;
    Ok(())
}
