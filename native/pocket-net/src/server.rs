use std::path::Path;
use std::time::Duration;

use nndesk_application::ports::transport::RelayPolicy;
use nndesk_transport::{CustomRelayHint, EndpointConfig};
use reqwest::Url;
use rustls_pki_types::CertificateDer;
use rustls_pki_types::pem::PemObject;
use serde::{Deserialize, Serialize};
use thiserror::Error;

const MAX_HEALTH_BYTES: usize = 128 * 1024;

#[derive(Debug, Error)]
pub enum ServerError {
    #[error("server URL must be an HTTP(S) origin: {0}")]
    InvalidServer(String),
    #[error("health request failed: {0}")]
    Http(#[from] reqwest::Error),
    #[error("server is not ready: {0}")]
    NotReady(String),
    #[error("unsupported health response: {0}")]
    Protocol(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StunSite {
    host: String,
    ports: [u16; 2],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct QadEndpoint {
    relay_url: String,
    host: String,
    port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct NatDiscovery {
    version: u8,
    #[serde(default)]
    stun_sites: Vec<StunSite>,
    #[serde(default)]
    qad: Vec<QadEndpoint>,
}

/// `/api/v1/health` 中 DSH Pocket 端点配置所需的字段。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerHealth {
    pub status: String,
    #[serde(default)]
    pub version: Option<String>,
    pub relay_url: Option<String>,
    #[serde(default)]
    pub relay_quic_port: Option<u16>,
    #[serde(default)]
    pub relay_stun_ports: Option<[u16; 2]>,
    #[serde(default)]
    pub relay_quic_cert_pem: Option<String>,
    #[serde(default)]
    nat_discovery: Option<NatDiscovery>,
}

fn normalized_origin(raw: &str) -> Result<String, ServerError> {
    let trimmed = raw.trim().trim_end_matches('/');
    let url = Url::parse(trimmed).map_err(|error| ServerError::InvalidServer(error.to_string()))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(ServerError::InvalidServer(
            "expected an HTTP(S) server origin without query or fragment".to_owned(),
        ));
    }
    Ok(trimmed.to_owned())
}

/// 拉取 dsh-pocket-relay 的健康通告；调用方负责缓存与重试。
pub async fn fetch_health(server: &str) -> Result<ServerHealth, ServerError> {
    let origin = normalized_origin(server)?;
    let _ = rustls::crypto::ring::default_provider().install_default();
    // Android 的 rustls-platform-verifier 需要 JVM 侧初始化；健康请求改用内置根证书，避免未初始化时 panic。
    #[cfg(target_os = "android")]
    let client = {
        let mut tls = rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map_err(|error| ServerError::Protocol(format!("health TLS config: {error}")))?
        .with_root_certificates(rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        })
        .with_no_client_auth();
        tls.alpn_protocols = vec![b"http/1.1".to_vec()];
        reqwest::Client::builder()
            .timeout(Duration::from_secs(6))
            .use_preconfigured_tls(tls)
            .build()?
    };
    #[cfg(not(target_os = "android"))]
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()?;
    let url = format!("{origin}/api/v1/health");
    let response = client.get(url).send().await?;
    let status = response.status();
    if !status.is_success() {
        return Err(ServerError::NotReady(format!(
            "health returned HTTP {status}"
        )));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_HEALTH_BYTES as u64)
    {
        return Err(ServerError::Protocol(
            "health response is too large".to_owned(),
        ));
    }
    let body = response.bytes().await?;
    if body.len() > MAX_HEALTH_BYTES {
        return Err(ServerError::Protocol(
            "health response is too large".to_owned(),
        ));
    }
    let health: ServerHealth =
        serde_json::from_slice(&body).map_err(|error| ServerError::Protocol(error.to_string()))?;
    if health.status != "ok" {
        return Err(ServerError::NotReady(format!(
            "health status is {:?}",
            health.status
        )));
    }
    Ok(health)
}

fn usable_health(health: &ServerHealth) -> bool {
    health.status == "ok"
        && health
            .relay_url
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
}

/// 在线拉取健康通告并写缓存；服务端暂时不可达时回退到上次成功保存的通告。
///
/// 返回值第二项标记是否来自缓存。缓存文件只保存公开的 Relay/QAD/STUN 元数据，不含 token。
pub async fn fetch_health_cached(
    server: &str,
    cache_path: &Path,
) -> Result<(ServerHealth, bool), ServerError> {
    match fetch_health(server).await {
        Ok(health) => {
            if let Ok(bytes) = serde_json::to_vec(&health)
                && let Some(parent) = cache_path.parent()
            {
                let _ = tokio::fs::create_dir_all(parent).await;
                let _ = tokio::fs::write(cache_path, bytes).await;
            }
            Ok((health, false))
        }
        Err(error) => {
            let bytes = match tokio::fs::read(cache_path).await {
                Ok(bytes) => bytes,
                Err(_) => return Err(error),
            };
            let cached: ServerHealth = serde_json::from_slice(&bytes).map_err(|cache_error| {
                ServerError::Protocol(format!(
                    "health unavailable ({error}); cached health is invalid: {cache_error}"
                ))
            })?;
            if !usable_health(&cached) {
                return Err(ServerError::NotReady(format!(
                    "health unavailable ({error}); cached health is incomplete"
                )));
            }
            Ok((cached, true))
        }
    }
}

fn append_pem_certificates(hint: &mut CustomRelayHint, pem: Option<&str>) -> usize {
    let Some(pem) = pem.map(str::trim).filter(|value| !value.is_empty()) else {
        return 0;
    };
    let mut count = 0;
    for certificate in CertificateDer::pem_slice_iter(pem.as_bytes()).filter_map(Result::ok) {
        hint.extra_root_certs_der
            .push(certificate.as_ref().to_vec());
        count += 1;
    }
    count
}

/// 将服务端通告转换为自定义 Relay、QAD、STUN 与证书固定提示。
///
/// `relay_only = true` 时强制走中继并关闭 OOB 升级，供阶段 1 验收使用。
#[allow(clippy::field_reassign_with_default)]
pub fn endpoint_config_from_health(
    health: &ServerHealth,
    secret_key: [u8; 32],
    relay_only: bool,
) -> Result<EndpointConfig, ServerError> {
    let relay = health
        .relay_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ServerError::NotReady("health does not advertise a relay_url".to_owned()))?;
    let parsed = Url::parse(relay)
        .map_err(|error| ServerError::Protocol(format!("bad relay_url: {error}")))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(ServerError::Protocol(
            "relay_url must be an HTTP(S) URL".to_owned(),
        ));
    }
    if let Some(discovery) = &health.nat_discovery
        && discovery.version != 2
    {
        return Err(ServerError::Protocol(format!(
            "unsupported nat_discovery version {}",
            discovery.version
        )));
    }

