# DSH Pocket Relay 一键安装

在自有 Linux 服务器上用一条命令部署 DSH Pocket Relay（relay + Caddy 自动 HTTPS）。安装完成后，在 DSH Pocket 插件里填写中转地址并扫码配对即可。

```bash
sudo bash install.sh --domain relay.example.com
```

**默认是 native 模式**：直接用 systemd 运行 relay 二进制，由 Caddy 反向代理并自动申请 HTTPS，**不需要 Docker**。需要容器部署时再显式加 `--docker`（等价于 `--mode docker`）。

> **本脚本在你没有指定 `--docker` / `--mode docker` 时不会检查或安装 Docker。** 只有显式选择 Docker 模式且机器缺少 Docker 时，才会给出安装提示并在交互终端询问是否执行官方安装脚本。

## 两种模式怎么选

|  | native（默认） | Docker（`--docker` / `--mode docker`） |
| --- | --- | --- |
| relay 运行方式 | systemd 服务 `dsh-pocket-relay.service`，直接运行 `/var/lib/dsh-pocket-relay/bin/dsh-pocket-relay` | `docker compose` 服务 `dsh-pocket-relay` 容器 |
| HTTPS | 系统 Caddy 服务 + `/etc/caddy/Caddyfile` | `caddy:2-alpine` 容器 |
| 额外运行时 | 无 | Docker Engine / dockerd / containerd |
| 大致内存 | relay 约 5 MB + Caddy 数十 MB | 在 native 的 relay + Caddy 之外，还要常驻 dockerd/containerd 约 60–100 MB，并多一层容器开销 |
| 升级方式 | 下载并校验新二进制，替换后 `systemctl restart` | `docker compose pull` + `up -d` |
| 卸载保留 | relay 数据 `/var/lib/dsh-pocket-relay`、配置 `/etc/dsh-pocket-relay`、系统用户 | 命名卷、`.env`、安装目录中的编排与 Caddy 文件 |

两种模式对外提供的服务相同：`https://<域名>` 的 `/api/v1/health`、`/relay`、`/ping`、`/generate_204`，以及直通的 UDP 7842、3478、3479。一台主机建议只部署一套。

## 前置条件

1. **一台 Linux 服务器**，具备公网 IP，使用 `sudo` 运行脚本。
2. **域名解析**：为域名添加指向本机公网 IP 的 A 记录（有 IPv6 时再加 AAAA 记录），并等待生效。脚本会解析域名并与本机公网 IP 比对，不一致时给出警告并在收尾提示先修 DNS。
3. **云安全组 / 主机防火墙放行**：

   | 端口 | 协议 | 用途 | 是否必须 |
   | --- | --- | --- | --- |
   | 80 | TCP | Caddy 申请/续期证书（ACME HTTP-01）与跳转 HTTPS | 必须 |
   | 443 | TCP | HTTPS 与 `/relay`、`/api/v1/health` 等入口 | 必须 |
   | 7842 | UDP | QAD（QUIC 地址发现） | 必须 |
   | 3478 | UDP | STUN 主端口 | 必须 |
   | 3479 | UDP | STUN 备用端口 | 必须 |
   | 443 | UDP | Caddy HTTP/3（QUIC） | 可选 |
   | 21116 | TCP | relay HTTP API，只监听 `127.0.0.1` | 不需要对外开放 |
   | 3340 | TCP | relay 独立的 Iroh Relay 入口，只监听 `127.0.0.1` | 不需要对外开放 |

   UDP 端口必须由客户端直连宿主机，普通 HTTP 反向代理或 CDN 无法转发。云服务器即使系统防火墙已放行，也要在云厂商安全组中放行以上端口。

4. **native 模式**要求 Linux 以 systemd 作为 init（`/run/systemd/system` 存在）、CPU 为 `x86_64`/`amd64` 或 `aarch64`/`arm64`；需要 `curl` 或 `wget`（`--binary` 可跳过 relay 下载，但 Caddy 仍需复用已有、apt 安装或下载）、`sha256sum`（或 `shasum`）、`tar`。80/443 需要空闲（已有的 `caddy` 除外）；如果 nginx/apache 等已经占用了 80/443，脚本会在预检阶段报错退出，这种已有反向代理的场景不属于一键安装路径。
5. **Docker 模式**（仅在显式 `--docker` / `--mode docker` 时需要）要求 Docker Engine 与 Docker Compose v2（`docker compose version` 可用）。脚本在交互终端下可以代为执行 Docker 官方安装脚本 `get.docker.com`。

> 公开分发仓库为 `Haken-Zeppo/dsh-pocket-public`（私有源码仓库为 `Haken-Zeppo/dsh-pocket`）。如更换 fork，替换点集中在：`install.sh` 顶部的 `REPO_OWNER` 与 `REPO_NAME`（同时用于 release、API 与 compose 下载默认地址）、`relay.compose.yaml` 与 `install.sh` 内嵌副本中的 `ghcr.io/Haken-Zeppo/dsh-pocket-relay` 镜像地址，以及本 README 的示例 URL/命令。若拉取或下载失败并提示 404/仓库不存在，请确认目标仓库已存在且 Release 资产已发布。

## 快速开始

把 `install.sh` 下载到服务器后执行（也可以直接在仓库的 `dsh-pocket-relay/install/` 目录里运行）：

