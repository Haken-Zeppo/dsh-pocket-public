use std::error::Error;
use std::time::{Duration, Instant};

use bytes::Bytes;
use pocket_net::{MessageKind, connect_client, fetch_health};

const CODE: &str = "ABCDEF-234567";

fn frame(stream: u32, kind: u8, payload: &[u8]) -> Bytes {
    let mut out = Vec::with_capacity(6 + payload.len());
    out.push(1);
    out.extend_from_slice(&stream.to_be_bytes());
    out.push(kind);
    out.extend_from_slice(payload);
    Bytes::from(out)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    let server = std::env::var("DSH_E2E_SERVER")?;
    let host_id = std::env::var("DSH_E2E_HOST_ID")?;
    let code = std::env::var("DSH_E2E_CODE").unwrap_or_else(|_| CODE.to_owned());
    let relay_only = std::env::var("DSH_E2E_RELAY_ONLY").map_or(true, |value| value != "0");
    let health = fetch_health(&server).await?;
    let mut client_secret = [0u8; 32];
    getrandom::fill(&mut client_secret)?;
    let mut client = connect_client(
        client_secret,
        &health,
        relay_only,
        &host_id,
        &code,
        Instant::now() + Duration::from_secs(25),
    )
    .await?;

    let mut host_info = None;
    let mut web_port = 0u16;
    for _ in 0..8 {
        let message = tokio::time::timeout(Duration::from_secs(5), client.recv_link())
            .await??
            .expect("host message");
        assert_eq!(message.kind(), MessageKind::Text);
        let value: serde_json::Value = serde_json::from_slice(message.payload())?;
        let kind = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
        println!("host text type={kind}");
        if kind == "host-info" {
            println!(
                "host-info name={} fileRoot={} webPort={}",
                value.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                value.get("fileRoot").and_then(|v| v.as_str()).unwrap_or(""),
                value.get("webPort").and_then(|v| v.as_u64()).unwrap_or(0),
            );
            web_port = value
                .get("webPort")
                .and_then(|v| v.as_u64())
                .and_then(|v| u16::try_from(v).ok())
                .expect("host-info webPort");
            assert!(value.get("endpointId").and_then(|v| v.as_str()).is_some());
            for legacy in [
                "directPort",
                "lanAddresses",
                "publicAddress",
                "udpCandidates",
                "udpNat",
                "udpStun",
            ] {
                assert!(value.get(legacy).is_none(), "legacy field leaked: {legacy}");
            }
            host_info = Some(value);
            break;
        }
    }
    assert!(host_info.is_some(), "host-info was not delivered");
    println!("path after host-info: {:?}", client.path_snapshot());
    if std::env::var_os("DSH_E2E_EXPECT_LOGIN_URL").is_some() {
        let message = tokio::time::timeout(Duration::from_secs(5), client.recv_link())
            .await??
            .expect("login-url message");
        assert_eq!(message.kind(), MessageKind::Text);
        let value: serde_json::Value = serde_json::from_slice(message.payload())?;
        assert_eq!(
            value.get("type").and_then(|v| v.as_str()),
            Some("login-url")
        );
        println!("host text type=login-url (value redacted)");
    }
    println!("path before file-list: {:?}", client.path_snapshot());

    client
        .send_text(r#"{"type":"file-list","id":"e2e-list","path":""}"#)
        .await?;
    let mut file_list = None;
    for _ in 0..16 {
        let message = tokio::time::timeout(Duration::from_secs(20), client.recv_link()).await??;
        let Some(message) = message else {
            println!("path when closed: {:?}", client.path_snapshot());
            panic!("host closed before file-list response");
        };
        if message.kind() != MessageKind::Text {
            continue;
        }
        let value: serde_json::Value = serde_json::from_slice(message.payload())?;
        println!(
            "file-list wait text type={} id={}",
            value.get("type").and_then(|v| v.as_str()).unwrap_or(""),
            value.get("id").and_then(|v| v.as_str()).unwrap_or(""),
        );
        if value.get("type").and_then(|v| v.as_str()) == Some("file-list-result")
            && value.get("id").and_then(|v| v.as_str()) == Some("e2e-list")
        {
            let entries = value
                .get("entries")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            if let Some(error) = value.get("error").and_then(|v| v.as_str()) {
                println!("file-list error={error}");
            }
            assert!(value.get("error").is_none(), "file-list returned an error");
            println!("file-list entries={}", entries.len());
            file_list = Some(entries);
            break;
        }
    }
    assert!(file_list.is_some(), "file-list response was not delivered");

    client.send_binary(frame(7, 1, &[])).await?;
    let mut opened = false;
    for _ in 0..8 {
        let message = tokio::time::timeout(Duration::from_secs(5), client.recv_link())
            .await??
            .expect("stream response");
        if message.kind() != MessageKind::Binary || message.payload().len() < 6 {
            continue;
        }
        let body = &message.payload()[6..];
        let stream = u32::from_be_bytes(message.payload()[1..5].try_into()?);
        match message.payload()[5] {
            2 if stream == 7 => {
                opened = true;
                println!("stream open-ack stream={stream}");
                break;
            }
            5 if stream == 7 => panic!("host stream error: {}", String::from_utf8_lossy(body)),
            _ => {}
        }
    }
    assert!(opened, "OPEN_ACK was not received");
    let request =
        format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{web_port}\r\nConnection: close\r\n\r\n");
    client.send_binary(frame(7, 3, request.as_bytes())).await?;
    let mut http = Vec::new();
    for _ in 0..16 {
        let message = tokio::time::timeout(Duration::from_secs(5), client.recv_link())
            .await??
            .expect("HTTP response");
        if message.kind() != MessageKind::Binary || message.payload().len() < 6 {
            continue;
        }
        let stream = u32::from_be_bytes(message.payload()[1..5].try_into()?);
        if stream != 7 {
            continue;
        }
        match message.payload()[5] {
            3 => {
                http.extend_from_slice(&message.payload()[6..]);
                if http.len() > 64 {
                    break;
                }
            }
            5 => panic!(
                "host stream error: {}",
                String::from_utf8_lossy(&message.payload()[6..])
            ),
            _ => {}
        }
    }
    assert!(
        http.starts_with(b"HTTP/1.1"),
        "DSH Web did not answer over the tunnel"
    );
    let status = String::from_utf8_lossy(
        &http[..http.iter().position(|b| *b == b'\n').unwrap_or(http.len())],
    );
    println!("DSH HTTP status={}", status.trim());
    client.shutdown(Duration::from_secs(2)).await?;
    Ok(())
}
