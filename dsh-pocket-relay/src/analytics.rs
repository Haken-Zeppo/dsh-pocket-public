//! 实例遥测上报：仅在显式开启后按固定间隔把最小化的实例信息 POST 到后台接收端。
//!
//! 上报内容只有随机实例 ID、版本、镜像 tag、对外地址与汇总计数，不包含任何用户、设备或连接标识。
//!
//! @author kongweiguang

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

use reqwest::{Client, StatusCode};
use serde::Serialize;
use tokio::{
    task::JoinHandle,
    time::{MissedTickBehavior, interval},
};
use tracing::{debug, warn};
use uuid::Uuid;

use crate::config::{AnalyticsConfig, AnalyticsMode, AnalyticsToken};

/// 实例 ID 文件名，位于 `data_dir` 下。
pub const INSTANCE_ID_FILE_NAME: &str = "analytics-instance-id";
/// 单次上报请求的整体超时（含建立连接、发送与等待响应头）。
pub const REPORT_TIMEOUT: Duration = Duration::from_secs(15);

/// 一次实例遥测上报的 JSON 请求体，字段名即后台接收端的 snake_case 契约。
#[derive(Clone, Debug, Serialize)]
pub struct InstanceReport {
    pub instance_id: String,
    pub version: String,
    pub image_tag: String,
    pub public_url: String,
    pub active_connections: i64,
    pub bytes: i64,
}

/// 上报任务的固定设置；`base` 中的 `instance_id` 每轮由实例 ID 填充。
struct ReporterSettings {
    endpoint: String,
    token: Option<AnalyticsToken>,
    interval: Duration,
    base: InstanceReport,
}

/// 读取 `data_dir/analytics-instance-id`；文件缺失或内容不是合法 UUID 时生成新的 v4 UUID 并覆盖写入。
///
/// 读取到的合法 UUID 统一规范为带连字符的小写形式；文件权限尽力收紧为 0600（Unix）。
pub fn load_or_create_instance_id(data_dir: &Path) -> std::io::Result<String> {
    let path = data_dir.join(INSTANCE_ID_FILE_NAME);
    match fs::read_to_string(&path) {
        Ok(content) => {
            if let Some(id) = parse_instance_id(&content) {
                restrict_permissions(&path);
                return Ok(id);
            }
        }
        // 文件不存在或内容不是合法 UTF-8 时都按非法内容处理，随后重新生成并覆盖。
        Err(err)
            if matches!(
                err.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidData
            ) => {}
        Err(err) => return Err(err),
    }

    let id = Uuid::new_v4().to_string();
    write_instance_id(data_dir, &path, &id)?;
    Ok(id)
}

/// 启动后台上报任务；遥测未开启时返回 `None`，不创建实例 ID、不创建 HTTP 客户端。
///
/// 任务在启动后立即上报一次，之后每个间隔上报一次；发送失败只记录告警并等待下一轮。
/// 调用方通过丢弃或中止返回的 `JoinHandle` 取消任务。
pub fn spawn_reporter(
    config: &AnalyticsConfig,
    data_dir: &Path,
    public_relay_url: Option<&str>,
) -> Option<JoinHandle<()>> {
    if config.mode != AnalyticsMode::On {
        return None;
    }

    // reqwest 使用 rustls-no-provider，TLS 加密提供方由本进程已启用的 ring 提供。
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = match Client::builder()
        .timeout(REPORT_TIMEOUT)
        .user_agent(concat!("dsh-pocket-relay/", env!("CARGO_PKG_VERSION")))
        .build()
    {
        Ok(client) => client,
        Err(err) => {
            warn!(error = %err, "创建实例遥测 HTTP 客户端失败，跳过实例遥测上报");
            return None;
        }
    };

    let settings = ReporterSettings {
        endpoint: config.endpoint.clone(),
        token: config.token.clone(),
        // 配置校验已限制间隔下限；这里兜底防止手工构造的零间隔让定时器 panic。
        interval: Duration::from_secs(config.interval_secs.max(1)),
        base: InstanceReport {
            instance_id: String::new(),
            version: env!("CARGO_PKG_VERSION").to_owned(),
            image_tag: config.image_tag.clone(),
            public_url: public_relay_url.unwrap_or_default().to_owned(),
            // relay 当前不统计连接数与流量，先上报 0，避免为上报改动转发核心。
            active_connections: 0,
            bytes: 0,
        },
    };
    let data_dir = data_dir.to_path_buf();
    Some(tokio::spawn(async move {
        run_reporter(client, settings, data_dir).await;
    }))
}