```bash
curl -fsSL https://raw.githubusercontent.com/Haken-Zeppo/dsh-pocket-public/main/dsh-pocket-relay/install/install.sh -o install.sh

# 默认 native：systemd + relay 二进制 + Caddy（不安装 Docker）
sudo bash install.sh --domain relay.example.com --email you@example.com

# 指定 relay 版本（缺省取 admin manifest 中的 relay 版本）
sudo bash install.sh --domain relay.example.com --version 0.2.0

# 离线安装：使用本地已有的 dsh-pocket-relay 二进制，跳过下载（与 --version 互斥）
sudo bash install.sh --domain relay.example.com --binary ./dsh-pocket-relay

# Docker 模式（需要 Docker 与 Compose v2）
sudo bash install.sh --docker --domain relay.example.com --image-tag 0.2.0
```

安装完成的收尾输出会给出中转地址 `https://<域名>`、健康检查地址、升级命令、卸载命令，以及「在 DSH Pocket 插件里填写中转地址并扫码配对」的下一步。如果 DNS 校验未通过，会明确提示**先修好 DNS**，因为 DNS 生效前 Caddy 无法签发 HTTPS 证书。

### 不知道用什么域名？

不带 `--domain` 在交互终端运行即可，脚本只会询问一次域名，并基于探测到的公网 IPv4 给出 `<公网IP>.sslip.io` 的临时建议：

```bash
sudo bash install.sh
```

使用 sslip.io 前请了解它的限制：

- 它是第三方公共 DNS 服务，会把域名里的 IP 解析到该地址，**服务可用性不受本项目控制**；
- 只适用于有公网 IPv4 的服务器，需要更换服务器时地址也会随之改变；
- 它共享同一个注册域名，可能受到 Let's Encrypt 证书签发频率限制：
  - 每个注册域名每 7 天最多签发 50 张证书；
  - 每组主机名每 7 天最多签发 5 张重复证书；
  - 每个主机名每小时最多 5 次验证失败。
- 正式使用建议换成自有域名并配置 A 记录。

## 参数表

```text
sudo bash install.sh --domain <域名> [选项]
sudo bash install.sh --docker --domain <域名> [选项]
sudo bash install.sh --mode <native|docker> --domain <域名> [选项]
sudo bash install.sh --upgrade [--mode <模式>] [--version X.Y.Z | --binary 路径]
sudo bash install.sh --uninstall [--mode <模式>] [--install-dir <目录>]
```

| 参数 | 适用模式 | 说明 |
| --- | --- | --- |
| `--domain <域名>` | 两种 | 中继域名，例如 `relay.example.com`；不含 `http://`、端口或路径。交互式安装未提供时会询问。安装以外的操作不接受此参数。 |
| `--email <邮箱>` | 两种 | 接收 Let's Encrypt 证书通知的邮箱，可选。native 写入受管 Caddyfile 的全局 `email`；Docker 写入 `.env` 并生成到 Caddyfile。 |
| `--mode <native\|docker>` | 两种 | 选择部署模式，默认 `native`。也可用环境变量 `DSH_POCKET_INSTALL_MODE` 覆盖默认值。 |
| `--docker` | 两种 | 等价于 `--mode docker`。与 `--mode native` 同时出现且冲突时直接报错。 |
| `--version <X.Y.Z>` | 仅 native | 指定 relay 版本（默认取 admin manifest 中当前架构的 relay 版本）；可带前导 `v`。仅用于安装/升级；与 `--binary` 互斥。 |
| `--binary <路径>` | 仅 native | 使用本地已有的 `dsh-pocket-relay` 二进制做离线安装或升级，跳过 release 下载与 SHA256SUMS。仅用于安装/升级；`--uninstall` 不接受。 |
| `--enable-analytics` | 两种 | 开启遥测上报，默认关闭。 |
| `--analytics-endpoint <URL>` | 两种 | 遥测上报地址，可选，默认空（留空时 relay 使用内置默认接收端）。 |
| `--analytics-token <令牌>` | 两种 | 遥测上报令牌，可选，默认空；只写入配置文件，不会打印到终端。 |
| `--analytics-interval-secs <秒>` | 两种 | 遥测上报间隔，不小于 30 的整数秒，可选，默认空（relay 默认 900 秒）。 |
| `--image-tag <tag>` | 仅 Docker | relay 镜像标签，默认 `latest`。仅用于 Docker 模式的安装。 |
| `--install-dir <目录>` | 仅 Docker | Compose 安装目录，默认 `/opt/dsh-pocket-relay`，必须是绝对路径。native 模式使用固定系统路径，不接受此参数。 |
| `--upgrade` | 两种 | 升级 relay；不修改 relay 配置、数据与 Caddy 配置。语义见下文。 |
| `--uninstall` | 两种 | 停止并移除 relay 服务/容器；不删除 relay 数据与配置。语义见下文。 |
| `-h`, `--help` | — | 显示帮助。 |

`--upgrade` 与 `--uninstall` 不接受 `--domain`、`--email`、遥测参数、`--image-tag`（仅 native 安装/升级可配合 `--version`、`--binary`）；需要修改这些配置时请重新运行正常的安装命令（不带 `--upgrade`）。模式默认值也可以被 `DSH_POCKET_INSTALL_MODE` 覆盖，脚本打印的升级/卸载命令会显式带上 `--mode`，避免环境变量变化后走错模式。

脚本读取的环境变量：

