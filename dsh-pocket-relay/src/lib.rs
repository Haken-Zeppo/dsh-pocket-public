//! DSH Pocket Relay 库入口：组合内置 Iroh Relay、双端口 STUN、QAD 证书轮换与 Axum HTTP API。
//!
//! @author kongweiguang

pub mod analytics;
pub mod auto_update;
pub mod config;
pub mod domain;
pub mod error;
pub mod healthcheck;
pub mod http;
pub mod relay;
pub mod relay_tls;
pub mod stun;
pub mod usage_metrics;

use std::{
    net::SocketAddr,
    sync::{Arc, RwLock},
    time::Duration,
};

use chrono::{DateTime, Utc};
use tokio::{net::TcpListener, sync::oneshot, task::JoinHandle};
use tracing::{info, warn};

use crate::{
    config::ServerConfig,
    error::ServerError,
    http::{AppState, QadSanWarningGate, build_router},
    relay::EmbeddedRelay,
    relay_tls::{QadCertRotator, QadHealthCert},
    stun::EmbeddedStun,
};

const HTTP_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);
const MAINTENANCE_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);
/// 后台定时巡检自签名 QAD 证书剩余有效期的间隔（1 小时）。
const QAD_CERT_CHECK_INTERVAL: Duration = Duration::from_secs(60 * 60);

/// 运行中的 `dsh-pocket-relay` 完整服务实例句柄，提供实际监听地址查询、热轮换观测与有界优雅关闭。
pub struct RunningServer {
    http_addr: SocketAddr,
    relay_addr: Option<SocketAddr>,
    relay_quic_addr: Option<SocketAddr>,
    advertised_relay_url: Option<String>,
    embedded_relay_enabled: bool,
    relay: EmbeddedRelay,
    stun: EmbeddedStun,
    http_shutdown_tx: Option<oneshot::Sender<()>>,
    http_task: JoinHandle<Result<(), ServerError>>,
    maintenance_shutdown_tx: Option<oneshot::Sender<()>>,
    maintenance_task: JoinHandle<()>,
    /// 遥测关闭时为 `None`，开启后保存后台上报任务句柄以便停机时取消。
    analytics_task: Option<JoinHandle<()>>,
}

