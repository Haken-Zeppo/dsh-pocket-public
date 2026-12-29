//! 服务端启动配置：统一合并 CLI 参数、环境变量与可选 TOML 配置文件并执行启动前强校验。
//!
//! 优先级从高到低：命令行参数 > 环境变量（`DSH_POCKET_RELAY_*`）> TOML 配置文件 > 安全默认值。
//!
//! @author kongweiguang

use std::{
    collections::HashSet,
    fmt, fs,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    str::FromStr,
};

use clap::Parser;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::{domain::IpCidr, error::ServerError};

/// 默认 HTTP API 监听地址。
pub const DEFAULT_HTTP_BIND: &str = "0.0.0.0:21116";
/// 默认内置 Iroh Relay 监听地址。
pub const DEFAULT_RELAY_BIND: &str = "0.0.0.0:3340";
/// 默认内置 Iroh Relay QUIC 地址发现（QAD）UDP 监听地址。
pub const DEFAULT_RELAY_QUIC_BIND: &str = "0.0.0.0:7842";
/// 默认内置 Iroh Relay QUIC 地址发现（QAD）UDP 端口。
pub const DEFAULT_RELAY_QUIC_PORT: u16 = 7842;
/// 默认数据目录（存放自动签发的 QAD 证书与私钥元数据）。
pub const DEFAULT_DATA_DIR: &str = "./data";
/// 默认的实例遥测上报地址（后台实例接收端）。
pub const DEFAULT_ANALYTICS_ENDPOINT: &str = "https://dshrelay.hakeno.xyz/api/v1/ingest/instances";
/// 默认的实例遥测上报间隔（秒）。
pub const DEFAULT_ANALYTICS_INTERVAL_SECS: u64 = 900;
/// 实例遥测上报间隔下限（秒），避免过于频繁地写入后台。
pub const MIN_ANALYTICS_INTERVAL_SECS: u64 = 30;
/// 最大允许加载的 TOML 配置文件字节数（1 MiB），防止恶意大文件消耗内存。
const MAX_CONFIG_FILE_BYTES: u64 = 1024 * 1024;

/// 命令行与环境变量参数定义（`clap`）。
#[derive(Clone, Debug, Parser)]
#[command(
    name = "dsh-pocket-relay",
    version,
    about = "DSH Pocket Relay：自托管中继与地址发现服务"
)]
pub struct CliArgs {
    /// 可选 TOML 配置文件路径。
    #[arg(long, env = "DSH_POCKET_RELAY_CONFIG")]
    pub config: Option<PathBuf>,

    /// HTTP JSON API 监听地址（默认 0.0.0.0:21116）。
    #[arg(long, env = "DSH_POCKET_RELAY_BIND")]
    pub bind: Option<SocketAddr>,

    /// 执行一次本地 `/api/v1/health` 健康探针后退出（仅命令行标志，用于容器 HEALTHCHECK）。
    #[arg(long, default_value_t = false)]
    pub healthcheck: bool,

    /// 数据目录路径，存放 QAD 证书与私钥元数据（默认 ./data）。
    #[arg(long, env = "DSH_POCKET_RELAY_DATA_DIR")]
    pub data_dir: Option<PathBuf>,

    /// 内置 Iroh Relay 监听地址（默认 0.0.0.0:3340）。
    #[arg(long, env = "DSH_POCKET_RELAY_RELAY_BIND")]
    pub relay_bind: Option<SocketAddr>,

    /// 对外通告的中继地址（如 https://relay.example.com）；未填时按内置中继地址自动推导。
    #[arg(long, env = "DSH_POCKET_RELAY_PUBLIC_RELAY_URL")]
    pub public_relay_url: Option<String>,

    /// 对外通告的 STUN 主机名或 IP；未填时回退为中继 URL 主机名。
    #[arg(long, env = "DSH_POCKET_RELAY_PUBLIC_STUN_HOST")]
    pub public_stun_host: Option<String>,