| 环境变量 | 说明 |
| --- | --- |
| `DSH_POCKET_INSTALL_MODE` | 默认部署模式：`native`（默认）或 `docker`。命令行 `--mode`/`--docker` 优先。 |
| `DSH_POCKET_INSTALL_MANIFEST_URL` | admin manifest 地址，默认 `https://admin.hakeno.xyz/api/v1/manifest.json?channel=stable`；native 模式下优先解析其中的 relay 版本、下载地址与 sha256。 |
| `DSH_POCKET_INSTALL_RELEASE_BASE` | native 的 release 下载基址，默认 `https://github.com/Haken-Zeppo/dsh-pocket-public/releases/download/v{version}`；支持 `{version}` 占位，不要带尾随斜杠。 |
| `DSH_POCKET_INSTALL_API_BASE` | manifest 不可用时的 GitHub releases/latest 查询地址，默认 `https://api.github.com/repos/Haken-Zeppo/dsh-pocket-public/releases/latest`，解析其中的 `tag_name`（`v2.3.4` → `2.3.4`）。 |
| `DSH_POCKET_INSTALL_RAW_BASE` | Docker 模式 `relay.compose.yaml` 的下载基址，默认 `https://raw.githubusercontent.com/Haken-Zeppo/dsh-pocket-public/main/dsh-pocket-relay/install`。 |
| `DSH_POCKET_RELAY_ANALYTICS_ENDPOINT` | 遥测上报地址（等同 `--analytics-endpoint`，命令行参数优先）。 |
| `DSH_POCKET_RELAY_ANALYTICS_TOKEN` | 遥测上报令牌（等同 `--analytics-token`，命令行参数优先）。 |
| `DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS` | 遥测上报间隔（等同 `--analytics-interval-secs`，命令行参数优先）。 |

## 发布产物契约（native 下载）

未指定 `--version` 与 `--binary` 时，native 模式先查询 admin manifest：按 `platform=linux`、当前 `arch` 与产物文件名选出对应的 relay 二进制，取 `artifact.version`（缺失时回退顶层 `version`）作为目标版本，按 `artifact.url`（缺失时回退 `fallbackUrl`）下载，并用 `artifact.sha256` 校验。manifest 不可用、无法解析或没有匹配产物时，警告并回退到 GitHub releases/latest 路径。

manifest 与 GitHub Release 路径都只接受裸二进制（无压缩包），资产命名规则：

- manifest 引用的 tag 为对应发布的 Release tag（全量 `v<version>`、单产物 `relay-v<version>`）；GitHub 回退路径取 `releases/latest` 的 `tag_name`；
- 资产名：`dsh-pocket-relay-linux-x86_64`、`dsh-pocket-relay-linux-aarch64`（已 strip 的裸二进制，无压缩包）；
- GitHub Release 路径的同一 Release 包含 `SHA256SUMS`，每行格式为 `<64位hex>  <资产文件名>`（也兼容校验和工具常见的 `*文件名` 写法）。

安装/升级时脚本会用 `sha256sum`（或 `shasum -a 256`）核对目标架构资产对应的哈希。manifest 路径直接核对其 `sha256`；GitHub 回退路径同时下载 `SHA256SUMS` 并核对对应条目。找不到校验值或哈希不匹配时，脚本会报错退出，**不会把未校验的二进制写入系统**，也不会继续创建用户与服务。

架构映射：`uname -m` 为 `x86_64`/`amd64` → `x86_64`（资产名后缀）；`aarch64`/`arm64` → `aarch64`；其他架构直接报错。native 模式仅支持 Linux 与 systemd；无 systemd 时明确报错并提示改用 `--docker`。注意：Docker 模式是否支持某种架构取决于镜像与 Docker 本身。

显式 `--version` 或 manifest 不可用时的 GitHub 回退路径使用 `https://github.com/Haken-Zeppo/dsh-pocket-public/releases/download/v<version>`，可用 `DSH_POCKET_INSTALL_RELEASE_BASE` 覆盖（支持 `{version}`）。回退路径通过 `DSH_POCKET_INSTALL_API_BASE`（默认 GitHub API `.../releases/latest`）取最新版本；API 请求失败或无法解析 `tag_name` 时会给出明确错误，并提示改用 `--version` 或 `--binary`。

## native 模式（默认）

安装流程：识别系统与架构 → 解析版本并下载/校验 relay 二进制（或使用 `--binary`）→ 探测公网 IP、检查端口与 DNS → 确定配置 → 创建系统用户与目录 → 复用或安装 Caddy → 写 `relay.toml`、systemd 单元、Caddyfile 与二进制 → 启动 relay 并轮询本机健康接口（最多约 60 秒）→ 启用/重载 Caddy → 配置已启用的防火墙 → 打印摘要。

### 文件落点

| 路径 | 说明 |
| --- | --- |
| `/var/lib/dsh-pocket-relay/bin/dsh-pocket-relay` | relay 二进制，`0755`，属主 `dsh-pocket-relay`；位于服务用户可写的 `StateDirectory` 内，通过临时文件替换，脚本升级与 relay 内置自动更新都能原地替换。 |
| `/etc/dsh-pocket-relay/relay.toml` | relay 配置，`0640`，`root:dsh-pocket-relay`。 |
| `/etc/dsh-pocket-relay/install-state` | 安装脚本的少量状态记录（例如 Caddy 是否由本脚本安装、是否由本脚本创建了 caddy 单元/用户），供卸载安全清理。 |
| `/var/lib/dsh-pocket-relay` | relay 数据目录，`0700`，属主 `dsh-pocket-relay`；保存 QAD 证书、私钥与遥测实例 ID。 |
| `/etc/systemd/system/dsh-pocket-relay.service` | relay 的 systemd 单元。 |
| `/etc/caddy/Caddyfile` | Caddy 站点配置（由脚本生成并管理）。如果原来已存在且不是本脚本生成的，会先备份为 `/etc/caddy/Caddyfile.bak-dsh-pocket-<时间戳>` 再写入。 |
| `/etc/systemd/system/caddy.service` | 仅当系统上没有任何 `caddy.service` 时由脚本创建。 |
| `/usr/local/bin/caddy` | 仅当需要从 GitHub Release 下载 Caddy 二进制时由脚本安装。 |
| `/var/lib/caddy` | Caddy 的证书与运行数据（由 Caddy 自己维护，脚本不删除）。 |