/// 周期上报循环：首次 tick 立即完成，因此服务就绪后会马上上报一次。
async fn run_reporter(client: Client, settings: ReporterSettings, data_dir: PathBuf) {
    let mut ticker = interval(settings.interval);
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut instance_id: Option<String> = None;

    loop {
        ticker.tick().await;
        if instance_id.is_none() {
            match load_or_create_instance_id(&data_dir) {
                Ok(id) => {
                    debug!(instance_id = %id, "实例遥测实例 ID 已就绪");
                    instance_id = Some(id);
                }
                Err(err) => {
                    warn!(
                        error = %err,
                        path = %data_dir.join(INSTANCE_ID_FILE_NAME).display(),
                        "读取或生成实例遥测实例 ID 失败，等待下一轮重试"
                    );
                    continue;
                }
            }
        }
        let Some(id) = instance_id.as_deref() else {
            continue;
        };

        let mut report = settings.base.clone();
        report.instance_id = id.to_owned();
        let (active_connections, bytes) = crate::usage_metrics::snapshot();
        report.active_connections = active_connections;
        report.bytes = bytes;
        match report_once(
            &client,
            &settings.endpoint,
            settings.token.as_ref(),
            &report,
        )
        .await
        {
            Ok(status) if status.is_success() => {
                debug!(status = status.as_u16(), "实例遥测上报成功");
            }
            Ok(status) => {
                warn!(
                    status = status.as_u16(),
                    endpoint = %settings.endpoint,
                    "实例遥测上报返回非 2xx 响应，等待下一轮重试"
                );
            }
            Err(err) => {
                warn!(
                    error = %err,
                    endpoint = %settings.endpoint,
                    "实例遥测上报请求失败，等待下一轮重试"
                );
            }
        }
    }
}

/// 发送一次上报请求并返回响应状态码，不读取响应体；网络错误原样返回给调用方记录告警。
async fn report_once(
    client: &Client,
    endpoint: &str,
    token: Option<&AnalyticsToken>,
    report: &InstanceReport,
) -> Result<StatusCode, reqwest::Error> {
    let mut request = client.post(endpoint).json(report);
    if let Some(token) = token {
        request = request.bearer_auth(token.as_str());
    }
    let response = request.send().await?;
    Ok(response.status())
}

/// 解析实例 ID 文件内容：仅接受单独一个合法 UUID，忽略首尾空白，其余一律视为非法。
fn parse_instance_id(content: &str) -> Option<String> {
    let trimmed = content.trim();
    if trimmed.is_empty() || trimmed.contains(char::is_whitespace) {
        return None;
    }
    Uuid::parse_str(trimmed)
        .ok()
        .map(|id| id.hyphenated().to_string())
}

/// 创建数据目录并写入「一行 UUID + 换行」；Unix 下创建文件时即施加 0600。
fn write_instance_id(data_dir: &Path, path: &Path, id: &str) -> std::io::Result<()> {
    fs::create_dir_all(data_dir)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(format!("{id}\n").as_bytes())?;
    file.sync_all()?;
    drop(file);
    restrict_permissions(path);
    Ok(())
}

