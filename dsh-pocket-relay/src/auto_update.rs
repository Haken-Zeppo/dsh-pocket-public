//! 中继自动更新：按间隔读取 admin 的已签名 manifest，发现更高版本的
//! relay 二进制时验签、校验 SHA-256 并原子替换，然后用新二进制重启自身。
//!
//! 默认开启；`DSH_POCKET_RELAY_AUTO_UPDATE=off` 可关闭。

use std::time::Duration;

use base64::Engine as _;
use serde_json::Value;
use tokio::task::JoinHandle;
use tracing::{info, warn};

/// admin 的 manifest 地址。
pub const DEFAULT_MANIFEST_URL: &str =
    "https://admin.hakeno.xyz/api/v1/manifest.json?channel=stable";
/// 默认每 6 小时检查一次。
pub const DEFAULT_INTERVAL_SECS: u64 = 6 * 60 * 60;
/// 最小检查间隔，避免误配置导致高频轮询。
pub const MIN_INTERVAL_SECS: u64 = 60;
/// 内置的 manifest 验签公钥（64 位十六进制）。
pub const MANIFEST_PUBLIC_KEY_HEX: &str =
    "6effe8b8ab68f8e057fd92ab05cbb0d678fb0dcd5f6c810ad21c49f2c58d3654";
const SIGNING_DOMAIN: &str = "dsh-pocket-manifest-v1\n";

#[derive(Clone, Debug)]
pub struct AutoUpdateConfig {
    pub enabled: bool,
    pub manifest_url: String,
    pub interval_secs: u64,
}

impl Default for AutoUpdateConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            manifest_url: DEFAULT_MANIFEST_URL.to_owned(),
            interval_secs: DEFAULT_INTERVAL_SECS,
        }
    }
}

impl AutoUpdateConfig {
    /// 从环境变量读取。开关默认开启；未知值按开启处理（配置写错不至于悄悄停掉更新）。
    pub fn from_env() -> Self {
        let enabled = match std::env::var("DSH_POCKET_RELAY_AUTO_UPDATE") {
            Ok(raw) => parse_enabled(&raw),
            Err(_) => true,
        };
        let manifest_url = std::env::var("DSH_POCKET_RELAY_AUTO_UPDATE_MANIFEST_URL")
            .ok()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| DEFAULT_MANIFEST_URL.to_owned());
        let interval_secs = std::env::var("DSH_POCKET_RELAY_AUTO_UPDATE_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(DEFAULT_INTERVAL_SECS)
            .max(MIN_INTERVAL_SECS);
        Self {
            enabled,
            manifest_url,
            interval_secs,
        }
    }
}

fn parse_enabled(raw: &str) -> bool {
    !matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "off" | "false" | "0" | "no"
    )
}

fn decode_hex(input: &str) -> Option<Vec<u8>> {
    let clean = input.trim();
    if !clean.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    for i in (0..clean.len()).step_by(2) {
        out.push(u8::from_str_radix(&clean[i..i + 2], 16).ok()?);
    }
    Some(out)
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 与 release-core 的 canonical_bytes 一致：对象键按字典序、无空白。
fn canonical_json(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&n.to_string()),
        Value::String(s) => out.push_str(&serde_json::to_string(s).unwrap_or_default()),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                canonical_json(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for (i, key) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(*key).unwrap_or_default());
                out.push(':');
                canonical_json(&map[*key], out);
            }
            out.push('}');
        }
    }
}

/// 验证 `ed25519:<base64>` 签名并解析 manifest。签名覆盖域前缀 + 去掉 signature 的规范化 JSON。
pub fn verify_manifest_text(text: &str) -> Result<Value, String> {
    verify_manifest_text_with_key(text, MANIFEST_PUBLIC_KEY_HEX)
}