系统用户与组：`dsh-pocket-relay`（`--system`、nologin、不创建家目录，home 字段为 `/nonexistent`）。重复安装不会重复创建；relay 用户与组在卸载时**不会**被删除。

### relay.toml

首次安装生成的配置：

```toml
bind = "127.0.0.1:21116"
relay_bind = "127.0.0.1:3340"
relay_quic_bind = "0.0.0.0:7842"
stun_bind = "0.0.0.0:3478"
stun_alt_bind = "0.0.0.0:3479"
public_relay_url = "https://<域名>"
data_dir = "/var/lib/dsh-pocket-relay"
trusted_proxies = ["127.0.0.1/32", "::1/128"]
analytics = "off"
```

- relay 只监听回环的 `21116` 与 `3340`，由 Caddy 对外提供 443；QAD 与 STUN 监听 UDP `7842`、`3478`、`3479` 供客户端直连。
- 遥测默认 `analytics = "off"`，此时不写 `analytics_endpoint`、`analytics_token`、`analytics_interval_secs`、`image_tag`。用 `--enable-analytics` 开启并（可选）传入 endpoint/token/interval 时，脚本才写入对应键：
  - `analytics = "on"`
  - `analytics_endpoint = "..."`（仅显式传入时写，留空用 relay 内置默认接收端）
  - `analytics_token = "..."`（仅显式传入时写）
  - `analytics_interval_secs = <秒>`（仅显式传入时写，最小 30，留空用 relay 默认 900）
  - `image_tag = "native-<version>"`（使用 `--binary` 且无法读取版本时写 `native-local`）
- **环境变量覆盖**：relay 的 `DSH_POCKET_RELAY_*` 环境变量优先级高于 `relay.toml`。脚本会检查当前环境、systemd manager 环境以及 `dsh-pocket-relay.service.d/*.conf` drop-in 中是否存在非空的 `DSH_POCKET_RELAY_*` 并提示（只打印变量名，不打印值），请确认没有残留的 `DSH_POCKET_RELAY_ANALYTICS`、`DSH_POCKET_RELAY_PUBLIC_RELAY_URL` 等覆盖项。
- **已存在配置的保留规则**：重复运行安装命令时，`relay.toml` 中已有的用户改动会保留，只补充缺失项或更新本次显式传入的参数。`--domain` 会更新 `public_relay_url` 并重新生成 Caddyfile；`--enable-analytics` 会把 `analytics` 设为 `on` 并写入本次显式传入的遥测键；`--analytics-endpoint`/`--analytics-token`/`--analytics-interval-secs` 只在遥测开启（已有 `on` 或本次带 `--enable-analytics`）时更新；`image_tag` 在首次生成、显式 `--version`/`--binary` 或键缺失时更新。没有 `--disable-analytics` 参数，要关闭请编辑 `relay.toml` 将 `analytics` 改为 `"off"` 后重启服务。
- 目前没有修改邮箱的 TOML 键：邮箱保存在受管的 Caddyfile 中，可用 `--email` 重新运行安装命令更新。只改 `relay.toml` 不会自动重写 Caddyfile。

### systemd 单元

```ini
[Unit]
Description=DSH Pocket Relay
Documentation=https://github.com/Haken-Zeppo/dsh-pocket-public
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=dsh-pocket-relay
Group=dsh-pocket-relay
ExecStart=/var/lib/dsh-pocket-relay/bin/dsh-pocket-relay --config /etc/dsh-pocket-relay/relay.toml
Restart=on-failure
RestartSec=3
TimeoutStopSec=15
LimitNOFILE=65535
UMask=0077
StateDirectory=dsh-pocket-relay
StateDirectoryMode=0700
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
ProtectClock=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LockPersonality=true

[Install]
WantedBy=multi-user.target
```

常用管理命令：

```bash
sudo systemctl status dsh-pocket-relay --no-pager
sudo systemctl restart dsh-pocket-relay
sudo journalctl -u dsh-pocket-relay -n 100 --no-pager
```

### Caddy 的处理

- 优先复用 PATH 中已有的 `caddy`（或本脚本先前安装的 `/usr/local/bin/caddy`）；不会卸载或覆盖用户自己安装的 Caddy 软件（除非是本脚本通过二进制下载安装的，卸载时会清理该二进制与脚本创建的单元）。
- 缺失时：
  - Debian / Ubuntu：先执行非交互的 `apt-get update && apt-get install -y caddy`（会打印正在做什么）；失败则回退到下载官方二进制。
  - 其他发行版：从 Caddy 官方 GitHub Release 下载对应架构（`amd64`/`arm64`）的 `caddy_<版本>_linux_<arch>.tar.gz`，解压后安装到 `/usr/local/bin/caddy`。下载/解压失败会报错中止，并提示手动安装 Caddy 2.x 后重试。
