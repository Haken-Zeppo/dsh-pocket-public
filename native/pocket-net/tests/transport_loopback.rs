use std::time::{Duration, Instant};

use bytes::Bytes;
use nndesk_domain::{P2pUpgradePhase, TransportPathKind};
use nndesk_transport::EndpointConfig;
use pocket_net::{LinkMessage, MessageKind, PocketEndpoint};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dsh_links_round_trip_through_transport_over_loopback()
-> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let host_ep =
        PocketEndpoint::bind(EndpointConfig::loopback().with_secret_key([0x31; 32])).await?;
    let phone_ep =
        PocketEndpoint::bind(EndpointConfig::loopback().with_secret_key([0x52; 32])).await?;
    let host_addr = host_ep.local_peer_address()?;

    let deadline = Instant::now() + Duration::from_secs(15);
    let (host_result, phone_result) =
        tokio::join!(host_ep.accept(), phone_ep.connect(host_addr, deadline));
    let mut host = host_result?;
    let mut phone = phone_result?;
    host.set_auto_upgrade(false);
    phone.set_auto_upgrade(false);

    assert_eq!(phone.remote_endpoint_id(), host_ep.local_endpoint_id());
    assert_eq!(host.remote_endpoint_id(), phone_ep.local_endpoint_id());

    let first_seq = phone
        .send_text("hello through dsh pocket transport")
        .await?;
    assert_eq!(first_seq, 0);
    let received = host.recv_link().await?.expect("first message");
    assert_eq!(received.kind(), MessageKind::Text);
    assert_eq!(received.payload(), b"hello through dsh pocket transport");

    let reply = Bytes::from_static(&[0, 1, 2, 255, 0, 254]);
    let reply_seq = host.send_binary(reply.clone()).await?;
    assert_eq!(reply_seq, 0);
    let received = phone.recv_link().await?.expect("reply message");
    assert_eq!(received, LinkMessage::new(MessageKind::Binary, reply)?);

    assert_eq!(phone.next_sequence(), 1);
    assert_eq!(phone.delivered_sequence(), 1);
    assert_eq!(host.next_sequence(), 1);
    assert_eq!(host.delivered_sequence(), 1);

    let snapshot = phone.path_snapshot();
    assert_ne!(
        snapshot.path_kind,
        nndesk_domain::TransportPathKind::Connecting
    );

    host.close("host test done", Duration::from_secs(2)).await?;
    phone
        .close("phone test done", Duration::from_secs(2))
        .await?;
    host_ep
        .shutdown(Instant::now() + Duration::from_secs(2))
        .await?;
    phone_ep
        .shutdown(Instant::now() + Duration::from_secs(2))
        .await?;
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn dsh_links_survive_a_real_control_plane_upgrade()
-> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut config = EndpointConfig::loopback();
    config.oob_timing.exercise_loopback_relay = true;
    config.oob_timing.initial_delay = Duration::from_millis(20);
    config.oob_timing.backoff = [Duration::from_millis(20); 3];
    config.oob_timing.maintenance_interval = Duration::from_millis(40);

    let host_ep = PocketEndpoint::bind(config.clone()).await?;
    let phone_ep = PocketEndpoint::bind(config).await?;
    let host_addr = host_ep.local_peer_address()?;
    let deadline = Instant::now() + Duration::from_secs(15);
    let (host_result, phone_result) =
        tokio::join!(host_ep.accept(), phone_ep.connect(host_addr, deadline));
    let mut host = host_result?;
    let mut phone = phone_result?;

    let initial_path = phone.path_snapshot().path_kind;
    assert_ne!(initial_path, TransportPathKind::Connecting);
    assert_eq!(
        phone.path_snapshot().upgrade_phase,
        P2pUpgradePhase::Unavailable
    );
    let mut reached_direct = false;
    for index in 0..256u64 {
        let phone_text = format!("phone before or during switch {index}");
        phone.send_text(&phone_text).await?;
        let received = tokio::time::timeout(Duration::from_secs(3), host.recv_link())
            .await??
            .expect("host link");
        assert_eq!(received.kind(), MessageKind::Text);
        assert_eq!(received.payload(), phone_text.as_bytes());

        let host_text = format!("host before or during switch {index}");
        host.send_text(&host_text).await?;
        let received = tokio::time::timeout(Duration::from_secs(3), phone.recv_link())
            .await??
            .expect("phone link");
        assert_eq!(received.kind(), MessageKind::Text);
        assert_eq!(received.payload(), host_text.as_bytes());

        let phone_path = phone.path_snapshot();
        let host_path = host.path_snapshot();
        if phone_path.upgrade_phase == P2pUpgradePhase::UpgradedDirect
            && host_path.upgrade_phase == P2pUpgradePhase::UpgradedDirect
        {
            assert_eq!(phone_path.path_kind, TransportPathKind::DirectLan);
            assert_eq!(host_path.path_kind, TransportPathKind::DirectLan);
            reached_direct = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        reached_direct,
        "the loopback upgrade did not publish a direct path"
    );

    for index in 0..16u64 {
        let phone_text = format!("phone after switch {index}");
        phone.send_text(&phone_text).await?;
        let received = tokio::time::timeout(Duration::from_secs(3), host.recv_link())
            .await??
            .expect("host link after switch");
        assert_eq!(received.payload(), phone_text.as_bytes());

        let host_bytes = Bytes::from(vec![index as u8; 4096]);
        host.send_binary(host_bytes.clone()).await?;
        let received = tokio::time::timeout(Duration::from_secs(3), phone.recv_link())
            .await??
            .expect("phone link after switch");
        assert_eq!(received.kind(), MessageKind::Binary);
        assert_eq!(received.payload(), host_bytes.as_ref());
    }

    assert_eq!(host.path_snapshot().path_kind, TransportPathKind::DirectLan);
    assert_eq!(
        phone.path_snapshot().path_kind,
        TransportPathKind::DirectLan
    );

    host.close("host test done", Duration::from_secs(2)).await?;
    phone
        .close("phone test done", Duration::from_secs(2))
        .await?;
    host_ep
        .shutdown(Instant::now() + Duration::from_secs(2))
        .await?;
    phone_ep
        .shutdown(Instant::now() + Duration::from_secs(2))
        .await?;
    Ok(())
}