    let mut config = EndpointConfig::default();
    config.secret_key = Some(secret_key);
    config.relay_policy = RelayPolicy::Custom(vec![relay.to_owned()]);
    config.force_relay = relay_only;
    config.enable_mdns = !relay_only;
    config.keep_alive_ms = crate::keep_alive_ms();

    let mut hint = CustomRelayHint::from_stun_ports(Some(relay), health.relay_stun_ports);
    append_pem_certificates(&mut hint, health.relay_quic_cert_pem.as_deref());
    if let Some(discovery) = &health.nat_discovery {
        for site in &discovery.stun_sites {
            hint.add_stun_site(&site.host, site.ports);
        }
        let matching: Vec<&QadEndpoint> = discovery
            .qad
            .iter()
            .filter(|qad| {
                qad.relay_url
                    .trim_end_matches('/')
                    .eq_ignore_ascii_case(relay.trim_end_matches('/'))
            })
            .collect();
        for qad in matching {
            hint.set_qad_configured(relay, &qad.host, qad.port);
        }
    }
    if hint.qad_state(relay) == nndesk_transport::QadState::Unknown
        && let Some(port) = health.relay_quic_port
        && let Some(host) = parsed.host_str()
    {
        hint.set_qad_configured(relay, host.trim_matches(['[', ']']), port);
    }
    config.custom_relay_hint = hint;
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nndesk_transport::QadState;

