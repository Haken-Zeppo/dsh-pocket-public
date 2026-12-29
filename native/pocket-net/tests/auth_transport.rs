use std::time::{Duration, Instant};

use nndesk_domain::EndpointIdentity;
use nndesk_transport::EndpointConfig;
use pocket_net::{
    AuthError, AuthMethod, MessageKind, PocketEndpoint, PocketSession,
    client_authenticate_pairing_code, client_authenticate_trusted_peer, host_authenticate,
    host_methods,
};

async fn pair(
    host_seed: u8,
    phone_seed: u8,
) -> Result<
    (PocketSession, PocketSession, PocketEndpoint, PocketEndpoint),
    Box<dyn std::error::Error + Send + Sync>,
> {
    let host_ep =
        PocketEndpoint::bind(EndpointConfig::loopback().with_secret_key([host_seed; 32])).await?;
    let phone_ep =
        PocketEndpoint::bind(EndpointConfig::loopback().with_secret_key([phone_seed; 32])).await?;
    let host_addr = host_ep.local_peer_address()?;
    let deadline = Instant::now() + Duration::from_secs(15);
    let (host, phone) = tokio::join!(host_ep.accept(), phone_ep.connect(host_addr, deadline));
    let mut host = host?;
    let mut phone = phone?;
    host.set_auto_upgrade(false);
    phone.set_auto_upgrade(false);
    Ok((host, phone, host_ep, phone_ep))
}

const CODE: &str = "ABCDEF-234567";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pairing_code_authentication_gates_application_messages()
-> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (mut host, mut phone, _host_ep, _phone_ep) = pair(0x61, 0x62).await?;
    let (host_result, client_result) = tokio::join!(
        host_authenticate(&mut host, CODE, &[]),
        client_authenticate_pairing_code(&mut phone, CODE)
    );
    assert_eq!(host_result?, AuthMethod::PairingCode);
    client_result?;

    phone.send_text("after auth").await?;
    let message = tokio::time::timeout(Duration::from_secs(3), host.recv_link())
        .await??
        .expect("link after auth");
    assert_eq!(message.kind(), MessageKind::Text);
    assert_eq!(message.payload(), b"after auth");
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_pairing_code_is_rejected_by_both_sides()
-> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (mut host, mut phone, _host_ep, _phone_ep) = pair(0x63, 0x64).await?;
    let (host_result, client_result) = tokio::join!(
        host_authenticate(&mut host, CODE, &[]),
        client_authenticate_pairing_code(&mut phone, "WRONG-000000")
    );
    assert!(matches!(host_result, Err(AuthError::Rejected(_))));
    assert!(matches!(client_result, Err(AuthError::Rejected(_))));
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn trusted_peer_is_only_offered_for_the_allowlisted_endpoint()
-> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (mut host, mut phone, _host_ep, phone_ep) = pair(0x65, 0x66).await?;
    let phone_identity: EndpointIdentity = phone_ep.local_endpoint_id();
    let trusted = vec![phone_identity.clone()];
    assert_eq!(
        host_methods(phone_identity.clone(), &[]),
        vec![AuthMethod::PairingCode]
    );
    assert_eq!(
        host_methods(phone_identity, &trusted),
        vec![AuthMethod::PairingCode, AuthMethod::TrustedPeer]
    );
    let (host_result, client_result) = tokio::join!(
        host_authenticate(&mut host, CODE, &trusted),
        client_authenticate_trusted_peer(&mut phone)
    );
    assert_eq!(host_result?, AuthMethod::TrustedPeer);
    client_result?;
    Ok(())
}