- 没有现成 `caddy.service` 时写入一个最小可用的单元（`User=caddy`、`StateDirectory=caddy`、绑定 80/443 所需 capability、`ExecReload` 等），并在确实创建了 caddy 用户/组/单元时记录状态。
- 写入 `/etc/caddy/Caddyfile` 后执行 `systemctl enable --now caddy` 与 `systemctl reload caddy`（reload 失败则 restart），并检查服务处于 active。站点配置与 Docker 模式等价：80 端口 `/generate_204` 直通 `127.0.0.1:21116`，其余请求 308 跳转到 HTTPS；443 反向代理到 `127.0.0.1:21116`。邮箱非空时带全局 `email`。
- **80/443 占用**：native 预检发现 nginx、apache2、httpd 等非 caddy 进程占用 80/443（或 relay 端口被非本脚本服务占用）时会直接报错退出，并给出停止占用服务/改用 `--docker` 的建议。已有的 caddy 占用 80/443 是允许的（脚本会重载它）；如果已有反向代理且不想停用，请手工配置反代，这不属于一键安装路径。

### native 升级

```bash
sudo bash install.sh --upgrade                      # 解析最新版本并升级
sudo bash install.sh --upgrade --version 0.2.5      # 升级/重装到指定版本
sudo bash install.sh --upgrade --binary ./new-relay # 用本地二进制替换并重启
```

升级步骤：检查已有安装 → 解析目标版本（admin manifest 或 GitHub 回退，或 `--version`，或 `--binary`）→ 下载并校验 SHA256SUMS / manifest sha256（`--binary` 跳过下载）→ 通过临时文件原子替换 `/var/lib/dsh-pocket-relay/bin/dsh-pocket-relay` → `systemctl restart dsh-pocket-relay` → 轮询健康接口。**不会改写 `relay.toml`、`install-state`、Caddyfile、systemd 单元，也不会触碰数据目录与 Caddy 配置/证书**。如果已安装版本与目标版本相同，会提示「将重新安装同一版本」但仍允许重装。健康检查失败时会打印 `journalctl -u dsh-pocket-relay -n 50` 并以非 0 退出。

### native 卸载

```bash
sudo bash install.sh --uninstall
# 等价且更明确地：
sudo bash install.sh --mode native --uninstall
```

卸载会：

1. `systemctl disable --now dsh-pocket-relay`，删除 `/etc/systemd/system/dsh-pocket-relay.service`，执行 `systemctl daemon-reload`；
2. 删除 `/var/lib/dsh-pocket-relay/bin/dsh-pocket-relay`；
3. 恢复或清理 Caddyfile：若存在本脚本创建的备份 `Caddyfile.bak-dsh-pocket-*`，恢复最近的一份；否则如果当前 Caddyfile 带有本脚本的标记就移除；不是本脚本生成的用户文件保持不动；
4. 清理 Caddy：仅当 Caddy 是此前由本脚本安装/接管时 `systemctl disable --now caddy`；删除带本脚本标记的 `/etc/systemd/system/caddy.service`；若 Caddy 二进制是脚本下载安装的则删除 `/usr/local/bin/caddy`；若 caddy 用户/组是脚本创建的则删除。**通过 apt 安装的 Caddy 软件包、其单元与用户会保留**（只停用服务）；用户原本就有的 Caddy 服务与配置不会被停用或删除，只会在恢复原 Caddyfile 后尝试 reload；
5. 重置 `install-state` 中的 Caddy 归属记录。

卸载**绝不删除** `/var/lib/dsh-pocket-relay`、`/etc/dsh-pocket-relay`（含 `relay.toml` 与 `install-state`）与系统用户 `dsh-pocket-relay`，并会打印保留清单。确认不再需要后手动清理（不可恢复）：

```bash
sudo rm -rf /var/lib/dsh-pocket-relay /etc/dsh-pocket-relay
sudo userdel dsh-pocket-relay
sudo groupdel dsh-pocket-relay
```

卸载不会撤销已添加的防火墙规则。

## Docker 模式（`--docker` / `--mode docker`）

Docker 模式保留 compose 方案：

- 安装目录默认 `/opt/dsh-pocket-relay`（可用 `--install-dir` 指定），其中：
  - `.env`（权限 `600`）：域名、`PUBLIC_RELAY_URL`、镜像标签、证书邮箱、遥测配置；仅 Docker 模式使用，native 模式不创建 `.env`。
  - `relay.compose.yaml`：优先从 `DSH_POCKET_INSTALL_RAW_BASE` 下载，失败且文件不存在时写入脚本内嵌版本；下载失败但已有文件时保留现有文件。
  - `Caddyfile`：由脚本生成（80 的 `/generate_204` 直通 relay，其余 308 跳 HTTPS，443 反代 `dsh-pocket-relay:21116`），挂载到 Caddy 容器。
- 两个服务：`dsh-pocket-relay`（镜像 `ghcr.io/Haken-Zeppo/dsh-pocket-relay:<tag>`）与 `caddy:2-alpine`；compose 项目名固定为 `dsh-pocket-relay`。
- 端口：relay 的 21116 只绑定宿主机 `127.0.0.1`；UDP 7842、3478、3479 直接发布；Caddy 发布 TCP 80/443 与 UDP 443。relay 只信任 Caddy 容器固定地址（默认 `172.30.250.2`）发来的转发头；容器网段默认 `172.30.250.0/24`。
- 命名卷：`dsh-pocket-relay_relay_data`（relay `/data`）、`dsh-pocket-relay_caddy_data`（Caddy 证书）、`dsh-pocket-relay_caddy_config`。升级与卸载都不会删除它们。
- 依赖：Docker Engine 与 Docker Compose v2。只有显式选择 Docker 模式且缺少 Docker 时，脚本才打印 Ubuntu / Debian、CentOS Stream / Rocky Linux、Fedora 的安装提示；交互终端会询问是否执行 Docker 官方安装脚本，非交互模式只打印提示并以非 0 退出，不会擅自安装。

