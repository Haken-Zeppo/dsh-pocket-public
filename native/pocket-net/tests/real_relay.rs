use std::error::Error;
use std::time::{Duration, Instant};

use bytes::Bytes;
use pocket_net::{
    MessageKind, PocketEndpoint, connect_client, endpoint_config_from_health, fetch_health,
    host_authenticate,
};

const CODE: &str = "ABCDEF-234567";

/// 需要外部已启动的 dsh-pocket-relay；未配置 `DSH_POCKET_RELAY_TEST_HEALTH` 时直接跳过。
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn real_relay_health_connect_and_bidirectional_links()
-> Result<(), Box<dyn Error + Send + Sync>> {
    let Ok(server) = std::env::var("DSH_POCKET_RELAY_TEST_HEALTH") else {
        return Ok(());
    };
    let health = fetch_health(&server).await?;
    assert!(
        health
            .relay_url
            .as_deref()
            .is_some_and(|value| !value.is_empty())
    );

    // 同机环回可以直接建连；force_relay 会按设计断开任何被 Iroh 选中的直连路径。
    // 因而本测试只验证真实 health 配置/端点/鉴权，不把同机路径当作远程只走 Relay 的证据。
    let config = endpoint_config_from_health(&health, [0x91; 32], false)?;
    let host_ep = PocketEndpoint::bind(config).await?;
    let host_id = host_ep.local_endpoint_id().as_str().to_owned();
    let host_future = async move {
        let mut host = host_ep.accept().await?;
        host_authenticate(&mut host, CODE, &[]).await?;
        Ok::<_, Box<dyn Error + Send + Sync>>((host, host_ep))
    };
    let client_future = connect_client(
        [0x92; 32],
        &health,
        false,
        &host_id,
        CODE,
        Instant::now() + Duration::from_secs(20),
    );
    let (host_result, client_result) = tokio::join!(host_future, client_future);
    let (mut host, _host_ep) = host_result?;
    let mut client = client_result?;

    client.send_text("relay hello").await?;
    let message = tokio::time::timeout(Duration::from_secs(5), host.recv_link())
        .await??
        .expect("host link");
    assert_eq!(message.kind(), MessageKind::Text);
    assert_eq!(message.payload(), b"relay hello");
    assert_ne!(
        client.path_snapshot().path_kind,
        nndesk_domain::TransportPathKind::Connecting
    );

    host.send_binary(Bytes::from_static(&[1, 2, 3, 255]))
        .await?;
    let message = tokio::time::timeout(Duration::from_secs(5), client.recv_link())
        .await??
        .expect("client link");
    assert_eq!(message.kind(), MessageKind::Binary);
    assert_eq!(message.payload(), &[1, 2, 3, 255]);

    client.shutdown(Duration::from_secs(2)).await?;
    Ok(())
}