    /// 对外通告的 STUN 端口列表（`主端口,备用端口`）；未填时回退为实际监听端口。
    #[arg(
        long,
        env = "DSH_POCKET_RELAY_PUBLIC_STUN_PORTS",
        value_delimiter = ','
    )]
    pub public_stun_ports: Vec<u16>,

    /// 对外通告的 QAD 主机名或 IP；未填时回退为中继 URL 主机名。
    #[arg(long, env = "DSH_POCKET_RELAY_PUBLIC_RELAY_QUIC_HOST")]
    pub public_relay_quic_host: Option<String>,

    /// 对外通告的 QAD UDP 端口；未填时回退为实际监听端口。
    #[arg(long, env = "DSH_POCKET_RELAY_PUBLIC_RELAY_QUIC_PORT")]
    pub public_relay_quic_port: Option<u16>,

    /// 额外的外部 STUN 发现站点（格式 `id=host:port1,port2`，可重复或分号分隔）。
    #[arg(
        long = "extra-stun-site",
        env = "DSH_POCKET_RELAY_EXTRA_STUN_SITES",
        value_delimiter = ';',
        value_name = "ID=HOST:PORT1,PORT2"
    )]
    pub extra_stun_sites: Vec<String>,

    /// 禁用内置 Iroh Relay（仅使用外部独立中继并通过 `--public-relay-url` 通告）。
    #[arg(
        long,
        env = "DSH_POCKET_RELAY_DISABLE_EMBEDDED_RELAY",
        default_value_t = false
    )]
    pub disable_embedded_relay: bool,

    /// 内置 Iroh Relay QUIC 地址发现（QAD）UDP 监听地址（默认 0.0.0.0:7842）。
    #[arg(long, env = "DSH_POCKET_RELAY_RELAY_QUIC_BIND")]
    pub relay_quic_bind: Option<SocketAddr>,

    /// STUN 主 UDP 地址，端口 0 由系统分配。
    #[arg(long, env = "DSH_POCKET_RELAY_STUN_BIND")]
    pub stun_bind: Option<SocketAddr>,

    /// STUN 备用 UDP 地址，用于比较同一客户端的两次映射。
    #[arg(long, env = "DSH_POCKET_RELAY_STUN_ALT_BIND")]
    pub stun_alt_bind: Option<SocketAddr>,

    /// 关闭两个 STUN 监听端口。
    #[arg(long, env = "DSH_POCKET_RELAY_DISABLE_EMBEDDED_STUN", num_args = 0..=1, default_missing_value = "true", require_equals = true)]
    pub disable_embedded_stun: Option<bool>,

    /// 禁用内置 Iroh Relay 的 QUIC/UDP 地址发现（QAD）服务。
    #[arg(
        long,
        env = "DSH_POCKET_RELAY_DISABLE_RELAY_QUIC",
        default_value_t = false
    )]
    pub disable_relay_quic: bool,

    /// 自定义 QUIC QAD 服务使用的 TLS 证书链 PEM 路径（须与 `--relay-tls-key` 成对配置）。
    #[arg(long, env = "DSH_POCKET_RELAY_RELAY_TLS_CERT")]
    pub relay_tls_cert: Option<PathBuf>,

    /// 自定义 QUIC QAD 服务使用的 TLS 私钥 PEM 路径（须与 `--relay-tls-cert` 成对配置）。
    #[arg(long, env = "DSH_POCKET_RELAY_RELAY_TLS_KEY")]
    pub relay_tls_key: Option<PathBuf>,

    /// 可信反向代理 IP 或 CIDR 列表（可重复传参或逗号分隔），仅命中时信任 `X-Forwarded-For` / `X-Real-IP`。
    #[arg(
        long = "trusted-proxy",
        env = "DSH_POCKET_RELAY_TRUSTED_PROXIES",
        value_delimiter = ','
    )]
    pub trusted_proxies: Vec<IpCidr>,
}

/// 额外外部 STUN 发现站点的显式配置，供双公网 IP 等多出口部署通告观测点。
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StunSiteConfig {
    pub id: String,
    pub host: String,
    pub ports: [u16; 2],
    #[serde(default)]
    pub supports_rfc5780: bool,
}

/// 实例遥测开关，默认关闭；关闭时不生成实例 ID，也不发起任何上报请求。
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AnalyticsMode {
    #[default]
    Off,
    On,
}

impl FromStr for AnalyticsMode {
    type Err = ServerError;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        match raw.trim() {
            "off" => Ok(Self::Off),
            "on" => Ok(Self::On),
            other => Err(ServerError::Config(format!(
                "analytics 只接受 `off` 或 `on`：`{other}`"
            ))),
        }
    }
}

/// Bearer 令牌包装；`Debug` 只输出占位符，避免整段配置被格式化时泄露凭据。
#[derive(Clone, Eq, PartialEq)]
pub struct AnalyticsToken(String);

impl AnalyticsToken {
    /// 包装已校验非空的令牌原文。
    pub fn new(token: impl Into<String>) -> Self {
        Self(token.into())
    }

    /// 返回令牌原文，仅供构造 `Authorization: Bearer` 请求头。
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for AnalyticsToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("AnalyticsToken(<redacted>)")
    }
}

/// 经合并与校验后的实例遥测配置。
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnalyticsConfig {
    pub mode: AnalyticsMode,
    pub endpoint: String,
    pub token: Option<AnalyticsToken>,
    pub interval_secs: u64,
    pub image_tag: String,
}

impl Default for AnalyticsConfig {
    fn default() -> Self {
        Self {
            mode: AnalyticsMode::Off,
            endpoint: DEFAULT_ANALYTICS_ENDPOINT.to_owned(),
            token: None,
            interval_secs: DEFAULT_ANALYTICS_INTERVAL_SECS,
            image_tag: String::new(),
        }
    }
}