`.env` 中主要键：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_POCKET_RELAY_DOMAIN` | 无（必填） | 中继域名，只写主机名。 |
| `PUBLIC_RELAY_URL` | `https://<域名>` | relay 对外通告的中继地址。 |
| `DSH_POCKET_RELAY_IMAGE_TAG` | `latest` | relay 镜像标签；同时透传给 relay 容器用于遥测上报（上报值即该标签，如 `latest`/`0.2.0`）。 |
| `DSH_POCKET_RELAY_ACME_EMAIL` | 空 | 证书通知邮箱；非空时写入 Caddyfile 的全局 `email`。 |
| `DSH_POCKET_RELAY_ANALYTICS` | `off` | `on` / `off`。 |
| `DSH_POCKET_RELAY_ANALYTICS_ENDPOINT` | 空 | 遥测上报地址；留空时 relay 使用内置默认接收端。 |
| `DSH_POCKET_RELAY_ANALYTICS_TOKEN` | 空 | 遥测上报令牌；只允许字母、数字与 `. _ ~ + / = -`。 |
| `DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS` | 空 | 遥测上报间隔，不小于 30 的整数秒；留空时 relay 默认 900。 |
| `DSH_POCKET_RELAY_CADDY_IP` | `172.30.250.2` | 可选（注释状态），Caddy 在容器网络中的固定地址。 |
| `DSH_POCKET_RELAY_PROXY_SUBNET` | `172.30.250.0/24` | 可选（注释状态），容器网络网段。 |

重复运行 Docker 安装时：`.env` 已有值会保留，只补充缺失键或应用本次显式参数；`.env` 中手工添加的注释与自定义键保留；`Caddyfile` 每次重新生成；下载成功时刷新 `relay.compose.yaml`，失败时保留已有文件。

Docker 升级与卸载：

```bash
sudo bash install.sh --docker --upgrade
sudo bash install.sh --docker --uninstall
# 指定了非默认安装目录时追加 --install-dir /your/path
```

- `--upgrade` 只执行 `docker compose pull` 与 `docker compose up -d`，不改 `.env`、`relay.compose.yaml`、`Caddyfile`，不删除数据卷；随后做健康检查。
- `--uninstall` 只执行 `docker compose down`（**不加 `-v`**），移除容器与网络，保留三个命名卷、`.env`、编排文件与 Caddyfile，并打印保留清单。
- 指定版本：重新运行安装命令传 `--image-tag <tag>`，或编辑 `.env` 的 `DSH_POCKET_RELAY_IMAGE_TAG` 后执行 `--upgrade`。

脚本不在手边时，可直接在安装目录执行等价命令：

```bash
cd /opt/dsh-pocket-relay
sudo docker compose --env-file .env -f relay.compose.yaml pull
sudo docker compose --env-file .env -f relay.compose.yaml up -d
sudo docker compose --env-file .env -f relay.compose.yaml down     # 不加 -v
```

## 遥测上报

遥测**默认关闭**。两种模式下默认配置分别为 `analytics = "off"`（native）与 `DSH_POCKET_RELAY_ANALYTICS=off`（Docker）。关闭时不生成实例 ID、不发起任何上报请求。

开启方式：

```bash
sudo bash install.sh --domain relay.example.com --enable-analytics \
  --analytics-endpoint https://stats.example.com/ingest \
  --analytics-token YOUR_TOKEN \
  --analytics-interval-secs 300 \
  --version 0.2.0
```

- endpoint、token、interval 都是可选项，留空时由 relay 使用自身默认值（上报地址 `https://admin.hakeno.xyz/api/v1/ingest/instances`、间隔 900 秒、不带 token）。
- 也可以用同名环境变量传入（见参数表后的环境变量表）。脚本不会在终端输出 token；native 写入权限 `0640` 的 `relay.toml`，Docker 写入权限 `0600` 的 `.env`。
- 开启后 relay 会按间隔上报随机实例 ID、版本、镜像标签、对外地址与汇总计数，不包含用户、设备、配对码或证书私钥；字段与细节以 relay 自身的说明（上级目录 `dsh-pocket-relay/README.md` 的「实例遥测」一节）为准。
- 关闭方式：
  - native：编辑 `/etc/dsh-pocket-relay/relay.toml`，将 `analytics` 改为 `"off"`（其它 `analytics_*` 键可留可删），然后 `sudo systemctl restart dsh-pocket-relay`。再次运行安装命令但不带 `--enable-analytics` 会保留已有的 `analytics = "on"`。
  - Docker：编辑 `/opt/dsh-pocket-relay/.env`，将 `DSH_POCKET_RELAY_ANALYTICS` 改为 `off`，再执行 `--upgrade` 或 `docker compose ... up -d`。再次运行安装命令但不带 `--enable-analytics` 会保留已有值。
- 在 native 模式下，relay 读取的环境变量优先于 `relay.toml`：如果你在 shell、systemd manager 或 drop-in 中残留了 `DSH_POCKET_RELAY_ANALYTICS=on` 等环境变量，它们会覆盖 `relay.toml`。安装脚本会检测并提示（只打印变量名）。

