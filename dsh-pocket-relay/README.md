# DSH Pocket Relay

DSH Pocket Relay 是 DSH Pocket 的自托管中继与地址发现服务。它是一个 Rust 单二进制，内置 Iroh Relay 1.7、QUIC 地址发现（QAD）与双端口 STUN，并通过 `/api/v1/health` 向客户端通告 Relay、QAD、STUN 与 QAD 证书配置。

客户端只需要服务的 HTTP(S) 根地址。`GET /api/v1/health` 会返回当前可用的 `relay_url`、QAD 端口、STUN 端口与固定证书 PEM。

## 构建与运行

要求 Rust 1.98.1（由目录内 `rust-toolchain.toml` 固定）。

```bash
cargo build --release

./target/release/dsh-pocket-relay \
  --bind 127.0.0.1:21116 \
  --relay-bind 127.0.0.1:3340 \
  --relay-quic-bind 0.0.0.0:7842 \
  --public-relay-url https://relay.example.com \
  --data-dir ./data
```

Windows 上的产物名为 `target\release\dsh-pocket-relay.exe`。公开部署时通常让 HTTP 监听回环，由反向代理提供 HTTPS，而 UDP `7842`、`3478`、`3479` 直接到达主机。

## Docker Compose

复制 `.env.example` 为 `.env` 并按需设置。默认的 `compose.yaml` 会构建本地镜像，并且只在本机回环地址暴露 HTTP API：

```bash
docker compose up -d --build --wait
```

需要单域名自动 HTTPS 时，在 `.env` 中设置 `DSH_POCKET_RELAY_DOMAIN`，再启用 Caddy 覆盖文件：

```bash
docker compose -f compose.yaml -f compose.caddy.yaml up -d --build --wait
```

覆盖文件会收回 `21116/tcp` 和 `3340/tcp` 的宿主机端口，只留下 Caddy 的 TCP `80`/`443`，以及直通的 UDP `7842`、`3478`、`3479`。Caddy 的代理地址、子网与可信代理 CIDR 可分别用 `DSH_POCKET_RELAY_CADDY_IP`、`DSH_POCKET_RELAY_PROXY_SUBNET` 配置。

## 端口

| 端口 | 协议 | 用途 |
| --- | --- | --- |
| `21116` | TCP | HTTP API（`/api/v1/health`）、同源 `/relay`、`/ping`、`/generate_204`。 |
| `3340` | TCP | 独立的 Iroh Relay HTTP/WebSocket 入口。 |
| `7842` | UDP | Iroh QAD（QUIC 地址发现）。 |
| `3478`、`3479` | UDP | 双端口 STUN；用于比较同一客户端的映射。 |
| `80`、`443` | TCP | Caddy 自动 HTTPS；可选。 |
| `443` | UDP | Caddy HTTP/3；可选。 |

普通 HTTP CDN 或仅 TCP 的反向代理无法转发 UDP，QAD 与 STUN 端口必须经安全组和宿主防火墙直通。

## 配置

配置优先级为：命令行参数 > 环境变量 `DSH_POCKET_RELAY_*` > TOML（`--config`）> 默认值。`--help` 列出全部参数。实例遥测项只有环境变量与 TOML 两种来源（环境变量优先于 TOML，没有命令行参数）。

```toml
bind = "0.0.0.0:21116"
data_dir = "./data"
relay_bind = "0.0.0.0:3340"
relay_quic_bind = "0.0.0.0:7842"
public_relay_url = "https://relay.example.com"
trusted_proxies = ["127.0.0.1/32", "::1/128"]
```

常用环境变量：

- `DSH_POCKET_RELAY_CONFIG`、`DSH_POCKET_RELAY_BIND`、`DSH_POCKET_RELAY_DATA_DIR`
- `DSH_POCKET_RELAY_RELAY_BIND`、`DSH_POCKET_RELAY_RELAY_QUIC_BIND`、`DSH_POCKET_RELAY_PUBLIC_RELAY_URL`
- `DSH_POCKET_RELAY_STUN_BIND`、`DSH_POCKET_RELAY_STUN_ALT_BIND`
- `DSH_POCKET_RELAY_TRUSTED_PROXIES`
- `DSH_POCKET_RELAY_RELAY_TLS_CERT`、`DSH_POCKET_RELAY_RELAY_TLS_KEY`

`data_dir`（容器内为 `/data`）保存自动签发的 QAD 证书与私钥及其元数据。备份或恢复时请复制整个数据目录。服务不保存账号、设备目录或任何 DSH 登录令牌。

## 实例遥测（opt-in）

实例遥测默认关闭。未设置 `DSH_POCKET_RELAY_ANALYTICS=on` 时，relay 不生成实例 ID，也不向任何地址发起上报请求；上报地址仅在开启时校验格式，间隔下限始终校验。

显式开启后，relay 在服务就绪后立即上报一次，之后按间隔（默认 900 秒，最小 30 秒）向后台接收端发送 `POST` JSON：