impl AnalyticsConfig {
    /// 校验遥测配置：间隔始终不得低于下限；仅开启时校验上报地址的协议与主机名。
    pub fn validate(&self) -> Result<(), ServerError> {
        if self.interval_secs < MIN_ANALYTICS_INTERVAL_SECS {
            return Err(ServerError::Config(format!(
                "analytics_interval_secs 不能小于 {MIN_ANALYTICS_INTERVAL_SECS} 秒：{}",
                self.interval_secs
            )));
        }
        if self.mode == AnalyticsMode::On {
            validate_analytics_endpoint(&self.endpoint)?;
        }
        Ok(())
    }
}

/// 遥测相关的原始环境变量值；单独抽出以便按 `DSH_POCKET_RELAY_*` 名称解析与测试优先级。
#[derive(Clone, Debug, Default, Eq, PartialEq)]
struct AnalyticsEnv {
    mode: Option<String>,
    endpoint: Option<String>,
    token: Option<String>,
    interval_secs: Option<String>,
    image_tag: Option<String>,
}

impl AnalyticsEnv {
    /// 读取进程环境变量。
    fn from_env() -> Self {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// 按固定变量名查找原始值，查找函数可替换以便在测试中隔离进程环境。
    fn from_lookup(mut lookup: impl FnMut(&str) -> Option<String>) -> Self {
        Self {
            mode: lookup("DSH_POCKET_RELAY_ANALYTICS"),
            endpoint: lookup("DSH_POCKET_RELAY_ANALYTICS_ENDPOINT"),
            token: lookup("DSH_POCKET_RELAY_ANALYTICS_TOKEN"),
            interval_secs: lookup("DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS"),
            image_tag: lookup("DSH_POCKET_RELAY_IMAGE_TAG"),
        }
    }
}

/// 可选 TOML 配置文件结构，全部字段均为可选以便按需覆盖。
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileConfig {
    pub stun_bind: Option<SocketAddr>,
    pub stun_alt_bind: Option<SocketAddr>,
    pub disable_embedded_stun: Option<bool>,
    pub bind: Option<SocketAddr>,
    pub data_dir: Option<PathBuf>,
    pub relay_bind: Option<SocketAddr>,
    pub public_relay_url: Option<String>,
    pub public_stun_host: Option<String>,
    pub public_stun_ports: Option<Vec<u16>>,
    pub public_relay_quic_host: Option<String>,
    pub public_relay_quic_port: Option<u16>,
    pub extra_stun_sites: Option<Vec<StunSiteConfig>>,
    pub disable_embedded_relay: Option<bool>,
    pub relay_quic_bind: Option<SocketAddr>,
    pub disable_relay_quic: Option<bool>,
    pub relay_tls_cert: Option<PathBuf>,
    pub relay_tls_key: Option<PathBuf>,
    pub trusted_proxies: Option<Vec<IpCidr>>,
    pub analytics: Option<AnalyticsMode>,
    pub analytics_endpoint: Option<String>,
    pub analytics_token: Option<String>,
    pub analytics_interval_secs: Option<u64>,
    pub image_tag: Option<String>,
}

/// 经合并与校验后的最终服务端不可变运行配置。
#[derive(Clone, Debug)]
pub struct ServerConfig {
    pub stun_bind: SocketAddr,
    pub stun_alt_bind: SocketAddr,
    pub disable_embedded_stun: bool,
    pub bind: SocketAddr,
    pub data_dir: PathBuf,
    pub relay_bind: SocketAddr,
    pub public_relay_url: Option<String>,
    pub public_stun_host: Option<String>,
    pub public_stun_ports: Option<[u16; 2]>,
    pub public_relay_quic_host: Option<String>,
    pub public_relay_quic_port: Option<u16>,
    pub extra_stun_sites: Vec<StunSiteConfig>,
    pub disable_embedded_relay: bool,
    pub relay_quic_bind: SocketAddr,
    pub disable_relay_quic: bool,
    pub relay_tls_cert: Option<PathBuf>,
    pub relay_tls_key: Option<PathBuf>,
    pub trusted_proxies: Vec<IpCidr>,
    pub analytics: AnalyticsConfig,
}

impl Default for ServerConfig {
    /// 默认开启内置发现服务，使客户端可从健康接口取得可用端口。
    fn default() -> Self {
        Self {
            bind: SocketAddr::from(([0, 0, 0, 0], 21116)),
            data_dir: PathBuf::from(DEFAULT_DATA_DIR),
            relay_bind: SocketAddr::from(([0, 0, 0, 0], 3340)),
            stun_bind: SocketAddr::from(([0, 0, 0, 0], 3478)),
            stun_alt_bind: SocketAddr::from(([0, 0, 0, 0], 3479)),
            disable_embedded_stun: false,
            public_relay_url: None,
            public_stun_host: None,
            public_stun_ports: None,
            public_relay_quic_host: None,
            public_relay_quic_port: None,
            extra_stun_sites: Vec::new(),
            disable_embedded_relay: false,
            relay_quic_bind: SocketAddr::from(([0, 0, 0, 0], DEFAULT_RELAY_QUIC_PORT)),
            disable_relay_quic: false,
            relay_tls_cert: None,
            relay_tls_key: None,
            trusted_proxies: Vec::new(),
            analytics: AnalyticsConfig::default(),
        }
    }
}

impl ServerConfig {
    /// 合并 CLI、环境变量和 TOML 后统一校验，使跨来源配置遵循同一组约束。
    pub fn from_cli(cli: CliArgs) -> Result<Self, ServerError> {
        let file_cfg = match cli.config {
            Some(ref path) => load_file_config(path)?,
            None => FileConfig::default(),
        };
        let analytics = resolve_analytics(&file_cfg, &AnalyticsEnv::from_env())?;

        let defaults = Self::default();
        let bind = cli.bind.or(file_cfg.bind).unwrap_or(defaults.bind);
        let data_dir = cli
            .data_dir
            .or(file_cfg.data_dir)
            .unwrap_or(defaults.data_dir);
        let relay_bind = cli
            .relay_bind
            .or(file_cfg.relay_bind)
            .unwrap_or(defaults.relay_bind);
        let public_relay_url = cli
            .public_relay_url
            .or(file_cfg.public_relay_url)
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .map(|value| validate_relay_url_str(&value))
            .transpose()?;
        let public_stun_host = normalize_optional_host(
            cli.public_stun_host.or(file_cfg.public_stun_host),
            "public_stun_host",
        )?;
        let public_stun_ports = normalize_optional_stun_ports(
            if !cli.public_stun_ports.is_empty() {
                Some(cli.public_stun_ports)
            } else {
                file_cfg.public_stun_ports
            },
            "public_stun_ports",
        )?;
        let public_relay_quic_host = normalize_optional_host(
            cli.public_relay_quic_host
                .or(file_cfg.public_relay_quic_host),
            "public_relay_quic_host",
        )?;
        let public_relay_quic_port = cli
            .public_relay_quic_port
            .or(file_cfg.public_relay_quic_port);
        let extra_stun_sites = if !cli.extra_stun_sites.is_empty() {
            cli.extra_stun_sites
                .iter()
                .map(|spec| parse_extra_stun_site(spec))
                .collect::<Result<Vec<_>, _>>()?
        } else {
            file_cfg
                .extra_stun_sites
                .unwrap_or_default()
                .into_iter()
                .map(normalize_stun_site_config)
                .collect::<Result<Vec<_>, _>>()?
        };
        let disable_embedded_relay =
            cli.disable_embedded_relay || file_cfg.disable_embedded_relay.unwrap_or(false);
        let relay_quic_bind = cli
            .relay_quic_bind
            .or(file_cfg.relay_quic_bind)
            .unwrap_or(defaults.relay_quic_bind);
        let disable_relay_quic =
            cli.disable_relay_quic || file_cfg.disable_relay_quic.unwrap_or(false);
        let relay_tls_cert = cli.relay_tls_cert.or(file_cfg.relay_tls_cert);
        let relay_tls_key = cli.relay_tls_key.or(file_cfg.relay_tls_key);
        let trusted_proxies = if !cli.trusted_proxies.is_empty() {
            cli.trusted_proxies
        } else {
            file_cfg.trusted_proxies.unwrap_or_default()
        };

        let config = Self {
            stun_bind: cli
                .stun_bind
                .or(file_cfg.stun_bind)
                .unwrap_or(defaults.stun_bind),
            stun_alt_bind: cli
                .stun_alt_bind
                .or(file_cfg.stun_alt_bind)
                .unwrap_or(defaults.stun_alt_bind),
            disable_embedded_stun: cli
                .disable_embedded_stun
                .or(file_cfg.disable_embedded_stun)
                .unwrap_or(false),
            bind,
            data_dir,
            relay_bind,
            public_relay_url,
            public_stun_host,
            public_stun_ports,
            public_relay_quic_host,
            public_relay_quic_port,
            extra_stun_sites,
            disable_embedded_relay,
            relay_quic_bind,
            disable_relay_quic,
            relay_tls_cert,
            relay_tls_key,
            trusted_proxies,
            analytics,
        };
        config.validate()?;
        Ok(config)
    }

