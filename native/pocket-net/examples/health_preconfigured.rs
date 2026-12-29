use std::sync::Arc;
use std::time::Duration;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()?
    .with_root_certificates(rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    })
    .with_no_client_auth();
    tls.alpn_protocols = vec![b"http/1.1".to_vec()];
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .use_preconfigured_tls(tls)
        .build()?;
    let server = std::env::var("DSH_POCKET_RELAY_TEST_URL")?;
    let response = client
        .get(format!("{}/api/v1/health", server.trim_end_matches('/')))
        .send()
        .await?;
    println!("status={}", response.status());
    let body = response.bytes().await?;
    let value: serde_json::Value = serde_json::from_slice(&body)?;
    println!("health={} length={}", value["status"], body.len());
    Ok(())
}