## 防火墙与安全组

启动成功后，脚本会（两种模式相同）：

- 若 `ufw` 已启用：执行 `ufw allow 80/tcp`、`443/tcp`、`7842/udp`、`3478/udp`、`3479/udp`；
- 若 `firewalld` 正在运行：执行 `firewall-cmd --permanent --add-port=...`（同上五个端口）并 `firewall-cmd --reload`；
- 没有检测到已启用的防火墙时：提示手动放行。

规则添加失败不会中止安装，但会打印需要手动执行的命令。**云服务器还需要在云厂商安全组中放行** TCP 80、443 与 UDP 7842、3478、3479。Docker 发布的端口可能绕过 ufw 规则直接生效，因此安全组是主要防线。

## 故障排查

### native：服务与日志

```bash
sudo systemctl status dsh-pocket-relay --no-pager
sudo systemctl status caddy --no-pager
sudo journalctl -u dsh-pocket-relay -n 100 --no-pager
sudo journalctl -u caddy -n 100 --no-pager
curl -fsS http://127.0.0.1:21116/api/v1/health
curl -fsS https://relay.example.com/api/v1/health
```

- 安装/升级脚本在健康检查失败时会打印 `journalctl -u dsh-pocket-relay -n 50` 并以非 0 退出。
- Caddy 启动或重载失败时，脚本会报错并提示查看 `journalctl -u caddy -n 50 --no-pager`。
- 修改 `relay.toml` 后执行 `sudo systemctl restart dsh-pocket-relay`；修改 Caddyfile 后执行 `sudo systemctl reload caddy`（失败则 `restart`）。

### Docker：容器日志

```bash
cd /opt/dsh-pocket-relay
sudo docker compose --env-file .env -f relay.compose.yaml ps
sudo docker compose --env-file .env -f relay.compose.yaml logs --tail=100
sudo docker compose --env-file .env -f relay.compose.yaml logs --tail=100 dsh-pocket-relay
sudo docker compose --env-file .env -f relay.compose.yaml logs --tail=100 caddy
```

### 证书签发失败 / HTTPS 打不开

1. 确认 DNS 已生效且指向本机公网 IP：`getent ahosts relay.example.com`，或 `dig +short A relay.example.com`、`dig +short AAAA relay.example.com`。若存在指向其他地址的 AAAA 记录，而服务器没有 IPv6，也会导致签发失败。
2. 确认云安全组与主机防火墙放行了 TCP 80、443；Caddy 需要通过 80（HTTP-01）或 443（TLS-ALPN）完成验证。
3. 查看 Caddy 日志：native 用 `sudo journalctl -u caddy -n 100 --no-pager`；Docker 用 `docker compose ... logs --tail=100 caddy`。重点看 ACME 相关报错（DNS 查询失败、连接超时、`rate limit` 等）。
4. 使用了 CDN、云负载均衡或「代理」模式时，域名可能解析到 CDN 地址，80/443 被 CDN 接管；安装脚本的 DNS 比对会警告不一致。请改为直连服务器的 A 记录，或确认代理会透传 ACME 验证。UDP 7842/3478/3479 不能经过 CDN。
5. Let's Encrypt 限流：每个注册域名每 7 天最多 50 张证书、每组主机名每 7 天最多 5 张重复证书、每个主机名每小时最多 5 次验证失败。遇到限流时不要反复重装；等待限额窗口过去，修复根因后再试。sslip.io 共享域名更容易触发限制。
6. Caddy 证书保存在自己的数据目录中（native 为 `/var/lib/caddy`，Docker 为 `caddy_data` 卷），重启不会重新申请。修好 DNS 后 Caddy 会自动重试；也可执行 `sudo systemctl reload caddy`（native）或 `docker compose ... restart caddy`（Docker）。
7. 首次签发通常需要几十秒到几分钟，期间 HTTPS 暂时不可用属于正常现象。

### DNS 未生效

- 脚本会在安装时解析域名并与通过 `api.ipify.org`、`ifconfig.me`、`icanhazip.com` 探测到的公网 IP 比对；不一致或无法解析时会警告，并在收尾输出「DNS 校验未通过，请先修好 DNS」。
- 添加/修正 A（或 AAAA）记录后等待 TTL 过期与解析商生效；可用 `dig @1.1.1.1 +short A relay.example.com` 从外部验证。
- 服务器位于 NAT、云负载均衡之后时，回显 IP 可能不是入站 IP，请以实际入站地址为准。
- DNS 修好前 Caddy 无法签发证书；安装脚本不会因此中止其他步骤，修好 DNS 后一般无需重装。

### 端口被占用

```bash
sudo ss -lntup | grep -E ':(80|443|21116|3340|7842|3478|3479)\b'
```

- **native**：预检发现 80/443 被 nginx、apache2、httpd 等非 caddy 进程占用，或 relay 端口（21116、3340、UDP 7842/3478/3479）被非本脚本服务占用时，会直接报错退出并列出占用进程。请停止占用服务后重试；已有反向代理请手工配置，或改用 `--docker`。重复安装时本脚本自己的 caddy/dsh-pocket-relay 占用对应端口是允许的。
- **Docker**：端口占用只警告并继续，由容器启动结果决定是否失败；同样列出占用进程。
- 系统没有 `ss` 时脚本会跳过占用检查并提示；可用 `netstat -lntup` 或 `lsof -i` 自行确认。