pub fn verify_manifest_text_with_key(text: &str, public_key_hex: &str) -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(text).map_err(|e| format!("manifest JSON 无效: {e}"))?;
    let signature = value
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| "manifest 缺少 signature".to_owned())?;
    let signature = signature
        .strip_prefix("ed25519:")
        .ok_or_else(|| "signature 不是 ed25519:<base64>".to_owned())?;
    let sig_bytes = base64::engine::general_purpose::STANDARD
        .decode(signature)
        .map_err(|e| format!("signature base64 无效: {e}"))?;
    if sig_bytes.len() != 64 {
        return Err("signature 长度不是 64 字节".to_owned());
    }
    let key_bytes = decode_hex(public_key_hex).ok_or_else(|| "内置公钥格式错误".to_owned())?;
    if key_bytes.len() != 32 {
        return Err("内置公钥长度不是 32 字节".to_owned());
    }
    let mut unsigned = value.clone();
    if let Some(obj) = unsigned.as_object_mut() {
        obj.remove("signature");
    }
    let mut canonical = String::new();
    canonical_json(&unsigned, &mut canonical);
    let mut message = Vec::with_capacity(SIGNING_DOMAIN.len() + canonical.len());
    message.extend_from_slice(SIGNING_DOMAIN.as_bytes());
    message.extend_from_slice(canonical.as_bytes());
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, &key_bytes)
        .verify(&message, &sig_bytes)
        .map_err(|_| "manifest 签名校验失败".to_owned())?;
    if value.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err("不支持的 manifest schemaVersion".to_owned());
    }
    Ok(value)
}

/// semver 数字段比较：0.10.0 > 0.9.9，缺省段视为 0。
pub fn compare_versions(left: &str, right: &str) -> i32 {
    let parse = |v: &str| -> Vec<u64> {
        v.trim()
            .trim_start_matches(['v', 'V'])
            .split(['-', '+'])
            .next()
            .unwrap_or("")
            .split('.')
            .map(|p| p.parse::<u64>().unwrap_or(0))
            .collect()
    };
    let a = parse(left);
    let b = parse(right);
    let n = a.len().max(b.len()).max(3);
    for i in 0..n {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        if x != y {
            return if x < y { -1 } else { 1 };
        }
    }
    0
}

#[derive(Clone, Debug)]
pub struct RelayArtifact {
    pub url: String,
    pub fallback_url: Option<String>,
    pub size: u64,
    pub sha256: String,
    pub version: Option<String>,
}

/// 从 manifest 里选当前平台/架构的 relay 二进制（url 文件名带 dsh-pocket-relay 以区别 sidecar）。
pub fn select_relay_artifact(
    manifest: &Value,
    platform: &str,
    arch: &str,
) -> Option<RelayArtifact> {
    let items = manifest.get("artifacts")?.as_array()?;
    for item in items {
        let p = item.get("platform").and_then(Value::as_str).unwrap_or("");
        let a = item.get("arch").and_then(Value::as_str).unwrap_or("");
        let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
        let url = item.get("url").and_then(Value::as_str).unwrap_or("");
        if kind != "binary" || p != platform || a != arch {
            continue;
        }
        let name = url.rsplit('/').next().unwrap_or(url).to_ascii_lowercase();
        if !name.contains("dsh-pocket-relay") {
            continue;
        }
        return Some(RelayArtifact {
            url: url.to_owned(),
            fallback_url: item
                .get("fallbackUrl")
                .and_then(Value::as_str)
                .map(str::to_owned),
            size: item.get("size").and_then(Value::as_u64).unwrap_or(0),
            sha256: item
                .get("sha256")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned(),
            version: item
                .get("version")
                .and_then(Value::as_str)
                .map(str::to_owned),
        });
    }
    None
}

fn current_platform_arch() -> (&'static str, &'static str) {
    let platform = match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "macos",
        _ => "linux",
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "aarch64",
        _ => "x86_64",
    };
    (platform, arch)
}

fn verify_sha256(bytes: &[u8], expected: &str) -> bool {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    hex_encode(digest.as_ref()) == expected.to_ascii_lowercase()
}