    /// 提前拒绝互斥配置，保留双端口 0 供系统分别分配空闲端口。
    pub fn validate(&self) -> Result<(), ServerError> {
        // 内置 STUN 已与内置中继解耦，只要未显式禁用 STUN 就必须在启动前确认双端口绑定
        // 仍能被 `nat_discovery` 的单个主机条目通告。
        if !self.disable_embedded_stun {
            validate_stun_bind_pair(self.stun_bind, self.stun_alt_bind)?;
        }
        if let Some(raw_url) = &self.public_relay_url {
            validate_relay_url_str(raw_url)?;
        }
        if let Some(host) = &self.public_stun_host {
            normalize_advertised_host(host, "public_stun_host")?;
        }
        if let Some(ports) = &self.public_stun_ports {
            validate_stun_ports(*ports, "public_stun_ports")?;
        }
        if let Some(host) = &self.public_relay_quic_host {
            normalize_advertised_host(host, "public_relay_quic_host")?;
        }
        if self.public_relay_quic_port == Some(0) {
            return Err(ServerError::Config(
                "public_relay_quic_port 不能为 0".to_owned(),
            ));
        }
        let mut extra_ids = HashSet::new();
        for site in &self.extra_stun_sites {
            let id = validate_stun_site_id(&site.id)?;
            if id == "embedded" {
                return Err(ServerError::Config(
                    "extra_stun_sites 的 id 不能占用保留值 `embedded`".to_owned(),
                ));
            }
            if !extra_ids.insert(id.to_owned()) {
                return Err(ServerError::Config(format!(
                    "extra_stun_sites 存在重复 id `{id}`"
                )));
            }
            normalize_advertised_host(&site.host, "extra_stun_sites.host")?;
            validate_stun_ports(site.ports, "extra_stun_sites.ports")?;
        }
        if self.relay_tls_cert.is_some() != self.relay_tls_key.is_some() {
            return Err(ServerError::Config(
                "自定义 Relay TLS 证书与私钥（--relay-tls-cert / --relay-tls-key）必须成对配置或同时省略"
                    .to_owned(),
            ));
        }
        self.analytics.validate()?;
        Ok(())
    }
}

/// 规范化可选的外部通告主机名：忽略空白/空串，其余按主机名规则校验并去除 IPv6 方括号。
fn normalize_optional_host(
    raw: Option<String>,
    field: &'static str,
) -> Result<Option<String>, ServerError> {
    let Some(trimmed) = raw
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
    else {
        return Ok(None);
    };
    normalize_advertised_host(&trimmed, field).map(Some)
}

/// 校验对外通告主机名/裸 IP 值，返回可直接写入 JSON 发现响应的裸主机串。
///
/// 端口一律由独立字段承载，因此这里同时拒绝 `host:port`、未指定地址（`0.0.0.0` / `::`）
/// 与非法方括号；裸 IPv6 仍按 `IpAddr` 解析通过，避免把 `2001:db8::1` 误判为端口。
fn normalize_advertised_host(raw: &str, field: &'static str) -> Result<String, ServerError> {
    let trimmed = raw.trim();
    let bracketed = trimmed.len() >= 2 && trimmed.starts_with('[') && trimmed.ends_with(']');
    let host = if bracketed {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };
    if host.is_empty()
        || host.len() > 255
        || host.bytes().any(|b| {
            b.is_ascii_whitespace()
                || b.is_ascii_control()
                || matches!(b, b'/' | b'\\' | b'?' | b'#' | b'@' | b',')
        })
    {
        return Err(ServerError::Config(format!(
            "{field} 不是合法的对外通告主机名或 IP：`{raw}`"
        )));
    }
    // 先按 IP 解析：通配地址对外不可达，且 IPv4 映射写法需要归一化为客户端可直连的裸地址。
    if let Ok(ip) = host.parse::<IpAddr>() {
        let canonical = ip.to_canonical();
        if canonical.is_unspecified() {
            return Err(ServerError::Config(format!(
                "{field} 不能使用未指定地址（0.0.0.0 或 ::）：`{raw}`"
            )));
        }
        return Ok(canonical.to_string());
    }
    if host.contains(':') {
        return Err(ServerError::Config(format!(
            "{field} 不能包含端口或非法 IPv6 地址，端口请使用独立配置项：`{raw}`"
        )));
    }
    if bracketed {
        return Err(ServerError::Config(format!(
            "{field} 的方括号只用于 IPv6 字面量：`{raw}`"
        )));
    }
    Ok(host.to_owned())
}

/// 校验内置 STUN 双监听地址能否由同一个对外主机同时提供。
///
/// `nat_discovery` 的内置站点只有一个 `host` 与两个 `ports`，客户端会在同一主机上比较两次映射；
/// 两个不同的具体绑定 IP 或相同的固定端口都无法用该条目表达，必须在打开套接字前拒绝，
/// 否则运行期只能静默丢弃 STUN，健康检查却仍可能给出不可用发现信息。
pub fn validate_stun_bind_pair(bind: SocketAddr, alt: SocketAddr) -> Result<(), ServerError> {
    if bind.port() != 0 && bind.port() == alt.port() {
        return Err(ServerError::Config(format!(
            "--stun-bind 与 --stun-alt-bind 不能使用相同的固定端口 `{}`，双端口观测需要两个不同端口",
            bind.port()
        )));
    }
    let (primary, secondary) = (bind.ip().to_canonical(), alt.ip().to_canonical());
    if !primary.is_unspecified() && !secondary.is_unspecified() && primary != secondary {
        return Err(ServerError::Config(format!(
            "--stun-bind（{primary}）与 --stun-alt-bind（{secondary}）不能绑定不同的具体 IP，\
             单个 STUN 站点只能由一个对外主机通告两个端口；请改为通配地址或同一 IP"
        )));
    }
    Ok(())
}

/// 校验显式通告的 STUN 双端口：两个端口都必须非零且互不相同，保持双观测点语义。
fn validate_stun_ports(ports: [u16; 2], field: &'static str) -> Result<(), ServerError> {
    if ports[0] == 0 || ports[1] == 0 || ports[0] == ports[1] {
        return Err(ServerError::Config(format!(
            "{field} 必须为两个非零且互不相同的 UDP 端口"
        )));
    }
    Ok(())
}

/// 将来自 CLI/TOML 的可选端口列表规范化为固定双端口，并区分未配置与错误长度。
fn normalize_optional_stun_ports(
    raw: Option<Vec<u16>>,
    field: &'static str,
) -> Result<Option<[u16; 2]>, ServerError> {
    let Some(values) = raw else {
        return Ok(None);
    };
    let ports: [u16; 2] = values
        .as_slice()
        .try_into()
        .map_err(|_| ServerError::Config(format!("{field} 必须恰好包含两个 UDP 端口")))?;
    validate_stun_ports(ports, field)?;
    Ok(Some(ports))
}

/// 校验额外 STUN 站点标识，限制长度并拒绝空白/控制字符，防止发现契约出现不可匹配 id。
fn validate_stun_site_id(raw: &str) -> Result<&str, ServerError> {
    let id = raw.trim();
    if id.is_empty()
        || id.len() > 64
        || id
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        return Err(ServerError::Config(format!(
            "extra_stun_sites.id 非法：`{raw}`"
        )));
    }
    Ok(id)
}