    #[test]
    fn health_v2_configures_relay_per_url_ports_and_pins() {
        let health: ServerHealth = serde_json::from_str(
            r#"{
                "status": "ok",
                "version": "0.1.0",
                "relay_url": "https://relay.example.test/relay",
                "relay_quic_port": 7000,
                "relay_stun_ports": [7001, 7002],
                "relay_quic_cert_pem": "-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n",
                "nat_discovery": {
                    "version": 2,
                    "stun_sites": [{"id":"embedded","host":"relay.example.test","ports":[7001,7002],"supports_rfc5780":false}],
                    "qad": [{"relay_url":"https://relay.example.test/relay","host":"relay.example.test","port":7003}]
                }
            }"#,
        )
        .unwrap();
        let config = endpoint_config_from_health(&health, [7; 32], true).unwrap();
        assert!(matches!(
            &config.relay_policy,
            RelayPolicy::Custom(urls) if urls == &["https://relay.example.test/relay".to_owned()]
        ));
        assert!(config.force_relay);
        assert!(!config.enable_mdns);
        assert_eq!(config.secret_key, Some([7; 32]));
        assert_eq!(
            config
                .custom_relay_hint
                .qad_state("https://relay.example.test/relay"),
            QadState::Configured {
                host: "relay.example.test".to_owned(),
                port: 7003
            }
        );
        assert_eq!(
            config.custom_relay_hint.extra_root_certs_der,
            vec![vec![1, 2, 3]]
        );
        assert_eq!(
            config.custom_relay_hint.stun_host.as_ref().map(|v| v.1),
            Some([7001, 7002])
        );
    }

    #[test]
    fn missing_relay_is_not_ready_and_legacy_qad_is_accepted() {
        let health: ServerHealth =
            serde_json::from_str(r#"{"status":"ok","relay_url":null,"relay_quic_port":7842}"#)
                .unwrap();
        assert!(matches!(
            endpoint_config_from_health(&health, [1; 32], true),
            Err(ServerError::NotReady(_))
        ));

        let health: ServerHealth = serde_json::from_str(
            r#"{"status":"ok","relay_url":"http://127.0.0.1:3340","relay_quic_port":7842,"relay_stun_ports":[3478,3479]}"#,
        )
        .unwrap();
        let config = endpoint_config_from_health(&health, [1; 32], false).unwrap();
        assert!(!config.force_relay);
        assert!(config.enable_mdns);
        assert_eq!(
            config.custom_relay_hint.qad_state("http://127.0.0.1:3340/"),
            QadState::Configured {
                host: "127.0.0.1".to_owned(),
                port: 7842
            }
        );
    }

    #[tokio::test]
    async fn cached_health_is_used_when_the_server_is_unreachable() {
        let directory = std::env::temp_dir().join(format!(
            "dsh-pocket-health-cache-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let cache = directory.join("health.json");
        let health: ServerHealth = serde_json::from_str(
            r#"{"status":"ok","relay_url":"https://relay.example.test/relay","relay_quic_port":7842}"#,
        )
        .unwrap();
        std::fs::write(&cache, serde_json::to_vec(&health).unwrap()).unwrap();
        let (cached, from_cache) = fetch_health_cached("http://127.0.0.1:1", &cache)
            .await
            .unwrap();
        assert!(from_cache);
        assert_eq!(
            cached.relay_url.as_deref(),
            Some("https://relay.example.test/relay")
        );
        let _ = std::fs::remove_dir_all(&directory);
    }
}