### 缺少 systemd / 不支持的架构

- native 只能运行在 Linux 且以 systemd 为 init 的主机上。容器、部分精简系统或 WSL 没有 `/run/systemd/system` 时会报错并提示改用 `--docker`；`--docker` 仍需要该机器能运行 Docker。
- 不支持的 `uname -m`（非 `x86_64`/`amd64`、`aarch64`/`arm64`）会直接报错，没有对应 relay 资产。可手工构建或改用镜像支持该架构的 Docker 模式。

### SHA-256 校验或版本下载失败

- 报错「下载 SHA256SUMS 失败」「SHA256SUMS 中没有 ... 的校验值」「SHA-256 校验失败」时，脚本会中止且不写入任何系统文件。请确认 Release 同时发布了两种架构的裸二进制与 `SHA256SUMS`，且网络没有被代理/镜像篡改；也可改用 `--binary` 离线安装。
- 报错「无法获取最新 relay 版本」常见于 GitHub API 不可达或匿名限流；请改用 `--version X.Y.Z` 或 `--binary`，或用 `DSH_POCKET_INSTALL_MANIFEST_URL` 指向可用的 admin manifest、`DSH_POCKET_INSTALL_API_BASE` 指向可用的镜像。
- 下载地址可用 `DSH_POCKET_INSTALL_RELEASE_BASE` 改为内网镜像（支持 `{version}` 占位）；校验仍会执行。

### Caddy 安装/配置问题（native）

- 已有 Caddyfile 被替换前会备份到 `/etc/caddy/Caddyfile.bak-dsh-pocket-<时间戳>`；卸载时会恢复最近一份备份。可手动查看、对比这些备份。
- Debian/Ubuntu 上 apt 安装失败会回退到下载 Caddy 官方二进制；两者都失败时脚本提示手动安装 Caddy 2.x 后重试。
- Caddy 自己创建的 `/usr/local/bin/caddy`、`/etc/systemd/system/caddy.service` 与 caddy 用户/组会在卸载时清理（以 `install-state` 与单元文件标记为准）；apt 包管理的 Caddy 会保留，只停用服务。
- 想换回自己原有的 Caddyfile：直接把它覆盖回 `/etc/caddy/Caddyfile` 并 `sudo systemctl reload caddy`；卸载时脚本仍会按备份/标记规则处理。

### 环境变量覆盖了 relay.toml（native）

如果安装时出现「relay 的环境变量优先级高于 relay.toml」提示，请检查：

```bash
systemctl show-environment | grep '^DSH_POCKET_RELAY_' || true
ls /etc/systemd/system/dsh-pocket-relay.service.d/ 2>/dev/null || true
```

移除对应的 shell 环境变量、systemd manager 环境（`systemctl unset-environment ...`）或 drop-in 中的 `Environment=` / `EnvironmentFile=`，然后 `sudo systemctl restart dsh-pocket-relay`。

### Docker：镜像拉取失败

- 确认服务器能访问镜像仓库（`ghcr.io`）；查看 `sudo docker compose --env-file .env -f relay.compose.yaml pull` 的报错。
- 确认 `.env` 中的 `DSH_POCKET_RELAY_IMAGE_TAG` 是已发布的标签（`latest` 或具体版本号）。
- 确认所用版本的镜像已推送到 `ghcr.io/Haken-Zeppo/dsh-pocket-relay`，且公网能访问 `Haken-Zeppo/dsh-pocket-public` 的 Release 资产（见前置条件中的说明）。

### 找不到 `install.sh` 后如何维护

native：

```bash
sudo systemctl restart dsh-pocket-relay              # 重启 relay（升级二进制后也可）
sudo journalctl -u dsh-pocket-relay -n 100 --no-pager
sudo systemctl reload caddy                          # 重新加载 /etc/caddy/Caddyfile
```

Docker：

```bash
cd /opt/dsh-pocket-relay
sudo docker compose --env-file .env -f relay.compose.yaml pull
sudo docker compose --env-file .env -f relay.compose.yaml up -d
sudo docker compose --env-file .env -f relay.compose.yaml down   # 不加 -v
```

## 脚本与编排文件的取材顺序

- native 模式的 relay 二进制来自 `--binary` 指定的本地文件、admin manifest 选中的 `artifact.url`，或 GitHub 回退路径的 `dsh-pocket-relay-linux-<arch>`；下载后必须通过 manifest 的 `sha256` 或同 Release 的 `SHA256SUMS` 校验。Caddy 按上文规则复用、apt 安装或从 Caddy 官方 GitHub Release 下载。
- Docker 模式的 `relay.compose.yaml` 优先从 `DSH_POCKET_INSTALL_RAW_BASE` 下载，下载失败、内容不完整或不存在 `curl`/`wget` 时回退到脚本内嵌版本（已有文件则保留）；`Caddyfile` 始终由脚本生成。`install.sh` 单文件即可完成 native 安装，不依赖源码仓库。
- 脚本内嵌的 compose 与仓库中的 `relay.compose.yaml` 保持一致，包含 relay 的遥测与镜像标签环境变量透传：`DSH_POCKET_RELAY_ANALYTICS`、`..._ENDPOINT`、`..._TOKEN`、`..._INTERVAL_SECS` 与 `DSH_POCKET_RELAY_IMAGE_TAG`。

## 许可

DSH Pocket Relay 以 `GPL-3.0-or-later` 分发，详见上级目录的 `LICENSE` 与 `README.md`。
