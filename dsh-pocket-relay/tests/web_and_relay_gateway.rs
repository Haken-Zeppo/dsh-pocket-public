//! 主端口同源 `/relay` 代理与真实 `iroh 1.5` 中继转发集成测试。
//!
//! @author kongweiguang

use std::{net::SocketAddr, str::FromStr, time::Duration};

use dsh_pocket_relay::{RunningServer, config::ServerConfig};
use iroh::{Endpoint, EndpointAddr, RelayMap, RelayMode, RelayUrl, endpoint::presets};
use reqwest::{Client, StatusCode, redirect::Policy};
use tempfile::TempDir;

const TEST_ALPN: &[u8] = b"dshpocket/1";

/// 辅助函数：初始化 rustls 加密后端并构造不自动跟随重定向的测试 HTTP 客户端。
fn no_redirect_client() -> Result<Client, reqwest::Error> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .build()
}

/// 验证主 HTTP 端口同源挂载 `/relay`、`/relay/*`、`/ping`、`/generate_204`，
/// 并用两个真实 `iroh 1.5` Endpoint 经主 HTTP 端口（非 `:3340`）完成纯中继 QUIC 双向通信。
#[tokio::test]
async fn same_port_relay_proxy_forwards_http_and_real_iroh_websocket_traffic()
-> Result<(), Box<dyn std::error::Error>> {
    let dir = TempDir::new()?;
    let server = RunningServer::start(ServerConfig {
        bind: SocketAddr::from(([127, 0, 0, 1], 0)),
        data_dir: dir.path().to_path_buf(),
        relay_bind: SocketAddr::from(([127, 0, 0, 1], 0)),
        disable_embedded_relay: false,
        relay_quic_bind: SocketAddr::from(([127, 0, 0, 1], 0)),
        disable_relay_quic: true,
        ..ServerConfig::default()
    })
    .await?;
    assert_ne!(
        Some(server.http_addr()),
        server.relay_addr(),
        "主 HTTP 端口与独立内置中继端口各自独立监听"
    );

    let base = server.http_base_url();
    let client = no_redirect_client()?;

    // 1) 普通 HTTP 探测路径经主端口透传成功。
    assert_eq!(
        client
            .get(format!("{base}/relay/ping"))
            .send()
            .await?
            .status(),
        StatusCode::OK
    );
    // 尾斜杠 `/relay/` 必须命中代理并到达内置上游，而不是被 Axum 路由层直接返回 404。
    let trailing_slash = client.get(format!("{base}/relay/")).send().await?;
    assert_eq!(trailing_slash.status(), StatusCode::BAD_REQUEST);
    let trailing_body = trailing_slash.text().await?;
    assert!(
        trailing_body.to_ascii_lowercase().contains("upgrade"),
        "`/relay/` 应命中上游 iroh-relay 的升级校验响应，实际响应体：{trailing_body}"
    );
    assert_eq!(
        client
            .get(format!("{base}/relay/generate_204"))
            .send()
            .await?
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        client.get(format!("{base}/ping")).send().await?.status(),
        StatusCode::OK
    );
    assert_eq!(
        client
            .get(format!("{base}/generate_204"))
            .send()
            .await?
            .status(),
        StatusCode::NO_CONTENT
    );

    // 2) 真实 `iroh 1.5` 双端将中继地址指向主 HTTP 端口（命中同源 `GET /relay` WebSocket Upgrade）。
    let same_origin_relay_url = RelayUrl::from_str(&base)?;
    verify_iroh_relay_roundtrip(same_origin_relay_url).await?;

    // 3) 真实 `iroh 1.5` 双端将中继地址指向 `http://<http_addr>/relay`（命中 `/relay/relay` 前缀路径）。
    let prefixed_relay_url = RelayUrl::from_str(&format!("{base}/relay"))?;
    verify_iroh_relay_roundtrip(prefixed_relay_url).await?;

    server.shutdown().await?;
    Ok(())
}

/// 验证两个禁用 IP 直连的真实 `iroh 1.5` Endpoint 经指定 `relay_url` 完成双向加密流通信。
async fn verify_iroh_relay_roundtrip(
    relay_url: RelayUrl,
) -> Result<(), Box<dyn std::error::Error>> {
    let relay_map = RelayMap::from_iter([relay_url.clone()]);
    let host_ep = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Custom(relay_map.clone()))
        .clear_ip_transports()
        .alpns(vec![TEST_ALPN.to_vec()])
        .bind()
        .await?;
    let viewer_ep = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Custom(relay_map))
        .clear_ip_transports()
        .bind()
        .await?;

    tokio::time::timeout(Duration::from_secs(10), host_ep.online()).await?;
    tokio::time::timeout(Duration::from_secs(10), viewer_ep.online()).await?;

    let target = EndpointAddr::new(host_ep.id()).with_relay_url(relay_url);
    let host_task = tokio::spawn(async move {
        let incoming = host_ep.accept().await.ok_or("host accept 返回 None")?;
        let conn = incoming.await?;
        let (mut send, mut recv) = conn.accept_bi().await?;
        let data = recv.read_to_end(1024).await?;
        assert_eq!(data, b"ping-over-same-origin-relay");
        send.write_all(b"pong-over-same-origin-relay").await?;
        send.finish()?;
        let _ = tokio::time::timeout(Duration::from_secs(3), send.stopped()).await;
        conn.close(0u32.into(), b"ok");
        host_ep.close().await;
        Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
    });

    let viewer_conn = tokio::time::timeout(
        Duration::from_secs(10),
        viewer_ep.connect(target, TEST_ALPN),
    )
    .await??;
    let (mut send, mut recv) = viewer_conn.open_bi().await?;
    send.write_all(b"ping-over-same-origin-relay").await?;
    send.finish()?;
    let reply = recv.read_to_end(1024).await?;
    assert_eq!(reply, b"pong-over-same-origin-relay");
    viewer_conn.close(0u32.into(), b"ok");
    viewer_ep.close().await;
    host_task.await?.map_err(|err| err.to_string())?;
    Ok(())
}