/// 规范化 TOML 中声明的额外 STUN 站点字段，保证后续运行期直接复用已验证字符串。
fn normalize_stun_site_config(mut site: StunSiteConfig) -> Result<StunSiteConfig, ServerError> {
    site.id = validate_stun_site_id(&site.id)?.to_owned();
    validate_stun_ports(site.ports, "extra_stun_sites.ports")?;
    site.host = normalize_advertised_host(&site.host, "extra_stun_sites.host")?;
    Ok(site)
}

/// 解析单条 CLI/环境变量站点规格 `id=host:port1,port2`，仅提供基础能力声明（默认不支持 RFC 5780）。
fn parse_extra_stun_site(spec: &str) -> Result<StunSiteConfig, ServerError> {
    let (raw_id, rest) = spec.split_once('=').ok_or_else(|| {
        ServerError::Config(format!(
            "extra_stun_site 规格必须为 `id=host:port1,port2`：`{spec}`"
        ))
    })?;
    let id = validate_stun_site_id(raw_id)?.to_owned();
    let (raw_host, raw_ports) = rest.trim().rsplit_once(':').ok_or_else(|| {
        ServerError::Config(format!("extra_stun_site 规格缺少端口列表：`{spec}`"))
    })?;
    let host = normalize_advertised_host(raw_host, "extra_stun_sites.host")?;
    let ports = raw_ports
        .split(',')
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(|token| {
            token
                .parse::<u16>()
                .map_err(|_| ServerError::Config(format!("extra_stun_site 端口非法：`{token}`")))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let ports = normalize_optional_stun_ports(Some(ports), "extra_stun_sites.ports")?
        .ok_or_else(|| ServerError::Config("extra_stun_sites.ports 不能为空".to_owned()))?;
    Ok(StunSiteConfig {
        id,
        host,
        ports,
        supports_rfc5780: false,
    })
}

/// 读取并解析 TOML 配置文件，限制最大字节数防止异常大文件撑爆内存。
fn load_file_config(path: &PathBuf) -> Result<FileConfig, ServerError> {
    let metadata = fs::metadata(path).map_err(|err| {
        ServerError::Config(format!("无法读取配置文件 `{}`：{err}", path.display()))
    })?;
    if metadata.len() > MAX_CONFIG_FILE_BYTES {
        return Err(ServerError::Config(format!(
            "配置文件 `{}` 超过 1 MiB 大小上限",
            path.display()
        )));
    }
    let content = fs::read_to_string(path).map_err(|err| {
        ServerError::Config(format!("无法读取配置文件 `{}`：{err}", path.display()))
    })?;
    toml::from_str(&content).map_err(|err| {
        ServerError::Config(format!("解析配置文件 `{}` 失败：{err}", path.display()))
    })
}

/// 校验中继 URL 必须为合法的 `http://` 或 `https://` 地址且包含有效主机名。
pub fn validate_relay_url_str(raw: &str) -> Result<String, ServerError> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed)
        .map_err(|err| ServerError::Config(format!("非法中继地址 `{trimmed}`：{err}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ServerError::Config(format!(
            "中继地址必须使用 http:// 或 https:// 协议：`{trimmed}`"
        )));
    }
    if parsed.host_str().is_none() {
        return Err(ServerError::Config(format!(
            "中继地址缺少主机名：`{trimmed}`"
        )));
    }
    Ok(trimmed.trim_end_matches('/').to_owned())
}