/// 将已存在的实例 ID 文件权限收紧为 0600；失败只告警，不影响读取到的 ID 继续上报。
fn restrict_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) = fs::set_permissions(path, fs::Permissions::from_mode(0o600)) {
            warn!(
                error = %err,
                path = %path.display(),
                "设置实例遥测 ID 文件权限 0600 失败"
            );
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        net::SocketAddr,
        sync::{Arc, Mutex as StdMutex},
    };

    use axum::{
        Json as AxumJson, Router,
        extract::State,
        http::{HeaderMap, Method, StatusCode, Uri, header},
        routing::post,
    };
    use serde_json::{Value, json};
    use tokio::{net::TcpListener, sync::mpsc};

    use super::*;

    #[derive(Clone)]
    struct CapturedRequest {
        method: Method,
        path: String,
        headers: HeaderMap,
        body: Value,
    }

    struct StubState {
        sender: mpsc::UnboundedSender<CapturedRequest>,
        statuses: StdMutex<VecDeque<StatusCode>>,
    }

    async fn ingest_handler(
        State(state): State<Arc<StubState>>,
        method: Method,
        uri: Uri,
        headers: HeaderMap,
        AxumJson(body): AxumJson<Value>,
    ) -> StatusCode {
        let _ = state.sender.send(CapturedRequest {
            method,
            path: uri.path().to_owned(),
            headers,
            body,
        });
        state
            .statuses
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(StatusCode::OK)
    }

    async fn start_stub(
        statuses: &[StatusCode],
    ) -> (
        SocketAddr,
        mpsc::UnboundedReceiver<CapturedRequest>,
        JoinHandle<()>,
    ) {
        let (sender, receiver) = mpsc::unbounded_channel();
        let state = Arc::new(StubState {
            sender,
            statuses: StdMutex::new(statuses.iter().copied().collect()),
        });
        let app = Router::new()
            .route("/api/v1/ingest/instances", post(ingest_handler))
            .with_state(state);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (addr, receiver, server)
    }

    fn on_config(endpoint: String, interval_secs: u64) -> AnalyticsConfig {
        AnalyticsConfig {
            mode: AnalyticsMode::On,
            endpoint,
            token: None,
            interval_secs,
            image_tag: "ghcr.io/example/relay:0.2.0".to_owned(),
        }
    }

    #[test]
    fn off_mode_does_not_spawn_reporter_or_create_instance_id() {
        let dir = tempfile::tempdir().unwrap();
        let config = AnalyticsConfig::default();
        assert!(spawn_reporter(&config, dir.path(), None).is_none());
        assert!(!dir.path().join(INSTANCE_ID_FILE_NAME).exists());
    }

    #[test]
    fn report_serializes_snake_case_contract() {
        let report = InstanceReport {
            instance_id: "11111111-1111-4111-8111-111111111111".to_owned(),
            version: "0.2.0".to_owned(),
            image_tag: "ghcr.io/example/relay:0.2.0".to_owned(),
            public_url: "https://relay.example.com".to_owned(),
            active_connections: 0,
            bytes: 0,
        };
        let value = serde_json::to_value(&report).unwrap();
        assert_eq!(
            value,
            json!({
                "instance_id": "11111111-1111-4111-8111-111111111111",
                "version": "0.2.0",
                "image_tag": "ghcr.io/example/relay:0.2.0",
                "public_url": "https://relay.example.com",
                "active_connections": 0,
                "bytes": 0
            })
        );
    }

    #[test]
    fn instance_id_is_persisted_as_one_uuid_line_with_0600() {
        let dir = tempfile::tempdir().unwrap();
        let id = load_or_create_instance_id(dir.path()).unwrap();
        let parsed = Uuid::parse_str(&id).unwrap();
        assert_eq!(parsed.get_version_num(), 4);
        assert_eq!(id.len(), 36);

        let path = dir.path().join(INSTANCE_ID_FILE_NAME);
        assert_eq!(fs::read_to_string(&path).unwrap(), format!("{id}\n"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        assert_eq!(load_or_create_instance_id(dir.path()).unwrap(), id);
    }

    #[test]
    fn existing_valid_instance_id_is_reused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(INSTANCE_ID_FILE_NAME);
        let fixed = "11111111-1111-4111-8111-111111111111";
        fs::write(&path, format!("{fixed}\n")).unwrap();
        assert_eq!(load_or_create_instance_id(dir.path()).unwrap(), fixed);
        assert_eq!(fs::read_to_string(&path).unwrap(), format!("{fixed}\n"));
    }

    #[test]
    fn invalid_instance_id_is_regenerated_and_overwritten() {
        let fixed = "11111111-1111-4111-8111-111111111111";
        for invalid in ["not-a-uuid\n", "", &format!("{fixed}\nextra\n")] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(INSTANCE_ID_FILE_NAME);
            fs::write(&path, invalid).unwrap();

            let id = load_or_create_instance_id(dir.path()).unwrap();
            assert!(Uuid::parse_str(&id).is_ok());
            assert_ne!(id, fixed);
            assert_eq!(fs::read_to_string(&path).unwrap(), format!("{id}\n"));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o600, "非法内容被覆盖后权限应保持 0600");
            }
        }
    }

    #[test]
    fn non_utf8_instance_id_file_is_regenerated() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(INSTANCE_ID_FILE_NAME);
        fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();

        let id = load_or_create_instance_id(dir.path()).unwrap();
        assert!(Uuid::parse_str(&id).is_ok());
        assert_eq!(fs::read_to_string(&path).unwrap(), format!("{id}\n"));
    }

    #[test]
    fn instance_id_file_is_created_in_nested_data_dir() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("nested").join("data");
        let id = load_or_create_instance_id(&nested).unwrap();
        assert!(Uuid::parse_str(&id).is_ok());
        assert!(nested.join(INSTANCE_ID_FILE_NAME).is_file());
    }

    #[test]
    fn instance_id_creation_failure_returns_error() {
        let dir = tempfile::tempdir().unwrap();
        let file_as_dir = dir.path().join("data-is-a-file");
        fs::write(&file_as_dir, b"x").unwrap();
        assert!(load_or_create_instance_id(&file_as_dir).is_err());
    }

    #[tokio::test]
    async fn reporter_posts_expected_payload_with_bearer_token() {
        let (addr, mut requests, server) = start_stub(&[StatusCode::OK]).await;
        let dir = tempfile::tempdir().unwrap();
        let config = AnalyticsConfig {
            mode: AnalyticsMode::On,
            endpoint: format!("http://{addr}/api/v1/ingest/instances"),
            token: Some(AnalyticsToken::new("test-token")),
            interval_secs: 900,
            image_tag: "ghcr.io/example/relay:0.2.0".to_owned(),
        };

        let task = spawn_reporter(&config, dir.path(), Some("https://relay.example.com"))
            .expect("开启遥测时应启动上报任务");
        let captured = tokio::time::timeout(Duration::from_secs(10), requests.recv())
            .await
            .unwrap()
            .expect("应收到一次上报请求");

        assert_eq!(captured.method, Method::POST);
        assert_eq!(captured.path, "/api/v1/ingest/instances");
        assert_eq!(
            captured
                .headers
                .get(header::AUTHORIZATION)
                .and_then(|value| value.to_str().ok()),
            Some("Bearer test-token")
        );
        assert!(
            captured
                .headers
                .get(header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.starts_with("application/json"))
        );

        let instance_id = fs::read_to_string(dir.path().join(INSTANCE_ID_FILE_NAME))
            .unwrap()
            .trim()
            .to_owned();
        assert!(Uuid::parse_str(&instance_id).is_ok());
        assert_eq!(
            captured.body,
            json!({
                "instance_id": instance_id,
                "version": env!("CARGO_PKG_VERSION"),
                "image_tag": "ghcr.io/example/relay:0.2.0",
                "public_url": "https://relay.example.com",
                "active_connections": 0,
                "bytes": 0
            })
        );
        assert_eq!(captured.body.as_object().unwrap().len(), 6);

        task.abort();
        let _ = task.await;
        server.abort();
    }

    #[tokio::test]
    async fn reporter_without_token_and_public_url_sends_optional_fields_empty() {
        let (addr, mut requests, server) = start_stub(&[StatusCode::OK]).await;
        let dir = tempfile::tempdir().unwrap();
        let config = AnalyticsConfig {
            image_tag: String::new(),
            ..on_config(format!("http://{addr}/api/v1/ingest/instances"), 900)
        };

        let task = spawn_reporter(&config, dir.path(), None).expect("开启遥测时应启动上报任务");
        let captured = tokio::time::timeout(Duration::from_secs(10), requests.recv())
            .await
            .unwrap()
            .expect("应收到一次上报请求");

        assert!(captured.headers.get(header::AUTHORIZATION).is_none());
        assert_eq!(captured.body["image_tag"], "");
        assert_eq!(captured.body["public_url"], "");

        task.abort();
        let _ = task.await;
        server.abort();
    }

    #[tokio::test]
    async fn reporter_retries_after_server_error_without_panicking() {
        let (addr, mut requests, server) =
            start_stub(&[StatusCode::INTERNAL_SERVER_ERROR, StatusCode::OK]).await;
        let dir = tempfile::tempdir().unwrap();
        // 单测用 1 秒间隔缩短等待，配置校验仍强制部署时最小 30 秒。
        let config = on_config(format!("http://{addr}/api/v1/ingest/instances"), 1);

        let task = spawn_reporter(&config, dir.path(), None).expect("开启遥测时应启动上报任务");
        let first = tokio::time::timeout(Duration::from_secs(10), requests.recv())
            .await
            .unwrap()
            .expect("应收到首次上报");
        let second = tokio::time::timeout(Duration::from_secs(10), requests.recv())
            .await
            .unwrap()
            .expect("500 之后应继续下一轮上报");

        assert_eq!(first.body["instance_id"], second.body["instance_id"]);
        assert!(!task.is_finished(), "单次 500 不应终止上报任务");

        task.abort();
        let _ = task.await;
        server.abort();
    }

    #[tokio::test]
    async fn reporter_keeps_running_after_connection_failure() {
        // 预留一个端口后立即释放，使上报目标稳定返回连接拒绝。
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);

        let dir = tempfile::tempdir().unwrap();
        let config = on_config(format!("http://{addr}/api/v1/ingest/instances"), 1);
        let task = spawn_reporter(&config, dir.path(), None).expect("开启遥测时应启动上报任务");

        tokio::time::sleep(Duration::from_millis(1300)).await;
        assert!(
            !task.is_finished(),
            "连接失败不应终止上报任务，应等待下一轮重试"
        );

        task.abort();
        let _ = task.await;
    }

    #[tokio::test]
    async fn reporter_keeps_running_when_instance_id_cannot_be_persisted() {
        let dir = tempfile::tempdir().unwrap();
        let blocking_path = dir.path().join("data-is-a-file");
        fs::write(&blocking_path, b"x").unwrap();
        let config = on_config("http://127.0.0.1:1/api/v1/ingest/instances".to_owned(), 1);

        let task = spawn_reporter(&config, &blocking_path, None).expect("开启遥测时应启动上报任务");
        tokio::time::sleep(Duration::from_millis(1300)).await;
        assert!(
            !task.is_finished(),
            "实例 ID 无法持久化时应等待下一轮重试而不是终止任务"
        );

        task.abort();
        let _ = task.await;
    }
}