impl RunningServer {
    /// 按配置启动服务端（内置/外置 Relay、HTTP API 与可选双端口 STUN）。
    pub async fn start(config: ServerConfig) -> Result<Self, ServerError> {
        config.validate()?;

        let shared_qad_cert_state = Arc::new(RwLock::new(QadHealthCert::default()));
        let relay = EmbeddedRelay::start_with_shared_cert_state(
            &config,
            Arc::clone(&shared_qad_cert_state),
        )
        .await?;
        let relay_addr = relay.bound_addr();
        let relay_proxy_addr = relay.local_proxy_target();
        let relay_quic_addr = relay.quic_bound_addr();
        let advertised_relay_url = relay.advertised_url().map(str::to_owned);
        let embedded_relay_enabled = relay.is_embedded_enabled();
        let relay_quic_port = relay_quic_addr.map(|addr| addr.port());

        let listener = match TcpListener::bind(config.bind).await {
            Ok(listener) => listener,
            Err(err) => {
                // HTTP 端口绑定失败时立即关闭已启动的内置中继，避免残留监听套接字。
                relay.shutdown().await;
                return Err(ServerError::Internal(format!(
                    "绑定 HTTP 监听地址 `{}` 失败：{err}",
                    config.bind
                )));
            }
        };
        let http_addr = match listener.local_addr() {
            Ok(addr) => addr,
            Err(err) => {
                relay.shutdown().await;
                return Err(ServerError::Internal(format!(
                    "读取 HTTP 本地监听地址失败：{err}"
                )));
            }
        };

        // STUN 与内置 Relay 解耦：即使禁用内置 Relay，只要未禁用 STUN 仍独立启动并发布发现信息。
        let stun = EmbeddedStun::start(&config).await;
        let router = build_router(AppState {
            config: Arc::new(config.clone()),
            advertised_relay_url: advertised_relay_url.clone(),
            embedded_relay_enabled,
            embedded_relay_bound_addr: relay_addr,
            embedded_relay_proxy_addr: relay_proxy_addr,
            relay_quic_port,
            relay_stun_ports: stun.ports(),
            qad_cert_health: shared_qad_cert_state,
            qad_san_warning_gate: Arc::new(QadSanWarningGate::default()),
        });
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let http_task = tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await
            .map_err(|err| ServerError::Internal(format!("HTTP 服务运行异常：{err}")))
        });

        let (maint_shutdown_tx, maint_shutdown_rx) = oneshot::channel::<()>();
        let maintenance_task = spawn_maintenance_task(relay.qad_cert_rotator(), maint_shutdown_rx);

        let analytics_task = analytics::spawn_reporter(
            &config.analytics,
            &config.data_dir,
            config.public_relay_url.as_deref(),
        );
        if analytics_task.is_some() {
            info!(
                analytics_endpoint = %config.analytics.endpoint,
                analytics_interval_secs = config.analytics.interval_secs,
                "实例遥测上报已开启"
            );
        }

        info!(
            http_bind = %http_addr,
            relay_bind = ?relay_addr,
            relay_quic_bind = ?relay_quic_addr,
            relay_stun_ports = ?stun.ports(),
            relay_url = ?advertised_relay_url,
            extra_stun_site_count = config.extra_stun_sites.len(),
            trusted_proxy_count = config.trusted_proxies.len(),
            "dsh-pocket-relay 已就绪"
        );

        Ok(Self {
            http_addr,
            relay_addr,
            relay_quic_addr,
            advertised_relay_url,
            embedded_relay_enabled,
            relay,
            stun,
            http_shutdown_tx: Some(shutdown_tx),
            http_task,
            maintenance_shutdown_tx: Some(maint_shutdown_tx),
            maintenance_task,
            analytics_task,
        })
    }

    /// 返回 HTTP JSON API 实际监听的套接字地址。
    pub fn http_addr(&self) -> SocketAddr {
        self.http_addr
    }

    /// 返回 HTTP API 根地址（`http://<http_addr>`），便于测试客户端直连。
    pub fn http_base_url(&self) -> String {
        format!("http://{}", self.http_addr)
    }

    /// 返回内置 Iroh Relay 实际监听地址（禁用内置中继时返回 `None`）。
    pub fn relay_addr(&self) -> Option<SocketAddr> {
        self.relay_addr
    }

    /// 返回内置 Iroh Relay QUIC 地址发现（QAD）实际监听的 UDP 套接字地址（禁用时返回 `None`）。
    pub fn relay_quic_addr(&self) -> Option<SocketAddr> {
        self.relay_quic_addr
    }

    /// 返回健康检查对外通告的中继地址。
    pub fn advertised_relay_url(&self) -> Option<&str> {
        self.advertised_relay_url.as_deref()
    }

    /// 返回内置 Iroh Relay 是否处于启用状态。
    pub fn embedded_relay_enabled(&self) -> bool {
        self.embedded_relay_enabled
    }

    /// 返回当前自动签发 QAD 证书的到期 Unix 时间戳（未启用 QAD 或外部自定义证书返回 `None`）。
    pub fn relay_quic_cert_not_after_unix(&self) -> Option<i64> {
        self.relay.quic_cert_not_after_unix()
    }

    /// 返回当前自动签发 QAD 证书覆盖的规范化 SAN 主机集合；外部自管证书返回 `None`。
    pub fn relay_quic_cert_covered_san_hosts(&self) -> Option<std::collections::BTreeSet<String>> {
        self.relay.quic_cert_covered_san_hosts()
    }

    /// 在指定时刻触发一次 QAD 证书有效期检查与必要的原子热轮换，返回是否发生重签切换。
    pub fn check_and_rotate_qad_cert_at(&self, now: DateTime<Utc>) -> Result<bool, ServerError> {
        self.relay.check_and_rotate_qad_cert_at(now)
    }

    /// 在有界超时内依次优雅停止后台维护任务、HTTP 服务与内置 Iroh Relay，释放全部监听端口与任务。
    /// 先停止对外发布端口，再回收 STUN 套接字。
    pub async fn shutdown(mut self) -> Result<(), ServerError> {
        if let Some(task) = self.analytics_task.take() {
            task.abort();
            let _ = task.await;
        }
        if let Some(tx) = self.maintenance_shutdown_tx.take() {
            let _ = tx.send(());
        }
        let maint_abort = self.maintenance_task.abort_handle();
        if tokio::time::timeout(MAINTENANCE_SHUTDOWN_TIMEOUT, self.maintenance_task)
            .await
            .is_err()
        {
            maint_abort.abort();
            warn!("后台运维巡检任务关闭超时，已强制中止");
        }

        if let Some(tx) = self.http_shutdown_tx.take() {
            let _ = tx.send(());
        }
        let abort_handle = self.http_task.abort_handle();
        let http_result = match tokio::time::timeout(HTTP_SHUTDOWN_TIMEOUT, self.http_task).await {
            Ok(Ok(res)) => res,
            Ok(Err(join_err)) => Err(ServerError::Internal(format!(
                "HTTP 服务任务异常终止：{join_err}"
            ))),
            Err(_) => {
                abort_handle.abort();
                warn!("HTTP 服务优雅停机超过 5 秒，已强制中止");
                Ok(())
            }
        };
        self.stun.shutdown().await;
        self.relay.shutdown().await;
        http_result
    }
}

/// 启动后台周期维护任务：每 1 小时检查并热轮换临期自签 QAD 证书。
fn spawn_maintenance_task(
    qad_rotator: Option<QadCertRotator>,
    mut shutdown_rx: oneshot::Receiver<()>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut cert_tick = tokio::time::interval(QAD_CERT_CHECK_INTERVAL);
        cert_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        cert_tick.tick().await;

        loop {
            tokio::select! {
                _ = &mut shutdown_rx => {
                    break;
                }
                _ = cert_tick.tick() => {
                    if let Some(rotator) = qad_rotator.clone() {
                        match tokio::task::spawn_blocking(move || rotator.check_and_rotate_at(Utc::now())).await {
                            Ok(Ok(_)) => {}
                            Ok(Err(err)) => {
                                warn!(error = %err, "后台巡检并热轮换 QUIC QAD 证书失败");
                            }
                            Err(err) => {
                                warn!(error = %err, "后台 QAD 证书轮换阻塞任务异常退出");
                            }
                        }
                    }
                }
            }
        }
    })
}