/// 合并环境变量与 TOML 的遥测配置并校验；环境变量非空时优先于 TOML，空值视为未设置。
fn resolve_analytics(
    file: &FileConfig,
    env: &AnalyticsEnv,
) -> Result<AnalyticsConfig, ServerError> {
    let mode = match non_empty_value(env.mode.as_deref()) {
        Some(raw) => raw.parse::<AnalyticsMode>()?,
        None => file.analytics.unwrap_or_default(),
    };
    let endpoint = non_empty_value(env.endpoint.as_deref())
        .or_else(|| non_empty_value(file.analytics_endpoint.as_deref()))
        .unwrap_or_else(|| DEFAULT_ANALYTICS_ENDPOINT.to_owned());
    let interval_secs = match non_empty_value(env.interval_secs.as_deref()) {
        Some(raw) => raw.parse::<u64>().map_err(|_| {
            ServerError::Config(format!(
                "DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS 必须为整数秒：`{raw}`"
            ))
        })?,
        None => file
            .analytics_interval_secs
            .unwrap_or(DEFAULT_ANALYTICS_INTERVAL_SECS),
    };
    let token = non_empty_value(env.token.as_deref())
        .or_else(|| non_empty_value(file.analytics_token.as_deref()))
        .map(AnalyticsToken::new);
    let image_tag = non_empty_value(env.image_tag.as_deref())
        .or_else(|| non_empty_value(file.image_tag.as_deref()))
        .unwrap_or_default();

    let config = AnalyticsConfig {
        mode,
        endpoint,
        token,
        interval_secs,
        image_tag,
    };
    config.validate()?;
    Ok(config)
}