/// 返回需要更新的版本和下载地址；没有新版本时返回 `None`。
pub async fn check_for_update(
    client: &reqwest::Client,
    manifest_url: &str,
) -> Result<Option<(String, RelayArtifact)>, String> {
    let response = client
        .get(manifest_url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("请求 manifest 失败: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("manifest HTTP {}", response.status()));
    }
    let text = response
        .text()
        .await
        .map_err(|e| format!("读取 manifest 失败: {e}"))?;
    let manifest = verify_manifest_text(&text)?;
    let (platform, arch) = current_platform_arch();
    let artifact = select_relay_artifact(&manifest, platform, arch)
        .ok_or_else(|| format!("manifest 没有 {platform}/{arch} 的 relay 二进制"))?;
    // 产物自带版本优先；没有时回退到 manifest 顶层 version（旧 manifest）。
    let version = artifact
        .version
        .clone()
        .or_else(|| {
            manifest
                .get("version")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .ok_or_else(|| "manifest 缺少 version".to_owned())?;
    if compare_versions(&version, env!("CARGO_PKG_VERSION")) <= 0 {
        return Ok(None);
    }
    Ok(Some((version, artifact)))
}

async fn download_and_verify(
    client: &reqwest::Client,
    artifact: &RelayArtifact,
) -> Result<Vec<u8>, String> {
    let urls: Vec<&str> = std::iter::once(artifact.url.as_str())
        .chain(artifact.fallback_url.as_deref())
        .collect();
    for url in urls {
        let response = match client
            .get(url)
            .header("Accept", "application/octet-stream")
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(_) => continue,
        };
        if !response.status().is_success() {
            continue;
        }
        let Ok(bytes) = response.bytes().await else {
            continue;
        };
        if artifact.size > 0 && bytes.len() as u64 != artifact.size {
            continue;
        }
        if !verify_sha256(&bytes, &artifact.sha256) {
            continue;
        }
        return Ok(bytes.to_vec());
    }
    Err("relay 二进制下载失败或校验不通过".to_owned())
}

fn install_and_restart(bytes: &[u8]) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("读取当前可执行文件路径失败: {e}"))?;
    let staged = exe.with_extension("new");
    std::fs::write(&staged, bytes).map_err(|e| format!("写入新二进制失败: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755));
    }
    std::fs::rename(&staged, &exe).map_err(|e| format!("替换旧二进制失败: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
        let err = std::process::Command::new(&exe).args(&args).exec();
        Err(format!("exec 新版本失败: {err}"))
    }
    #[cfg(not(unix))]
    {
        Ok(())
    }
}

/// 检查一次并执行安装。成功安装会 exec 新二进制（不返回）；没有新版本返回 `Ok(false)`。
pub async fn update_once(client: &reqwest::Client, manifest_url: &str) -> Result<bool, String> {
    let Some((version, artifact)) = check_for_update(client, manifest_url).await? else {
        return Ok(false);
    };
    info!(version = %version, "发现新的 relay 版本，开始下载");
    let bytes = download_and_verify(client, &artifact).await?;
    install_and_restart(&bytes)?;
    Ok(true)
}

/// 启动后台上报式的自动更新任务；关闭时返回 `None`。
pub fn spawn_auto_updater(config: AutoUpdateConfig) -> Option<JoinHandle<()>> {
    if !config.enabled {
        info!("relay 自动更新已关闭");
        return None;
    }
    Some(tokio::spawn(async move {
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                warn!(error = %e, "创建 auto-update HTTP 客户端失败");
                return;
            }
        };
        let mut ticker = tokio::time::interval(Duration::from_secs(
            config.interval_secs.max(MIN_INTERVAL_SECS),
        ));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticker.tick().await;
            match update_once(&client, &config.manifest_url).await {
                Ok(false) => {}
                Ok(true) => {}
                Err(e) => warn!(error = %e, "relay 自动更新检查失败，下一轮重试"),
            }
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../tests/fixtures/update-manifest-v0.2.0.json");

    #[test]
    fn verifies_the_live_manifest_fixture() {
        let manifest = verify_manifest_text(FIXTURE).unwrap();
        assert_eq!(manifest["version"], "0.2.0");
        assert_eq!(manifest["channel"], "stable");
    }

    #[test]
    fn rejects_a_tampered_manifest() {
        let tampered = FIXTURE.replace("\"version\":\"0.2.0\"", "\"version\":\"0.2.1\"");
        assert!(verify_manifest_text(&tampered).is_err());
    }

    #[test]
    fn selects_the_relay_binary_not_the_sidecar() {
        let manifest = verify_manifest_text(FIXTURE).unwrap();
        let linux = select_relay_artifact(&manifest, "linux", "x86_64").unwrap();
        assert!(linux.url.ends_with("dsh-pocket-relay-linux-x86_64"));
        let windows = select_relay_artifact(&manifest, "windows", "x86_64").unwrap();
        assert!(windows.url.ends_with("dsh-pocket-relay-windows-x86_64.exe"));
        assert!(select_relay_artifact(&manifest, "linux", "aarch64").is_some());
    }

    #[test]
    fn compares_versions() {
        assert_eq!(compare_versions("0.2.0", "0.2.0"), 0);
        assert_eq!(compare_versions("0.10.0", "0.9.9"), 1);
        assert_eq!(compare_versions("0.2.0", "0.2.1"), -1);
    }

    #[test]
    fn parses_enabled_default_off() {
        assert!(parse_enabled("on"));
        assert!(parse_enabled("yes"));
        assert!(!parse_enabled("off"));
        assert!(!parse_enabled("false"));
        assert!(!parse_enabled("0"));
        assert!(AutoUpdateConfig::default().enabled);
    }
}