```json
{
  "instance_id": "随机 UUID v4",
  "version": "0.2.0",
  "image_tag": "ghcr.io/example/relay:0.2.0",
  "public_url": "https://relay.example.com",
  "active_connections": 0,
  "bytes": 0
}
```

- `instance_id`：首次开启时随机生成的 UUID v4，保存在 `<data_dir>/analytics-instance-id`（Unix 下权限 `0600`，内容为一行 UUID 加换行）；文件内容非法时自动重新生成并覆盖。ID 为纯随机值，不包含任何用户、设备或连接标识。
- `version`：relay 构建版本（`CARGO_PKG_VERSION`）。
- `image_tag`：`DSH_POCKET_RELAY_IMAGE_TAG` / `image_tag`，未配置时为空串。
- `public_url`：`public_relay_url`（对外通告的中继地址），未配置时为空串。
- `active_connections`、`bytes`：当前活跃的 `/relay` WebSocket 隧道数与进程启动以来经隧道的累计字节数（内存原子计数，不落盘）。
- 未配置 token 时不带 `Authorization` 头；配置后发送 `Authorization: Bearer <token>`，token 不会写入日志。

数据只用于后台展示自建 relay 实例的版本分布、镜像 tag 与最后活跃时间（实例注册与心跳），不用于用户行为追踪，也不包含任何用户、设备、配对码、证书私钥或 DSH 登录令牌。上报返回非 2xx 或发生网络错误时只记录警告日志并等待下一轮，单次请求整体超时 15 秒，不影响 relay 服务本身。

| 环境变量 | TOML 键 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `DSH_POCKET_RELAY_ANALYTICS` | `analytics` | `off` | `off` 或 `on`；非法值启动报错。 |
| `DSH_POCKET_RELAY_ANALYTICS_ENDPOINT` | `analytics_endpoint` | `https://admin.hakeno.xyz/api/v1/ingest/instances` | 接收端地址；开启时必须是带主机名的 `http://` 或 `https://` URL。 |
| `DSH_POCKET_RELAY_ANALYTICS_TOKEN` | `analytics_token` | 空 | 可选 Bearer token。 |
| `DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS` | `analytics_interval_secs` | `900` | 上报间隔（秒），最小 `30`。 |
| `DSH_POCKET_RELAY_IMAGE_TAG` | `image_tag` | 空串 | 上报的容器镜像 tag。 |

TOML 示例：

```toml
analytics = "on"
analytics_endpoint = "https://admin.hakeno.xyz/api/v1/ingest/instances"
analytics_token = "..."
analytics_interval_secs = 900
image_tag = "ghcr.io/example/relay:0.2.0"
```

关闭方式：移除 `DSH_POCKET_RELAY_ANALYTICS=on` 或设为 `off` 后重启 relay。已生成的实例 ID 文件不会自动删除，可手动删除 `<data_dir>/analytics-instance-id`。Docker Compose 部署时需要在 compose 配置中把这些变量透传进容器（或在 `.env` 中设置并由 compose 的 `environment` 引用）。

## 自动更新（默认开启）

relay 启动后后台每 6 小时（首次立即）请求 admin 的 `manifest.json?channel=stable`：Ed25519 验签通过、
且 `version` 高于 `CARGO_PKG_VERSION` 时，挑选本机平台/架构的 `dsh-pocket-relay-*` 二进制，下载后按
manifest 的 `sha256` 复校验，写入 `<current_exe>.new` 并原子替换，随后 `exec` 新二进制重启。
验签失败、下载失败或没有新版本只记日志，不影响正在运行的服务。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_POCKET_RELAY_AUTO_UPDATE` | `on` | `off` / `false` / `0` / `no` 关闭，其它值按开启处理 |
| `DSH_POCKET_RELAY_AUTO_UPDATE_MANIFEST_URL` | `https://admin.hakeno.xyz/api/v1/manifest.json?channel=stable` | manifest 地址 |
| `DSH_POCKET_RELAY_AUTO_UPDATE_INTERVAL_SECS` | `21600` | 检查间隔（秒），最小 `60` |

## API 摘要

- `GET /api/v1/health`：服务状态、Relay/QAD/STUN 配置、固定证书与 NAT 发现信息。
- `/relay` 与 `/relay/*`：内置 Iroh Relay 的 HTTP/WebSocket 入口，可由主 HTTP 端口同源访问。
- `/ping`、`/generate_204`：同源转发到内置中继的探测入口。

请求、响应字段与错误码见 [API 文档](docs/api.md)。

## 安全边界

- Relay 只转发端到端加密的 QUIC 数据，不持有配对码，也不能解密 DSH Web 页面或文件。
- 配对码鉴权和 DSH 登录由 DSH Pocket 两端负责；Relay 的 `/relay` 入口本身不校验 DSH 用户。
- 公网部署请使用 HTTPS 反向代理，只信任实际代理地址的 `X-Forwarded-*`。

## 许可

本服务按 `GPL-3.0-or-later` 分发。第三方来源、固定提交与本项目修改见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。