/// 去除首尾空白，空串视为未配置。
fn non_empty_value(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// 校验遥测上报地址：必须是带主机名的 `http://` 或 `https://` URL。
pub fn validate_analytics_endpoint(raw: &str) -> Result<(), ServerError> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed)
        .map_err(|err| ServerError::Config(format!("非法遥测上报地址 `{trimmed}`：{err}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ServerError::Config(format!(
            "遥测上报地址必须使用 http:// 或 https:// 协议：`{trimmed}`"
        )));
    }
    if parsed.host_str().is_none() {
        return Err(ServerError::Config(format!(
            "遥测上报地址缺少主机名：`{trimmed}`"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod analytics_config_tests {
    use super::*;

    fn env_from(entries: &[(&str, &str)]) -> AnalyticsEnv {
        AnalyticsEnv::from_lookup(|name| {
            entries
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
    }

    #[test]
    fn analytics_defaults_to_off_with_production_endpoint() {
        let cfg = resolve_analytics(&FileConfig::default(), &AnalyticsEnv::default()).unwrap();
        assert_eq!(cfg.mode, AnalyticsMode::Off);
        assert_eq!(
            cfg.endpoint,
            "https://dshrelay.hakeno.xyz/api/v1/ingest/instances"
        );
        assert_eq!(cfg.interval_secs, 900);
        assert!(cfg.token.is_none());
        assert_eq!(cfg.image_tag, "");
    }

    #[test]
    fn analytics_env_overrides_toml_values() {
        let file: FileConfig = toml::from_str(
            r#"
analytics = "off"
analytics_endpoint = "https://toml.example.com/ingest"
analytics_token = "toml-token"
analytics_interval_secs = 120
image_tag = "toml:tag"
"#,
        )
        .unwrap();
        let cfg = resolve_analytics(
            &file,
            &env_from(&[
                ("DSH_POCKET_RELAY_ANALYTICS", "on"),
                (
                    "DSH_POCKET_RELAY_ANALYTICS_ENDPOINT",
                    "https://env.example.com/ingest",
                ),
                ("DSH_POCKET_RELAY_ANALYTICS_TOKEN", "env-token"),
                ("DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS", "60"),
                ("DSH_POCKET_RELAY_IMAGE_TAG", "ghcr.io/example/relay:0.2.0"),
            ]),
        )
        .unwrap();
        assert_eq!(cfg.mode, AnalyticsMode::On);
        assert_eq!(cfg.endpoint, "https://env.example.com/ingest");
        assert_eq!(
            cfg.token.as_ref().map(AnalyticsToken::as_str),
            Some("env-token")
        );
        assert_eq!(cfg.interval_secs, 60);
        assert_eq!(cfg.image_tag, "ghcr.io/example/relay:0.2.0");
    }

    #[test]
    fn analytics_toml_values_apply_when_env_is_absent() {
        let file: FileConfig = toml::from_str(
            r#"
analytics = "on"
analytics_endpoint = "http://127.0.0.1:8080/api/v1/ingest/instances"
analytics_token = "  toml-token  "
analytics_interval_secs = 45
image_tag = "ghcr.io/example/relay:0.2.0"
"#,
        )
        .unwrap();
        let cfg = resolve_analytics(&file, &AnalyticsEnv::default()).unwrap();
        assert_eq!(cfg.mode, AnalyticsMode::On);
        assert_eq!(
            cfg.endpoint,
            "http://127.0.0.1:8080/api/v1/ingest/instances"
        );
        assert_eq!(
            cfg.token.as_ref().map(AnalyticsToken::as_str),
            Some("toml-token")
        );
        assert_eq!(cfg.interval_secs, 45);
        assert_eq!(cfg.image_tag, "ghcr.io/example/relay:0.2.0");
    }

    #[test]
    fn analytics_empty_env_values_fall_back_to_toml_defaults() {
        let file: FileConfig = toml::from_str("analytics = \"on\"\n").unwrap();
        let cfg = resolve_analytics(
            &file,
            &env_from(&[
                ("DSH_POCKET_RELAY_ANALYTICS", "   "),
                ("DSH_POCKET_RELAY_ANALYTICS_ENDPOINT", ""),
                ("DSH_POCKET_RELAY_ANALYTICS_TOKEN", ""),
                ("DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS", ""),
                ("DSH_POCKET_RELAY_IMAGE_TAG", ""),
            ]),
        )
        .unwrap();
        assert_eq!(cfg.mode, AnalyticsMode::On);
        assert_eq!(cfg.endpoint, DEFAULT_ANALYTICS_ENDPOINT);
        assert_eq!(cfg.interval_secs, DEFAULT_ANALYTICS_INTERVAL_SECS);
        assert!(cfg.token.is_none());
        assert_eq!(cfg.image_tag, "");
    }

    #[test]
    fn analytics_rejects_invalid_values() {
        let err = resolve_analytics(
            &FileConfig::default(),
            &env_from(&[("DSH_POCKET_RELAY_ANALYTICS", "yes")]),
        )
        .unwrap_err();
        assert!(err.to_string().contains("analytics"));

        assert!(toml::from_str::<FileConfig>("analytics = \"maybe\"").is_err());

        let err = resolve_analytics(
            &FileConfig::default(),
            &env_from(&[("DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS", "abc")]),
        )
        .unwrap_err();
        assert!(
            err.to_string()
                .contains("DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS")
        );

        let err = resolve_analytics(
            &FileConfig {
                analytics_interval_secs: Some(29),
                ..FileConfig::default()
            },
            &AnalyticsEnv::default(),
        )
        .unwrap_err();
        assert!(err.to_string().contains("30"));

        for endpoint in ["ftp://example.com/ingest", "not-a-url", "https://"] {
            let err = resolve_analytics(
                &FileConfig::default(),
                &env_from(&[
                    ("DSH_POCKET_RELAY_ANALYTICS", "on"),
                    ("DSH_POCKET_RELAY_ANALYTICS_ENDPOINT", endpoint),
                ]),
            )
            .unwrap_err();
            assert!(
                err.to_string().contains("遥测上报地址"),
                "{endpoint}: {err}"
            );
        }
    }

    #[test]
    fn analytics_endpoint_is_not_validated_while_disabled() {
        let file = FileConfig {
            analytics_endpoint: Some("not-a-url".to_owned()),
            ..FileConfig::default()
        };
        let cfg = resolve_analytics(&file, &AnalyticsEnv::default()).unwrap();
        assert_eq!(cfg.mode, AnalyticsMode::Off);
        assert_eq!(cfg.endpoint, "not-a-url");
    }

    #[test]
    fn analytics_toml_rejects_unknown_fields() {
        for raw in [
            "analytics_interval = 60",
            "analytic = \"on\"",
            "analytics_token_value = \"x\"",
        ] {
            let err = toml::from_str::<FileConfig>(raw).unwrap_err();
            assert!(err.to_string().contains("unknown field"), "{raw}: {err}");
        }
    }

    #[test]
    fn analytics_token_debug_is_redacted() {
        let token = AnalyticsToken::new("super-secret-token");
        let rendered = format!("{token:?}");
        assert!(!rendered.contains("super-secret-token"));
        assert!(rendered.contains("redacted"));
    }

    #[test]
    fn validate_rejects_short_interval_and_invalid_endpoint_when_enabled() {
        let short = AnalyticsConfig {
            interval_secs: 10,
            ..AnalyticsConfig::default()
        };
        assert!(short.validate().is_err());

        let bad_endpoint = AnalyticsConfig {
            mode: AnalyticsMode::On,
            endpoint: "ftp://example.com/ingest".to_owned(),
            ..AnalyticsConfig::default()
        };
        assert!(bad_endpoint.validate().is_err());

        let disabled_bad_endpoint = AnalyticsConfig {
            endpoint: "not-a-url".to_owned(),
            ..AnalyticsConfig::default()
        };
        assert!(disabled_bad_endpoint.validate().is_ok());
    }
}
