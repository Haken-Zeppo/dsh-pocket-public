#!/usr/bin/env bash
# DSH Pocket Relay 一键安装脚本。
# 默认 native 模式：systemd 运行 relay 二进制 + Caddy 自动 HTTPS，不依赖 Docker。
# Docker 模式（--docker / --mode docker）：docker compose 运行 relay + Caddy。

set -euo pipefail

# 公开仓库（产物与安装脚本分发处）；私有仓库为同 owner 下的 dsh-pocket。
REPO_OWNER="Haken-Zeppo"
REPO_NAME="dsh-pocket-public"
DEFAULT_RAW_BASE="https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main/dsh-pocket-relay/install"
DEFAULT_RELEASE_BASE="https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/v{version}"
DEFAULT_API_BASE="https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest"
DEFAULT_MANIFEST_URL="https://admin.hakeno.xyz/api/v1/manifest.json?channel=stable"

DEFAULT_INSTALL_DIR="/opt/dsh-pocket-relay"
DEFAULT_IMAGE_TAG="latest"

# 仅用于隔离测试的根目录前缀：默认为空，生产路径保持 /etc、/usr/local/bin、/var/lib。
ROOT_PREFIX="${DSH_POCKET_INSTALL_ROOT:-}"
while [ "${ROOT_PREFIX%/}" != "$ROOT_PREFIX" ]; do
  ROOT_PREFIX="${ROOT_PREFIX%/}"
done
if [ -n "$ROOT_PREFIX" ]; then
  case "$ROOT_PREFIX" in
    /*) ;;
    *) printf '错误：DSH_POCKET_INSTALL_ROOT 必须是绝对路径。\n' >&2; exit 1 ;;
  esac
fi

# 脚本自身的路径，用于在收尾提示里给出可直接复制执行的升级/卸载命令。
SCRIPT_SELF="install.sh"
case "${BASH_SOURCE[0]:-}" in
  ""|/dev/stdin|/dev/fd/*|/proc/self/fd/*) ;;
  *)
    if [ -f "${BASH_SOURCE[0]}" ]; then
      _self_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || true)"
      if [ -n "$_self_dir" ]; then
        SCRIPT_SELF="$_self_dir/$(basename "${BASH_SOURCE[0]}")"
      fi
    fi
    ;;
esac

# ---------- 参数与模式 ----------

INSTALL_MODE="native"
MODE_FLAG_SET=0
MODE_ENV_RAW="${DSH_POCKET_INSTALL_MODE:-}"
MODE_ENV_INVALID=0
if [ -n "$MODE_ENV_RAW" ]; then
  case "$MODE_ENV_RAW" in
    native|docker) INSTALL_MODE="$MODE_ENV_RAW" ;;
    *) MODE_ENV_INVALID=1 ;;
  esac
fi

ACTION="install"
DOMAIN_FLAG=""
DOMAIN_SET=0
EMAIL_FLAG=""
EMAIL_SET=0
ENABLE_ANALYTICS=0
ENDPOINT_FLAG=""
ENDPOINT_SET=0
ENDPOINT_ENV="${DSH_POCKET_RELAY_ANALYTICS_ENDPOINT:-}"
TOKEN_FLAG=""
TOKEN_SET=0
TOKEN_ENV="${DSH_POCKET_RELAY_ANALYTICS_TOKEN:-}"
INTERVAL_FLAG=""
INTERVAL_SET=0
INTERVAL_ENV="${DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS:-}"
TAG_FLAG=""
TAG_SET=0
INSTALL_DIR="$DEFAULT_INSTALL_DIR"
INSTALL_DIR_SET=0
VERSION_FLAG=""
VERSION_SET=0
BINARY_FLAG=""
BINARY_SET=0
INTERACTIVE=0
if [ -t 0 ]; then
  INTERACTIVE=1
fi

# ---------- 固定系统路径（native） ----------

RELAY_USER="dsh-pocket-relay"
RELAY_GROUP="dsh-pocket-relay"
NATIVE_DATA_DIR="$ROOT_PREFIX/var/lib/dsh-pocket-relay"
# 二进制放在 StateDirectory 内，使服务用户在 ProtectSystem=strict 下能原地替换并自更新。
NATIVE_BIN="$NATIVE_DATA_DIR/bin/dsh-pocket-relay"
NATIVE_CONFIG_DIR="$ROOT_PREFIX/etc/dsh-pocket-relay"
NATIVE_CONFIG="$NATIVE_CONFIG_DIR/relay.toml"
NATIVE_STATE="$NATIVE_CONFIG_DIR/install-state"
NATIVE_UNIT_DIR="$ROOT_PREFIX/etc/systemd/system"
NATIVE_UNIT="$NATIVE_UNIT_DIR/dsh-pocket-relay.service"
CADDY_SYSTEM_DIR="$ROOT_PREFIX/etc/caddy"
CADDY_SYSTEM_CONFIG="$CADDY_SYSTEM_DIR/Caddyfile"
CADDY_UNIT_FILE="$ROOT_PREFIX/etc/systemd/system/caddy.service"
CADDY_BIN_INSTALLED="$ROOT_PREFIX/usr/local/bin/caddy"
CADDY_MARKER="# dsh-pocket-relay installer managed file (Caddyfile)"
CADDY_UNIT_MARKER="# dsh-pocket-relay installer managed file (caddy.service)"
NOLOGIN_SHELL="/usr/sbin/nologin"
if [ ! -x "${ROOT_PREFIX}/usr/sbin/nologin" ] && [ -x "${ROOT_PREFIX}/sbin/nologin" ]; then
  NOLOGIN_SHELL="/sbin/nologin"
fi

# ---------- 运行状态 ----------

ENV_FILE=""
COMPOSE_FILE=""
CADDYFILE=""
WORK_DIR=""
HEALTH_MODE=""
DISTRO_ID="unknown"
DISTRO_NAME="未知发行版"
DISTRO_FAMILY="unknown"
PUBLIC_IPV4=""
PUBLIC_IPV6=""
RESOLVED_IPS=""
DNS_STATUS="skipped"
PORT_CONFLICTS=0
PROMPT_RESULT=""
EFFECTIVE_DOMAIN=""
EFFECTIVE_URL=""
EFFECTIVE_EMAIL=""
EFFECTIVE_TAG="$DEFAULT_IMAGE_TAG"
EFFECTIVE_ANALYTICS="off"
EFFECTIVE_ENDPOINT=""
EFFECTIVE_TOKEN=""
EFFECTIVE_INTERVAL=""
RELAY_ARCH=""
CADDY_ARCH=""
TARGET_VERSION=""
MANIFEST_ARTIFACT_URL=""
MANIFEST_ARTIFACT_SHA256=""
MANIFEST_ARTIFACT_NAME=""
NATIVE_IMAGE_TAG=""
NATIVE_EXISTING=0
NATIVE_HAS_URL_KEY=0
NATIVE_DOMAIN_UPDATE=0
NATIVE_ENDPOINT_EXPLICIT=0
NATIVE_TOKEN_EXPLICIT=0
NATIVE_INTERVAL_EXPLICIT=0
CADDY_BIN=""
CADDY_METHOD_THIS_RUN=""
CADDY_UNIT_CREATED_THIS_RUN=0
CADDYFILE_BACKUP_USED=""
CADDYFILE_RESULT=""

# ---------- 输出 ----------

info() {
  printf '==> %s\n' "$*"
}

warn() {
  printf '警告：%s\n' "$*" >&2
}

die() {
  printf '错误：%s\n' "$*" >&2
  exit 1
}

print_usage() {
  cat <<'EOF'
DSH Pocket Relay 一键安装脚本（默认 native 模式，不需要 Docker）

用法：
  sudo bash install.sh --domain <域名> [选项]                  # 默认 native：systemd + relay 二进制 + Caddy
  sudo bash install.sh --docker --domain <域名> [选项]         # Docker 模式（等价于 --mode docker）
  sudo bash install.sh --mode <native|docker> --domain <域名> [选项]
  sudo bash install.sh --upgrade [--mode <模式>] [选项]
  sudo bash install.sh --uninstall [--mode <模式>] [--install-dir <目录>]

安装选项：
  --domain <域名>             中继域名（如 relay.example.com）；交互式安装未提供时会询问
  --email <邮箱>              接收 Let's Encrypt 证书通知的邮箱（可选）
  --mode <native|docker>      部署模式，默认 native（也可用环境变量 DSH_POCKET_INSTALL_MODE）
  --docker                    等价于 --mode docker
  --enable-analytics          开启遥测上报（默认关闭）
  --analytics-endpoint <URL>  遥测上报地址（可选，默认空）
  --analytics-token <令牌>    遥测上报令牌（可选，默认空，不会打印到终端）
  --analytics-interval-secs <秒>
                              遥测上报间隔秒数（可选，默认空；relay 默认 900，最小 30）

native 模式选项：
  --version <X.Y.Z>           指定 relay 版本（默认取 admin manifest 中的 relay 版本）
  --binary <路径>             使用本地已有的 dsh-pocket-relay 二进制（离线安装，跳过下载）
                              --version 与 --binary 不能同时使用

Docker 模式选项：
  --image-tag <tag>           relay 镜像标签（默认 latest）
  --install-dir <目录>        安装目录（默认 /opt/dsh-pocket-relay）

模式：
  --upgrade                   升级 relay 并重启/重建；不修改配置、数据与 Caddy 配置
                              native 可配合 --version 或 --binary；Docker 只拉新镜像并重建
  --uninstall                 停止并移除 relay 服务/容器；不删除 relay 数据与配置
                              native 会恢复/清理 Caddyfile 并清理本脚本安装的 Caddy 单元；
                              Docker 只移除容器与网络，不删除数据卷与 .env
  -h, --help                  显示本帮助

环境变量：
  DSH_POCKET_INSTALL_MODE                 默认部署模式（native 或 docker）
  DSH_POCKET_INSTALL_MANIFEST_URL         admin manifest 地址（默认 https://admin.hakeno.xyz/api/v1/manifest.json?channel=stable）
  DSH_POCKET_INSTALL_RELEASE_BASE         native 发布资产基址（支持 {version} 占位）
  DSH_POCKET_INSTALL_API_BASE             manifest 不可用时的 GitHub releases/latest 查询地址
  DSH_POCKET_INSTALL_RAW_BASE             Docker 模式 relay.compose.yaml 下载基址
  DSH_POCKET_RELAY_ANALYTICS_ENDPOINT     遥测上报地址（等同 --analytics-endpoint）
  DSH_POCKET_RELAY_ANALYTICS_TOKEN        遥测上报令牌（等同 --analytics-token）
  DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS 遥测上报间隔（等同 --analytics-interval-secs）

示例：
  sudo bash install.sh --domain relay.example.com --email you@example.com
  sudo bash install.sh --domain relay.example.com --version 0.2.0
  sudo bash install.sh --domain relay.example.com --binary ./dsh-pocket-relay
  sudo bash install.sh --docker --domain relay.example.com --image-tag 0.2.0
  sudo bash install.sh --upgrade
  sudo bash install.sh --uninstall

说明：
  - 本脚本在未指定 --docker / --mode docker 时不会检查或安装 Docker。
  - native 模式要求 Linux 与 systemd；写入 /usr/local/bin、/etc/dsh-pocket-relay、/var/lib/dsh-pocket-relay 与 /etc/systemd/system。
  - 域名需先解析到本机公网 IP；云安全组/防火墙需放行 TCP 80、443 与 UDP 7842、3478、3479。
  - 两种模式都不会在升级或卸载时删除 relay 数据；.env 仅 Docker 模式使用。
  - 已存在的配置在重复安装时会保留用户改动，只有显式传入的参数会更新。
EOF
}

usage_error() {
  printf '错误：%s\n\n' "$*" >&2
  print_usage >&2
  exit 2
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -h|--help)
        print_usage
        exit 0
        ;;
      --domain)
        [ "$#" -ge 2 ] || usage_error "--domain 缺少参数"
        DOMAIN_FLAG="$2"
        DOMAIN_SET=1
        shift 2
        ;;
      --domain=*)
        DOMAIN_FLAG="${1#*=}"
        DOMAIN_SET=1
        shift
        ;;
      --email)
        [ "$#" -ge 2 ] || usage_error "--email 缺少参数"
        EMAIL_FLAG="$2"
        EMAIL_SET=1
        shift 2
        ;;
      --email=*)
        EMAIL_FLAG="${1#*=}"
        EMAIL_SET=1
        shift
        ;;
      --image-tag)
        [ "$#" -ge 2 ] || usage_error "--image-tag 缺少参数"
        TAG_FLAG="$2"
        TAG_SET=1
        shift 2
        ;;
      --image-tag=*)
        TAG_FLAG="${1#*=}"
        TAG_SET=1
        shift
        ;;
      --analytics-endpoint)
        [ "$#" -ge 2 ] || usage_error "--analytics-endpoint 缺少参数"
        ENDPOINT_FLAG="$2"
        ENDPOINT_SET=1
        shift 2
        ;;
      --analytics-endpoint=*)
        ENDPOINT_FLAG="${1#*=}"
        ENDPOINT_SET=1
        shift
        ;;
      --analytics-token)
        [ "$#" -ge 2 ] || usage_error "--analytics-token 缺少参数"
        TOKEN_FLAG="$2"
        TOKEN_SET=1
        shift 2
        ;;
      --analytics-token=*)
        TOKEN_FLAG="${1#*=}"
        TOKEN_SET=1
        shift
        ;;
      --analytics-interval-secs)
        [ "$#" -ge 2 ] || usage_error "--analytics-interval-secs 缺少参数"
        INTERVAL_FLAG="$2"
        INTERVAL_SET=1
        shift 2
        ;;
      --analytics-interval-secs=*)
        INTERVAL_FLAG="${1#*=}"
        INTERVAL_SET=1
        shift
        ;;
      --enable-analytics)
        ENABLE_ANALYTICS=1
        shift
        ;;
      --mode)
        [ "$#" -ge 2 ] || usage_error "--mode 缺少参数"
        case "$2" in
          native|docker) ;;
          *) usage_error "--mode 只能是 native 或 docker（当前：$2）" ;;
        esac
        if [ "$MODE_FLAG_SET" -eq 1 ] && [ "$INSTALL_MODE" != "$2" ]; then
          usage_error "模式参数冲突：--mode 与 --docker 只能指定一种模式"
        fi
        INSTALL_MODE="$2"
        MODE_FLAG_SET=1
        shift 2
        ;;
      --mode=*)
        _mode_value="${1#*=}"
        case "$_mode_value" in
          native|docker) ;;
          *) usage_error "--mode 只能是 native 或 docker（当前：$_mode_value）" ;;
        esac
        if [ "$MODE_FLAG_SET" -eq 1 ] && [ "$INSTALL_MODE" != "$_mode_value" ]; then
          usage_error "模式参数冲突：--mode 与 --docker 只能指定一种模式"
        fi
        INSTALL_MODE="$_mode_value"
        MODE_FLAG_SET=1
        shift
        ;;
      --docker)
        if [ "$MODE_FLAG_SET" -eq 1 ] && [ "$INSTALL_MODE" != "docker" ]; then
          usage_error "模式参数冲突：--mode 与 --docker 只能指定一种模式"
        fi
        INSTALL_MODE="docker"
        MODE_FLAG_SET=1
        shift
        ;;
      --version)
        [ "$#" -ge 2 ] || usage_error "--version 缺少参数"
        VERSION_FLAG="$2"
        VERSION_SET=1
        shift 2
        ;;
      --version=*)
        VERSION_FLAG="${1#*=}"
        VERSION_SET=1
        shift
        ;;
      --binary)
        [ "$#" -ge 2 ] || usage_error "--binary 缺少参数"
        BINARY_FLAG="$2"
        BINARY_SET=1
        shift 2
        ;;
      --binary=*)
        BINARY_FLAG="${1#*=}"
        BINARY_SET=1
        shift
        ;;
      --install-dir)
        [ "$#" -ge 2 ] || usage_error "--install-dir 缺少参数"
        INSTALL_DIR="$2"
        INSTALL_DIR_SET=1
        shift 2
        ;;
      --install-dir=*)
        INSTALL_DIR="${1#*=}"
        INSTALL_DIR_SET=1
        shift
        ;;
      --upgrade)
        if [ "$ACTION" = "uninstall" ]; then
          usage_error "--upgrade 与 --uninstall 不能同时使用"
        fi
        ACTION="upgrade"
        shift
        ;;
      --uninstall)
        if [ "$ACTION" = "upgrade" ]; then
          usage_error "--upgrade 与 --uninstall 不能同时使用"
        fi
        ACTION="uninstall"
        shift
        ;;
      --)
        shift
        if [ "$#" -gt 0 ]; then
          usage_error "不支持位置参数：$1"
        fi
        ;;
      -*)
        usage_error "未知选项：$1"
        ;;
      *)
        usage_error "不支持位置参数：$1"
        ;;
    esac
  done

  if [ "$MODE_ENV_INVALID" -eq 1 ] && [ "$MODE_FLAG_SET" -eq 0 ]; then
    usage_error "DSH_POCKET_INSTALL_MODE 只能是 native 或 docker（当前：$MODE_ENV_RAW）"
  fi
  if [ "$VERSION_SET" -eq 1 ] && [ "$BINARY_SET" -eq 1 ]; then
    usage_error "--version 与 --binary 不能同时使用"
  fi
  if [ "$INSTALL_MODE" = "native" ]; then
    if [ "$TAG_SET" -eq 1 ]; then
      usage_error "--image-tag 仅 Docker 模式可用；native 模式请用 --version 指定 relay 版本。"
    fi
    if [ "$INSTALL_DIR_SET" -eq 1 ]; then
      usage_error "--install-dir 仅 Docker 模式可用；native 模式固定使用 /usr/local/bin、/etc/dsh-pocket-relay 与 /var/lib/dsh-pocket-relay。"
    fi
  else
    if [ "$VERSION_SET" -eq 1 ] || [ "$BINARY_SET" -eq 1 ]; then
      usage_error "--version 与 --binary 仅 native 模式可用；Docker 模式请用 --image-tag 指定镜像标签。"
    fi
  fi
  if [ "$ACTION" = "uninstall" ] && { [ "$VERSION_SET" -eq 1 ] || [ "$BINARY_SET" -eq 1 ]; }; then
    usage_error "--uninstall 不接受 --version 或 --binary"
  fi
  if [ "$ACTION" != "install" ]; then
    if [ "$DOMAIN_SET" -eq 1 ] || [ "$EMAIL_SET" -eq 1 ] || [ "$ENABLE_ANALYTICS" -eq 1 ] \
      || [ "$ENDPOINT_SET" -eq 1 ] || [ "$TOKEN_SET" -eq 1 ] || [ "$INTERVAL_SET" -eq 1 ] || [ "$TAG_SET" -eq 1 ]; then
      usage_error "--${ACTION} 不接受域名、邮箱、镜像标签或遥测参数；需要修改配置请重新运行安装命令。"
    fi
  fi
}

# ---------- 基础工具 ----------

require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    die "需要 root 权限。请使用 sudo 运行，例如：sudo bash \"$0\" --domain relay.example.com"
  fi
}

cleanup() {
  if [ -n "${WORK_DIR:-}" ] && [ -d "$WORK_DIR" ]; then
    rm -rf "$WORK_DIR"
  fi
}

init_work_dir() {
  if ! WORK_DIR="$(mktemp -d 2>/dev/null)"; then
    die "无法创建临时目录（请检查 /tmp 是否可写）。"
  fi
}

init_install_paths() {
  local dir="$INSTALL_DIR"
  [ -n "$dir" ] || die "--install-dir 不能为空。"
  while [ "${dir%/}" != "$dir" ]; do
    dir="${dir%/}"
  done
  [ -n "$dir" ] || die "--install-dir 不能是根目录 /。"
  case "$dir" in
    /*) ;;
    *) die "--install-dir 必须是绝对路径（当前值：$dir）。" ;;
  esac
  INSTALL_DIR="$dir"
  ENV_FILE="$INSTALL_DIR/.env"
  COMPOSE_FILE="$INSTALL_DIR/relay.compose.yaml"
  CADDYFILE="$INSTALL_DIR/Caddyfile"
}

# ---------- 取值校验 ----------

normalize_domain() {
  local d="$1"
  d="$(printf '%s' "$d" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  d="${d%.}"
  printf '%s' "$d"
}

is_valid_domain() {
  local d="$1"
  [ -n "$d" ] || return 1
  [ "${#d}" -le 253 ] || return 1
  [[ "$d" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || return 1
  # 纯 IPv4 字面量不能用于自动 HTTPS 的域名配置。
  if [[ "$d" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    return 1
  fi
  return 0
}

is_valid_email() {
  [[ "$1" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]
}

is_valid_image_tag() {
  [[ "$1" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]
}

is_valid_version() {
  [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]]
}

is_valid_endpoint() {
  local ep="$1"
  [ -n "$ep" ] || return 1
  case "$ep" in
    http://*|https://*) ;;
    *) return 1 ;;
  esac
  case "$ep" in
    *[[:space:]]*) return 1 ;;
  esac
  return 0
}

# 遥测令牌会写入 .env 或 relay.toml，只接受不会破坏 dotenv/Compose/TOML 插值的保守字符集。
is_valid_analytics_token() {
  [ -n "$1" ] || return 1
  [[ "$1" =~ ^[A-Za-z0-9._~+/=-]+$ ]]
}

is_valid_interval_secs() {
  [[ "$1" =~ ^[0-9]{1,10}$ ]] || return 1
  # relay 对所有配置固定校验最小 30 秒，提前拦截避免服务启动后才报错。
  [ "$((10#$1))" -ge 30 ]
}

is_valid_ipv4() {
  local ip="$1" octet
  local IFS='.'
  [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  for octet in $ip; do
    [ "$((10#$octet))" -le 255 ] || return 1
  done
  return 0
}

is_valid_ipv6() {
  [[ "$1" == *:* ]] || return 1
  [[ "$1" =~ ^[0-9A-Fa-f:]+$ ]] || return 1
  return 0
}

is_valid_ip() {
  is_valid_ipv4 "$1" || is_valid_ipv6 "$1"
}

# ---------- KEY=VALUE 文件（.env 与 native 安装状态） ----------

# 读取 KEY=VALUE，兼容行首空白、单/双引号与未加引号的行尾注释。
read_env_value() {
  local file="$1" key="$2" line value
  [ -f "$file" ] || return 0
  line="$(grep -E "^[[:space:]]*${key}=" "$file" 2>/dev/null | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  value="${line#*=}"
  value="${value%$'\r'}"
  case "$value" in
    \"*)
      value="${value#\"}"
      value="${value%%\"*}"
      ;;
    \'*)
      value="${value#\'}"
      value="${value%%\'*}"
      ;;
    *)
      value="${value%%[[:space:]]#*}"
      value="${value%"${value##*[![:space:]]}"}"
      ;;
  esac
  printf '%s' "$value"
}

env_has_key() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 1
  grep -qE "^[[:space:]]*${key}=" "$file" 2>/dev/null
}

env_append() {
  local key="$1" value="$2"
  if [ -s "$ENV_FILE" ] && [ -n "$(tail -c 1 "$ENV_FILE" 2>/dev/null || true)" ]; then
    printf '\n' >> "$ENV_FILE"
  fi
  printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
}

kv_set() {
  local file="$1" key="$2" value="$3" tmp rc
  [ -f "$file" ] || die "无法更新文件（不存在）：$file"
  # 临时文件放在目标目录内：保留目标目录的默认标签，并避免跨文件系统替换。
  tmp="${file}.tmp.$$"
  (
    umask 077
    rc=0
    grep -vE "^[[:space:]]*${key}=" "$file" > "$tmp" 2>/dev/null || rc=$?
    if [ "$rc" -gt 1 ]; then
      exit 1
    fi
    if [ -s "$tmp" ] && [ -n "$(tail -c 1 "$tmp" 2>/dev/null || true)" ]; then
      printf '\n' >> "$tmp"
    fi
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
  ) || {
    rm -f "$tmp" 2>/dev/null || true
    die "更新文件失败：$file"
  }
  if ! mv -f "$tmp" "$file"; then
    rm -f "$tmp" 2>/dev/null || true
    die "替换文件失败：$file"
  fi
}

env_set() {
  local key="$1" value="$2"
  kv_set "$ENV_FILE" "$key" "$value"
  chmod 600 "$ENV_FILE" 2>/dev/null || true
}

# 缺失的键补上；已有值仅在 override=1（显式参数或由域名推导）时更新。
ensure_env_value() {
  local key="$1" desired="$2" override="$3" current=""
  if ! env_has_key "$ENV_FILE" "$key"; then
    env_append "$key" "$desired"
    return 0
  fi
  if [ "$override" = "1" ]; then
    current="$(read_env_value "$ENV_FILE" "$key")"
    if [ "$current" != "$desired" ]; then
      env_set "$key" "$desired"
    fi
  fi
  return 0
}

# ---------- TOML 读写（native relay.toml，只管理顶层键，保留其他内容） ----------

toml_escape() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

toml_has_key() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 1
  grep -qE "^[[:space:]]*${key}[[:space:]]*=" "$file" 2>/dev/null
}

toml_get_string() {
  local file="$1" key="$2" line val
  [ -f "$file" ] || return 0
  line="$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "$file" 2>/dev/null | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  val="${line#*=}"
  val="${val#"${val%%[![:space:]]*}"}"
  case "$val" in
    \"*)
      val="${val#\"}"
      val="${val%%\"*}"
      ;;
    \'*)
      val="${val#\'}"
      val="${val%%\'*}"
      ;;
    *)
      val="${val%%#*}"
      val="${val%"${val##*[![:space:]]}"}"
      ;;
  esac
  printf '%s' "$val"
}

toml_set_line() {
  local file="$1" key="$2" literal="$3" tmp rc
  [ -f "$file" ] || die "无法更新配置（不存在）：$file"
  # 临时文件放在目标目录内：已存在的 relay.toml 保留权限与属组，新文件继承目录标签。
  tmp="${file}.tmp.$$"
  (
    umask 077
    rc=0
    grep -vE "^[[:space:]]*${key}[[:space:]]*=" "$file" > "$tmp" 2>/dev/null || rc=$?
    if [ "$rc" -gt 1 ]; then
      exit 1
    fi
    if [ -s "$tmp" ] && [ -n "$(tail -c 1 "$tmp" 2>/dev/null || true)" ]; then
      printf '\n' >> "$tmp"
    fi
    printf '%s = %s\n' "$key" "$literal" >> "$tmp"
  ) || {
    rm -f "$tmp" 2>/dev/null || true
    die "更新配置失败：$file"
  }
  chmod 0640 "$tmp" 2>/dev/null || true
  chown "root:$RELAY_GROUP" "$tmp" 2>/dev/null || true
  if ! mv -f "$tmp" "$file"; then
    rm -f "$tmp" 2>/dev/null || true
    die "替换配置失败：$file"
  fi
}

toml_set_string() {
  toml_set_line "$1" "$2" "\"$(toml_escape "$3")\""
}

toml_set_int() {
  toml_set_line "$1" "$2" "$3"
}

# ---------- 系统与预检 ----------

detect_distro() {
  DISTRO_ID="unknown"
  DISTRO_NAME="未知发行版"
  DISTRO_FAMILY="unknown"
  local os_release="$ROOT_PREFIX/etc/os-release"
  if [ -r "$os_release" ]; then
    # shellcheck disable=SC1090
    . "$os_release"
    DISTRO_ID="${ID:-unknown}"
    DISTRO_NAME="${PRETTY_NAME:-${NAME:-$DISTRO_ID}}"
    case "${DISTRO_ID} ${ID_LIKE:-}" in
      *ubuntu*|*debian*) DISTRO_FAMILY="debian" ;;
      *centos*|*rhel*|*rocky*|*almalinux*|*fedora*) DISTRO_FAMILY="rpm" ;;
      *) DISTRO_FAMILY="unknown" ;;
    esac
  fi
  info "系统：$DISTRO_NAME（ID：$DISTRO_ID）"
}

check_ports_common_listing() {
  if ! command -v ss >/dev/null 2>&1; then
    return 1
  fi
  ss -lntup 2>/dev/null || true
  return 0
}

ss_find_lines() {
  local listing="$1" port="$2" proto="$3" suffix=":$2"
  printf '%s\n' "$listing" | awk -v proto="$proto" -v suffix="$suffix" 'NR > 1 && $1 == proto && length($5) >= length(suffix) && substr($5, length($5) - length(suffix) + 1) == suffix { print }'
}

# Docker 模式沿用提示性检查：端口被占用只警告，由后续启动过程决定是否失败。
check_ports_docker() {
  if ! command -v ss >/dev/null 2>&1; then
    warn "未找到 ss（iproute2），跳过端口占用检查。请自行确认 TCP 80、443 与 UDP 7842、3478、3479 未被占用。"
    return 0
  fi
  local listing spec port proto found line
  listing="$(check_ports_common_listing || true)"
  if [ -z "$listing" ]; then
    warn "ss 未返回监听信息，跳过端口占用检查。"
    return 0
  fi
  for spec in 80:tcp 443:tcp 7842:udp 3478:udp 3479:udp; do
    port="${spec%%:*}"
    proto="${spec##*:}"
    found="$(ss_find_lines "$listing" "$port" "$proto")"
    if [ -n "$found" ]; then
      PORT_CONFLICTS=$((PORT_CONFLICTS + 1))
      warn "端口 ${port}/${proto} 已被占用："
      while IFS= read -r line; do
        if [ -n "$line" ]; then
          printf '    %s\n' "$line" >&2
        fi
      done <<< "$found"
    fi
  done
  if [ "$PORT_CONFLICTS" -gt 0 ]; then
    warn "共检测到 ${PORT_CONFLICTS} 个目标端口被占用。若占用者是本脚本此前部署的 relay/Caddy，可忽略并继续；否则请先停止占用进程，否则容器会因端口绑定失败而无法启动。"
  else
    info "端口检查通过：TCP 80、443 与 UDP 7842、3478、3479 当前未被占用。"
  fi
  return 0
}

# native 模式需要独占 80/443 与 relay 的 UDP/TCP 端口：占用者只能是已有的 caddy，
# 或本脚本已安装的 dsh-pocket-relay 服务。
native_port_owner_allowed() {
  local line="$1" port="$2" allow_relay="$3"
  case "$port" in
    80|443)
      if [[ "$line" == *'"caddy"'* ]]; then
        return 0
      fi
      ;;
  esac
  if [ "$allow_relay" -eq 1 ] && [[ "$line" == *'"dsh-pocket-relay"'* ]]; then
    return 0
  fi
  return 1
}

check_ports_native() {
  if ! command -v ss >/dev/null 2>&1; then
    warn "未找到 ss（iproute2），跳过端口占用检查。请自行确认 TCP 80、443、21116、3340 与 UDP 7842、3478、3479 未被占用（尤其是 nginx/apache 等 Web 服务）。"
    return 0
  fi
  local listing spec port proto found line foreign allow_relay=0 conflicts=0
  listing="$(check_ports_common_listing || true)"
  if [ -z "$listing" ]; then
    warn "ss 未返回监听信息，跳过端口占用检查。"
    return 0
  fi
  if [ -f "$NATIVE_UNIT" ]; then
    allow_relay=1
  fi
  for spec in 80:tcp 443:tcp 7842:udp 3478:udp 3479:udp 21116:tcp 3340:tcp; do
    port="${spec%%:*}"
    proto="${spec##*:}"
    found="$(ss_find_lines "$listing" "$port" "$proto")"
    [ -n "$found" ] || continue
    foreign=""
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      if ! native_port_owner_allowed "$line" "$port" "$allow_relay"; then
        foreign="$foreign$line"$'\n'
      fi
    done <<< "$found"
    if [ -n "$foreign" ]; then
      conflicts=$((conflicts + 1))
      warn "端口 ${port}/${proto} 已被其他进程占用："
      while IFS= read -r line; do
        if [ -n "$line" ]; then
          printf '    %s\n' "$line" >&2
        fi
      done <<< "$foreign"
    fi
  done
  if [ "$conflicts" -gt 0 ]; then
    die "native 一键安装需要独占 TCP 80、443（以及 relay 的 21116、3340 与 UDP 7842、3478、3479）。请先停止占用端口的服务（常见为 nginx、apache2、httpd 等 Web 服务）后重新运行；如果这台服务器已有反向代理，请手工配置反代，或改用 Docker 模式：sudo bash \"$SCRIPT_SELF\" --docker --domain <域名>。"
  fi
  info "端口检查通过：TCP 80、443、21116、3340 与 UDP 7842、3478、3479 可用（已有 caddy/本脚本 relay 除外）。"
  return 0
}

fetch_public_ip() {
  local family="$1" url ip
  command -v curl >/dev/null 2>&1 || return 1
  for url in https://api.ipify.org https://ifconfig.me/ip https://icanhazip.com; do
    ip="$(curl "$family" -fsS --connect-timeout 3 --max-time 5 "$url" 2>/dev/null | tr -d '[:space:]' || true)"
    if is_valid_ip "$ip"; then
      printf '%s' "$ip"
      return 0
    fi
  done
  return 1
}

detect_public_ip() {
  local display=""
  if ! command -v curl >/dev/null 2>&1; then
    warn "未找到 curl，跳过公网 IP 探测与 DNS 比对。"
    return 0
  fi
  info "探测本机公网 IP ..."
  PUBLIC_IPV4="$(fetch_public_ip -4 || true)"
  PUBLIC_IPV6="$(fetch_public_ip -6 || true)"
  if [ -n "$PUBLIC_IPV4" ] && [ -n "$PUBLIC_IPV6" ]; then
    display="$PUBLIC_IPV4 / $PUBLIC_IPV6"
  elif [ -n "$PUBLIC_IPV4" ]; then
    display="$PUBLIC_IPV4"
  else
    display="$PUBLIC_IPV6"
  fi
  if [ -n "$display" ]; then
    info "本机公网 IP：$display"
  else
    warn "未能通过公网回显服务获取本机公网 IP（可能无外网或回显服务不可达），将跳过 DNS 比对。"
  fi
  return 0
}

ask_domain() {
  local default_domain="$1" input="" prompt=""
  if [ -n "$PUBLIC_IPV4" ]; then
    printf '\n本机公网 IP：%s\n' "$PUBLIC_IPV4"
    printf '如果还没有自己的域名，可临时使用：%s.sslip.io\n' "$PUBLIC_IPV4"
    cat <<'EOF'
说明：sslip.io 是第三方公共 DNS 服务，会把域名中的 IP 解析到该地址，适合临时试用；
      它要求服务器有公网 IPv4，服务可用性不受本项目控制，且 Let's Encrypt 对证书签发有频率限制
      （同一注册域名每周最多 50 张证书、同一组主机名每周最多 5 张重复证书、验证失败每小时每主机名最多 5 次）。
      正式使用请换成自有域名并配置 A 记录。
EOF
  elif [ -n "$PUBLIC_IPV6" ]; then
    printf '\n本机公网 IP：%s（IPv6）。sslip.io 的 IPv6 域名需要特殊格式，建议直接使用自有域名。\n' "$PUBLIC_IPV6"
  else
    printf '\n未能自动获取本机公网 IP；请确认服务器有公网 IP，并使用自有域名或 公网IPv4.sslip.io。\n'
  fi
  printf '\n'
  while true; do
    if [ -n "$default_domain" ]; then
      prompt="请输入中继域名（直接回车沿用 ${default_domain}）："
    else
      prompt="请输入中继域名（例如 relay.example.com）："
    fi
    printf '%s' "$prompt"
    if ! IFS= read -r input; then
      printf '\n'
      if [ -n "$default_domain" ]; then
        input="$default_domain"
      else
        die "未读取到域名输入，已取消安装。"
      fi
    fi
    input="$(normalize_domain "$input")"
    if [ -z "$input" ] && [ -n "$default_domain" ]; then
      input="$default_domain"
    fi
    if [ -z "$input" ]; then
      printf '域名不能为空，请重新输入。\n' >&2
      continue
    fi
    if ! is_valid_domain "$input"; then
      printf '域名格式不正确：%s。请输入形如 relay.example.com 的域名（不含 http://、端口或路径）。\n' "$input" >&2
      continue
    fi
    PROMPT_RESULT="$input"
    return 0
  done
}

resolve_domain() {
  local domain="$1" out=""
  if command -v getent >/dev/null 2>&1; then
    out="$(getent ahosts "$domain" 2>/dev/null | awk '{ print $1 }' | sort -u || true)"
  fi
  if [ -z "$out" ] && command -v dig >/dev/null 2>&1; then
    out="$({ dig +short +time=3 +tries=1 A "$domain" 2>/dev/null || true; dig +short +time=3 +tries=1 AAAA "$domain" 2>/dev/null || true; } | grep -E '^[0-9a-fA-F:.]+$' | sort -u || true)"
  fi
  if [ -z "$out" ] && command -v nslookup >/dev/null 2>&1; then
    out="$(nslookup "$domain" 2>/dev/null | awk '/^Address: / { print $2 }' | grep -E '^[0-9a-fA-F:.]+$' | sort -u || true)"
  fi
  if [ -z "$out" ] && command -v host >/dev/null 2>&1; then
    out="$(host "$domain" 2>/dev/null | awk '/has address/ { print $4 } /has IPv6 address/ { print $5 }' | sort -u || true)"
  fi
  printf '%s\n' "$out" | awk 'NF && !seen[$0]++'
}

check_dns() {
  local domain="$1" resolved ip matched=0 list=""
  resolved="$(resolve_domain "$domain")"
  RESOLVED_IPS="$resolved"
  if [ -z "$resolved" ]; then
    DNS_STATUS="unresolved"
    warn "域名 $domain 当前无法解析。请先在 DNS 服务商处添加指向本机公网 IP 的 A 记录（IPv6 用 AAAA 记录），等待生效。"
    return 0
  fi
  list="$(printf '%s\n' "$resolved" | tr '\n' ' ')"
  info "域名 $domain 解析到：$list"
  if [ -z "$PUBLIC_IPV4" ] && [ -z "$PUBLIC_IPV6" ]; then
    DNS_STATUS="unknown"
    warn "无法获取本机公网 IP，跳过 DNS 解析结果比对；请自行确认 $domain 指向本机公网 IP。"
    return 0
  fi
  for ip in $resolved; do
    if [ -n "$PUBLIC_IPV4" ] && [ "$ip" = "$PUBLIC_IPV4" ]; then
      matched=1
      break
    fi
    if [ -n "$PUBLIC_IPV6" ] && [ "$ip" = "$PUBLIC_IPV6" ]; then
      matched=1
      break
    fi
  done
  if [ "$matched" -eq 1 ]; then
    DNS_STATUS="ok"
    info "DNS 校验通过：$domain 指向本机公网 IP。"
  else
    DNS_STATUS="mismatch"
    warn "域名解析结果与本机公网 IP 不一致（解析：${list}；本机：${PUBLIC_IPV4:-无 IPv4} ${PUBLIC_IPV6:-无 IPv6}）。"
    warn "请确认 A/AAAA 记录指向本机公网 IP；若服务器位于 CDN、云负载均衡或 NAT 后面，回显 IP 可能不是入站 IP，请以实际入站地址为准。"
    warn "在 DNS 修正前，Caddy 无法完成 ACME 校验，HTTPS 证书将签发失败。"
  fi
  return 0
}

# ---------- 下载与校验 ----------

http_get() {
  local url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 10 --max-time 30 -H 'Accept: application/vnd.github+json' "$url" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 30 -O - "$url" 2>/dev/null
  else
    return 1
  fi
}

download_to() {
  local url="$1" dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 10 --max-time 300 "$url" -o "$dest" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 60 -O "$dest" "$url" 2>/dev/null
  else
    return 1
  fi
}

sha256_file() {
  local path="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$path" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$path" | awk '{ print $1 }'
  else
    return 1
  fi
}

# 运行二进制读取版本号（clap 的 --version 输出形如 "dsh-pocket-relay 0.2.0"）。
get_binary_version() {
  local path="$1" out=""
  [ -f "$path" ] || return 0
  out="$("$path" --version 2>/dev/null | head -n 1 || true)"
  out="$(printf '%s' "$out" | tr -d '\r' | awk '{ print $NF }')"
  out="${out#v}"
  if is_valid_version "$out"; then
    printf '%s' "$out"
  fi
  return 0
}

# 从 admin manifest 中选出本机 Linux 架构对应的 relay 二进制；失败时返回非 0 让调用方回退。
# 只解析版本、下载地址与 sha256，不依赖 python3/jq；输入可能是压缩或缩进 JSON。
resolve_from_manifest() {
  local manifest_url json parsed line key value
  manifest_url="${DSH_POCKET_INSTALL_MANIFEST_URL:-$DEFAULT_MANIFEST_URL}"
  if [ -z "$manifest_url" ]; then
    return 1
  fi
  info "查询 admin manifest：$manifest_url"
  if ! json="$(http_get "$manifest_url")" || [ -z "$json" ]; then
    warn "无法读取 admin manifest，回退 GitHub releases/latest。"
    return 1
  fi
  printf '%s\n' "$json" > "$WORK_DIR/manifest.json"
  parsed="$(awk -v arch="$RELAY_ARCH" '
    function handle_value(txt,    p) {
      if (ctype[depth] == "a") return
      if (wantkey[depth]) {
        curkey = txt
        wantkey[depth] = 0
        return
      }
      p = prefix[depth] "." curkey
      if (p == ".version") {
        top_version = txt
      } else if (p == ".artifacts.platform") {
        n++
        a_platform[n] = txt
      } else if (n > 0) {
        if (p == ".artifacts.arch") a_arch[n] = txt
        else if (p == ".artifacts.kind") a_kind[n] = txt
        else if (p == ".artifacts.version") a_version[n] = txt
        else if (p == ".artifacts.url") a_url[n] = txt
        else if (p == ".artifacts.fallbackUrl") a_fallback[n] = txt
        else if (p == ".artifacts.sha256") a_sha256[n] = txt
      }
      wantkey[depth] = 1
    }
    BEGIN { RS = "^$"; depth = 0; prefix[0] = ""; ctype[0] = "o"; wantkey[0] = 1 }
    {
      json = $0
      len = length(json)
      for (i = 1; i <= len; i++) {
        c = substr(json, i, 1)
        if (in_str) {
          if (escaped) { buf = buf c; escaped = 0 }
          else if (c == "\\") { escaped = 1 }
          else if (c == "\"") { in_str = 0; handle_value(buf) }
          else { buf = buf c }
        } else if (c == "\"") {
          in_str = 1
          buf = ""
        } else if (c == "{") {
          depth++
          ctype[depth] = "o"
          prefix[depth] = (depth == 1 ? "" : (ctype[depth - 1] == "o" ? prefix[depth - 1] "." curkey : prefix[depth - 1]))
          wantkey[depth] = 1
          if (ctype[depth - 1] == "o") wantkey[depth - 1] = 1
        } else if (c == "[") {
          depth++
          ctype[depth] = "a"
          prefix[depth] = (depth == 1 ? "" : (ctype[depth - 1] == "o" ? prefix[depth - 1] "." curkey : prefix[depth - 1]))
          wantkey[depth] = 0
          if (ctype[depth - 1] == "o") wantkey[depth - 1] = 1
        } else if (c == "," || c == "}" || c == "]") {
          if (ctype[depth] == "o") wantkey[depth] = 1
          if (c == "}" || c == "]") depth--
        }
      }
    }
    END {
      expected = "dsh-pocket-relay-linux-" arch
      for (i = 1; i <= n; i++) {
        if (a_platform[i] != "linux" || a_arch[i] != arch) continue
        url = a_url[i]
        if (url == "") url = a_fallback[i]
        if (index(a_url[i], expected) == 0 && index(a_fallback[i], expected) == 0) continue
        sha = a_sha256[i]
        ver = a_version[i]
        if (ver == "") ver = top_version
        if (url == "" || sha == "" || ver == "") exit 1
        printf "VERSION=%s\nURL=%s\nSHA256=%s\n", ver, url, sha
        exit 0
      }
      exit 1
    }
  ' "$WORK_DIR/manifest.json" 2>/dev/null)" || {
    warn "admin manifest 中没有当前架构（linux-$RELAY_ARCH）的 relay 二进制，回退 GitHub releases/latest。"
    return 1
  }
  TARGET_VERSION=""
  MANIFEST_ARTIFACT_URL=""
  MANIFEST_ARTIFACT_SHA256=""
  while IFS= read -r line; do
    key="${line%%=*}"
    value="${line#*=}"
    case "$key" in
      VERSION) TARGET_VERSION="$value" ;;
      URL) MANIFEST_ARTIFACT_URL="$value" ;;
      SHA256) MANIFEST_ARTIFACT_SHA256="$value" ;;
    esac
  done <<< "$parsed"
  TARGET_VERSION="${TARGET_VERSION#v}"
  if ! is_valid_version "$TARGET_VERSION" \
    || [[ "$MANIFEST_ARTIFACT_URL" != http://* && "$MANIFEST_ARTIFACT_URL" != https://* ]] \
    || [[ ! "$MANIFEST_ARTIFACT_SHA256" =~ ^[0-9a-fA-F]{64}$ ]]; then
    warn "admin manifest 的版本、下载地址或 sha256 无效，回退 GitHub releases/latest。"
    TARGET_VERSION=""
    MANIFEST_ARTIFACT_URL=""
    MANIFEST_ARTIFACT_SHA256=""
    return 1
  fi
  # 下载地址带查询串时去掉参数，避免下载文件名包含非法字符。
  MANIFEST_ARTIFACT_NAME="${MANIFEST_ARTIFACT_URL%%\?*}"
  MANIFEST_ARTIFACT_NAME="${MANIFEST_ARTIFACT_NAME##*/}"
  info "从 admin manifest 选中 relay 版本：v$TARGET_VERSION"
  return 0
}

resolve_from_github_latest() {
  local api json tag
  api="${DSH_POCKET_INSTALL_API_BASE:-$DEFAULT_API_BASE}"
  while [ "${api%/}" != "$api" ]; do
    api="${api%/}"
  done
  info "查询最新 relay 版本：$api"
  if ! json="$(http_get "$api")"; then
    die "无法获取最新 relay 版本（请求 $api 失败，可能是网络不可达或 GitHub API 限流）。请稍后重试，或改用 --version <X.Y.Z> / --binary <路径> / 配置 DSH_POCKET_INSTALL_MANIFEST_URL。"
  fi
  if [ -z "$json" ]; then
    die "GitHub API 返回为空（$api）。可改用 --version <X.Y.Z> / --binary <路径>。"
  fi
  tag="$(printf '%s' "$json" | tr '\n' ' ' | grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/' || true)"
  if [ -z "$tag" ]; then
    die "无法从 GitHub API 响应中解析最新版本 tag_name（$api）。可改用 --version <X.Y.Z> 指定版本。"
  fi
  tag="${tag#v}"
  if ! is_valid_version "$tag"; then
    die "最新版本的 tag 无效：$tag。可改用 --version <X.Y.Z> 指定版本。"
  fi
  TARGET_VERSION="$tag"
  info "最新 relay 版本：v$TARGET_VERSION"
  return 0
}

resolve_target_version() {
  TARGET_VERSION=""
  MANIFEST_ARTIFACT_URL=""
  MANIFEST_ARTIFACT_SHA256=""
  MANIFEST_ARTIFACT_NAME=""
  if [ "$BINARY_SET" -eq 1 ]; then
    return 0
  fi
  if [ "$VERSION_SET" -eq 1 ]; then
    local v="${VERSION_FLAG#v}"
    if ! is_valid_version "$v"; then
      die "--version 格式不正确：$VERSION_FLAG（应为 X.Y.Z，例如 0.2.0）。"
    fi
    TARGET_VERSION="$v"
    return 0
  fi
  if resolve_from_manifest; then
    return 0
  fi
  resolve_from_github_latest
}

# 下载 relay 资产与 SHA256SUMS，校验通过后把可执行文件放到 $WORK_DIR/dsh-pocket-relay。
# 校验失败时直接退出；此时尚未写入任何系统文件。
prepare_relay_binary() {
  local stage="$WORK_DIR/dsh-pocket-relay"
  if [ "$BINARY_SET" -eq 1 ]; then
    local src="$BINARY_FLAG"
    [ -f "$src" ] || die "--binary 指定的文件不存在或不是普通文件：$src"
    [ -r "$src" ] || die "--binary 指定的文件不可读：$src"
    cp "$src" "$stage" || die "复制 --binary 指定的文件失败：$src"
    chmod 0755 "$stage" 2>/dev/null || true
    TARGET_VERSION="$(get_binary_version "$stage" || true)"
    if [ -z "$TARGET_VERSION" ]; then
      warn "无法执行 --binary 文件读取版本号（可能是架构不匹配或不是可执行文件）；将按本地构建处理（遥测 image_tag 记为 native-local）。"
    fi
    return 0
  fi
  local base asset sums_url expected actual url
  [ -n "$TARGET_VERSION" ] || die "内部错误：尚未解析目标版本。"
  if [ -n "$MANIFEST_ARTIFACT_URL" ]; then
    asset="$MANIFEST_ARTIFACT_NAME"
    url="$MANIFEST_ARTIFACT_URL"
    expected="$MANIFEST_ARTIFACT_SHA256"
    [ -n "$asset" ] || die "内部错误：manifest 产物缺少文件名。"
    info "下载 relay v$TARGET_VERSION：$url"
    if ! download_to "$url" "$WORK_DIR/$asset"; then
      die "下载 relay 二进制失败：$url。请检查网络、admin manifest 或 DSH_POCKET_INSTALL_MANIFEST_URL，也可使用 --binary 离线安装。"
    fi
    [ -s "$WORK_DIR/$asset" ] || die "下载的 relay 二进制为空，已中止安装，未写入系统。"
    if ! actual="$(sha256_file "$WORK_DIR/$asset")"; then
      die "找不到 sha256sum 或 shasum，无法校验下载的二进制，已中止安装，未写入系统。"
    fi
    actual="$(printf '%s' "$actual" | tr 'A-F' 'a-f')"
    expected="$(printf '%s' "$expected" | tr 'A-F' 'a-f')"
    if [ "$actual" != "$expected" ]; then
      die "SHA-256 校验失败：$asset（manifest 期望 $expected，实际 $actual）。已中止安装，未写入系统。"
    fi
    info "SHA-256 校验通过（来自 admin manifest）。"
    cp "$WORK_DIR/$asset" "$stage" || die "准备 relay 二进制失败。"
    chmod 0755 "$stage" 2>/dev/null || true
    return 0
  fi
  base="${DSH_POCKET_INSTALL_RELEASE_BASE:-$DEFAULT_RELEASE_BASE}"
  base="${base//\{version\}/$TARGET_VERSION}"
  while [ "${base%/}" != "$base" ]; do
    base="${base%/}"
  done
  asset="dsh-pocket-relay-linux-${RELAY_ARCH}"
  sums_url="$base/SHA256SUMS"
  info "下载 relay v$TARGET_VERSION：$base/$asset"
  if ! download_to "$base/$asset" "$WORK_DIR/$asset"; then
    die "下载 relay 二进制失败：$base/$asset。请检查网络、版本号与 DSH_POCKET_INSTALL_RELEASE_BASE，也可使用 --binary 离线安装。"
  fi
  info "下载校验文件：$sums_url"
  if ! download_to "$sums_url" "$WORK_DIR/SHA256SUMS"; then
    die "下载 SHA256SUMS 失败：$sums_url。无法校验二进制，已中止安装，未写入系统。"
  fi
  [ -s "$WORK_DIR/$asset" ] || die "下载的 relay 二进制为空，已中止安装，未写入系统。"
  expected="$(awk -v name="$asset" 'length($1) == 64 && $1 ~ /^[0-9a-fA-F]+$/ { f = $2; sub(/^\*/, "", f); if (f == name) { print tolower($1); exit } }' "$WORK_DIR/SHA256SUMS" || true)"
  if [ -z "$expected" ]; then
    die "SHA256SUMS 中没有 $asset 的校验值，拒绝安装（未校验的二进制不会写入系统）。"
  fi
  if ! actual="$(sha256_file "$WORK_DIR/$asset")"; then
    die "找不到 sha256sum 或 shasum，无法校验下载的二进制，已中止安装，未写入系统。"
  fi
  actual="$(printf '%s' "$actual" | tr 'A-F' 'a-f')"
  if [ "$actual" != "$expected" ]; then
    die "SHA-256 校验失败：$asset（期望 $expected，实际 $actual）。已中止安装，未写入系统。"
  fi
  info "SHA-256 校验通过。"
  cp "$WORK_DIR/$asset" "$stage" || die "准备 relay 二进制失败。"
  chmod 0755 "$stage" 2>/dev/null || true
  return 0
}

# ---------- Docker 模式 ----------

print_docker_hints() {
  cat <<'EOF'
未检测到可用的 Docker 或 Docker Compose v2。可按对应发行版手动安装：

  Ubuntu / Debian：
    curl -fsSL https://get.docker.com -o get-docker.sh
    sudo sh get-docker.sh
    sudo systemctl enable --now docker
    # 仅缺 Compose 插件时也可尝试：sudo apt-get install -y docker-compose-plugin

  CentOS Stream / Rocky Linux：
    curl -fsSL https://get.docker.com -o get-docker.sh
    sudo sh get-docker.sh
    sudo systemctl enable --now docker
    # 仅缺 Compose 插件时：sudo dnf install -y docker-compose-plugin

  Fedora：
    curl -fsSL https://get.docker.com -o get-docker.sh
    sudo sh get-docker.sh
    sudo systemctl enable --now docker
    # 仅缺 Compose 插件时：sudo dnf install -y docker-compose-plugin

  其他发行版参考：https://docs.docker.com/engine/install/
  get.docker.com 是 Docker 官方安装脚本，会安装 Docker Engine 与 docker compose 插件。
  如果不想安装 Docker，请去掉 --docker / --mode docker，使用默认的 native 模式。
EOF
}

install_docker_official() {
  local script
  if ! command -v curl >/dev/null 2>&1; then
    die "缺少 curl，无法自动安装 Docker；请按上面的命令手动安装。"
  fi
  script="$WORK_DIR/get-docker.sh"
  info "下载 Docker 官方安装脚本：https://get.docker.com ..."
  if ! curl -fsSL --connect-timeout 15 --max-time 120 https://get.docker.com -o "$script"; then
    die "下载 Docker 安装脚本失败；请检查网络后手动安装，或重试本脚本。"
  fi
  info "执行 Docker 官方安装脚本（可能需要几分钟）..."
  if ! sh "$script"; then
    die "Docker 安装脚本执行失败；请根据上面的输出排查，或参考 https://docs.docker.com/engine/install/ 手动安装。"
  fi
  if command -v systemctl >/dev/null 2>&1; then
    if ! systemctl enable --now docker >/dev/null 2>&1; then
      warn "未能自动启用 docker 服务，请手动执行：sudo systemctl enable --now docker"
    fi
  fi
}

ensure_docker() {
  local need_install=0
  if ! command -v docker >/dev/null 2>&1; then
    need_install=1
  elif ! docker compose version >/dev/null 2>&1; then
    need_install=1
  fi
  if [ "$need_install" -eq 1 ]; then
    warn "缺少 Docker 或 Docker Compose v2。"
    print_docker_hints
    if [ "$INTERACTIVE" -ne 1 ]; then
      die "非交互模式不会自动安装 Docker；请先按上面的命令安装 Docker 与 Compose v2 后重试，或去掉 --docker 使用不需要 Docker 的 native 模式。"
    fi
    local answer=""
    printf '是否现在自动执行 Docker 官方安装脚本（get.docker.com）？[y/N] '
    if ! IFS= read -r answer; then
      answer=""
    fi
    case "$answer" in
      y|Y|yes|YES)
        install_docker_official
        ;;
      *)
        die "已取消。请手动安装 Docker 与 Compose v2 后重新运行本脚本，或去掉 --docker 使用 native 模式。"
        ;;
    esac
    if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
      die "Docker 仍未安装成功（需要 docker 命令与 docker compose v2 插件）。请手动安装后重试。"
    fi
  fi

  if ! docker info >/dev/null 2>&1; then
    info "Docker 守护进程未运行或不可访问，尝试启动 docker 服务 ..."
    if command -v systemctl >/dev/null 2>&1; then
      systemctl start docker >/dev/null 2>&1 || true
    fi
    if ! docker info >/dev/null 2>&1; then
      die "无法连接 Docker 守护进程。请执行 sudo systemctl start docker 后重试；如仍失败请检查 docker 服务状态。"
    fi
  fi
  info "Docker 与 Docker Compose v2 可用。"
}

write_fresh_env_file() {
  local url="$1"
  (
    umask 077
    {
      printf '%s\n' "# DSH Pocket Relay 部署配置（由 install.sh 生成，权限 600）。"
      printf '%s\n' "# 修改后重新运行安装脚本生效；--upgrade 只更新镜像，不改写本文件。"
      printf 'DSH_POCKET_RELAY_DOMAIN=%s\n' "$EFFECTIVE_DOMAIN"
      printf 'PUBLIC_RELAY_URL=%s\n' "$url"
      printf 'DSH_POCKET_RELAY_IMAGE_TAG=%s\n' "$EFFECTIVE_TAG"
      printf 'DSH_POCKET_RELAY_ACME_EMAIL=%s\n' "$EFFECTIVE_EMAIL"
      printf 'DSH_POCKET_RELAY_ANALYTICS=%s\n' "$EFFECTIVE_ANALYTICS"
      printf 'DSH_POCKET_RELAY_ANALYTICS_ENDPOINT=%s\n' "$EFFECTIVE_ENDPOINT"
      printf 'DSH_POCKET_RELAY_ANALYTICS_TOKEN=%s\n' "$EFFECTIVE_TOKEN"
      printf 'DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS=%s\n' "$EFFECTIVE_INTERVAL"
      printf '%s\n' "# 可选：Caddy 在容器网络中的固定地址与网段（与宿主机已有网段冲突时再修改）。"
      printf '%s\n' "# DSH_POCKET_RELAY_CADDY_IP=172.30.250.2"
      printf '%s\n' "# DSH_POCKET_RELAY_PROXY_SUBNET=172.30.250.0/24"
    } > "$ENV_FILE"
  )
  chmod 600 "$ENV_FILE" 2>/dev/null || true
}

configure_env() {
  local existing_domain_raw="" existing_domain="" existing_email="" existing_tag=""
  local existing_analytics="" existing_endpoint="" existing_url=""
  local existing_token="" existing_interval=""
  local existing_domain_valid=1
  local domain_changed=0 url_override=0 domain_override=0
  local tag_override=0 email_override=0 analytics_override=0 endpoint_override=0
  local token_override=0 interval_override=0

  existing_domain_raw="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_DOMAIN)"
  existing_domain="$(normalize_domain "$existing_domain_raw")"
  existing_email="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_ACME_EMAIL)"
  existing_tag="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_IMAGE_TAG)"
  existing_analytics="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_ANALYTICS)"
  existing_endpoint="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_ANALYTICS_ENDPOINT)"
  existing_token="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_ANALYTICS_TOKEN)"
  existing_interval="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS)"
  existing_url="$(read_env_value "$ENV_FILE" PUBLIC_RELAY_URL)"

  if [ -n "$existing_domain_raw" ] && ! is_valid_domain "$existing_domain"; then
    existing_domain_valid=0
  fi

  # 域名：显式 --domain 优先；否则沿用 .env，没有 .env 时交互询问。
  if [ "$DOMAIN_SET" -eq 1 ]; then
    EFFECTIVE_DOMAIN="$(normalize_domain "$DOMAIN_FLAG")"
    if ! is_valid_domain "$EFFECTIVE_DOMAIN"; then
      die "--domain 格式不正确：$DOMAIN_FLAG（应形如 relay.example.com，不含协议、端口或路径）。"
    fi
    domain_override=1
  else
    if [ -n "$existing_domain_raw" ] && [ "$existing_domain_valid" -eq 0 ]; then
      warn "现有 .env 中的 DSH_POCKET_RELAY_DOMAIN 无效：$existing_domain_raw"
    fi
    if [ "$INTERACTIVE" -eq 1 ]; then
      if [ "$existing_domain_valid" -eq 1 ]; then
        PROMPT_RESULT="$existing_domain"
      else
        PROMPT_RESULT=""
      fi
      ask_domain "$PROMPT_RESULT"
      EFFECTIVE_DOMAIN="$PROMPT_RESULT"
    else
      if [ -z "$existing_domain_raw" ]; then
        die "缺少 --domain，且当前为非交互模式。请使用：sudo bash install.sh --domain relay.example.com"
      fi
      if [ "$existing_domain_valid" -ne 1 ]; then
        die "现有 .env 中的 DSH_POCKET_RELAY_DOMAIN 无效：$existing_domain_raw。请先修正该文件，或使用 --domain 指定有效域名后重试。"
      fi
      EFFECTIVE_DOMAIN="$existing_domain"
    fi
  fi
  if [ "$EFFECTIVE_DOMAIN" != "$existing_domain_raw" ]; then
    domain_changed=1
    domain_override=1
  fi

  if [ "$EMAIL_SET" -eq 1 ]; then
    EFFECTIVE_EMAIL="$(printf '%s' "$EMAIL_FLAG" | tr -d '[:space:]')"
    if [ -n "$EFFECTIVE_EMAIL" ] && ! is_valid_email "$EFFECTIVE_EMAIL"; then
      die "--email 格式不正确：$EMAIL_FLAG"
    fi
    email_override=1
  else
    EFFECTIVE_EMAIL="$existing_email"
    if [ -n "$EFFECTIVE_EMAIL" ] && ! is_valid_email "$EFFECTIVE_EMAIL"; then
      die "现有 .env 中的 DSH_POCKET_RELAY_ACME_EMAIL 格式不正确：$existing_email。请修正该文件，或使用 --email 覆盖。"
    fi
  fi

  if [ "$TAG_SET" -eq 1 ]; then
    EFFECTIVE_TAG="$TAG_FLAG"
    if ! is_valid_image_tag "$EFFECTIVE_TAG"; then
      die "--image-tag 格式不正确：$TAG_FLAG（只允许字母、数字、下划线、点和横线，且不能以点或横线开头）。"
    fi
    tag_override=1
  elif [ -n "$existing_tag" ]; then
    EFFECTIVE_TAG="$existing_tag"
    if ! is_valid_image_tag "$EFFECTIVE_TAG"; then
      die "现有 .env 中的 DSH_POCKET_RELAY_IMAGE_TAG 格式不正确：$existing_tag。请修正该文件，或使用 --image-tag 覆盖。"
    fi
  else
    EFFECTIVE_TAG="$DEFAULT_IMAGE_TAG"
  fi

  existing_analytics="$(printf '%s' "$existing_analytics" | tr '[:upper:]' '[:lower:]')"
  if [ "$ENABLE_ANALYTICS" -eq 1 ]; then
    EFFECTIVE_ANALYTICS="on"
    analytics_override=1
  elif [ -n "$existing_analytics" ]; then
    EFFECTIVE_ANALYTICS="$existing_analytics"
    case "$EFFECTIVE_ANALYTICS" in
      on|off) ;;
      *) warn "现有 .env 中的 DSH_POCKET_RELAY_ANALYTICS 不是 on/off（当前：$existing_analytics），将保留原值。" ;;
    esac
  else
    EFFECTIVE_ANALYTICS="off"
  fi

  if [ "$ENDPOINT_SET" -eq 1 ]; then
    EFFECTIVE_ENDPOINT="$ENDPOINT_FLAG"
    endpoint_override=1
  elif [ -n "$ENDPOINT_ENV" ]; then
    EFFECTIVE_ENDPOINT="$ENDPOINT_ENV"
    endpoint_override=1
  else
    EFFECTIVE_ENDPOINT="$existing_endpoint"
  fi
  if [ -n "$EFFECTIVE_ENDPOINT" ] && ! is_valid_endpoint "$EFFECTIVE_ENDPOINT"; then
    die "遥测上报地址格式不正确：$EFFECTIVE_ENDPOINT（需以 http:// 或 https:// 开头，且不能包含空白字符）。"
  fi

  if [ "$TOKEN_SET" -eq 1 ]; then
    EFFECTIVE_TOKEN="$TOKEN_FLAG"
    token_override=1
  elif [ -n "$TOKEN_ENV" ]; then
    EFFECTIVE_TOKEN="$TOKEN_ENV"
    token_override=1
  else
    EFFECTIVE_TOKEN="$existing_token"
  fi
  if [ -n "$EFFECTIVE_TOKEN" ] && ! is_valid_analytics_token "$EFFECTIVE_TOKEN"; then
    die "遥测上报令牌格式不正确（只允许字母、数字与 . _ ~ + / = -，不能包含空白字符）。"
  fi

  if [ "$INTERVAL_SET" -eq 1 ]; then
    EFFECTIVE_INTERVAL="$INTERVAL_FLAG"
    interval_override=1
  elif [ -n "$INTERVAL_ENV" ]; then
    EFFECTIVE_INTERVAL="$INTERVAL_ENV"
    interval_override=1
  else
    EFFECTIVE_INTERVAL="$existing_interval"
  fi
  if [ -n "$EFFECTIVE_INTERVAL" ] && ! is_valid_interval_secs "$EFFECTIVE_INTERVAL"; then
    die "遥测上报间隔格式不正确：$EFFECTIVE_INTERVAL（应为不小于 30 的整数秒，例如 900；留空由 relay 使用默认值 900）。"
  fi

  if [ -z "$existing_url" ] || [ "$domain_changed" -eq 1 ]; then
    EFFECTIVE_URL="https://${EFFECTIVE_DOMAIN}"
    url_override=1
  else
    EFFECTIVE_URL="$existing_url"
  fi

  if [ ! -f "$ENV_FILE" ]; then
    write_fresh_env_file "$EFFECTIVE_URL"
    info "已生成配置文件：$ENV_FILE（权限 600）"
  else
    ensure_env_value "DSH_POCKET_RELAY_DOMAIN" "$EFFECTIVE_DOMAIN" "$domain_override"
    ensure_env_value "PUBLIC_RELAY_URL" "$EFFECTIVE_URL" "$url_override"
    ensure_env_value "DSH_POCKET_RELAY_IMAGE_TAG" "$EFFECTIVE_TAG" "$tag_override"
    ensure_env_value "DSH_POCKET_RELAY_ACME_EMAIL" "$EFFECTIVE_EMAIL" "$email_override"
    ensure_env_value "DSH_POCKET_RELAY_ANALYTICS" "$EFFECTIVE_ANALYTICS" "$analytics_override"
    ensure_env_value "DSH_POCKET_RELAY_ANALYTICS_ENDPOINT" "$EFFECTIVE_ENDPOINT" "$endpoint_override"
    ensure_env_value "DSH_POCKET_RELAY_ANALYTICS_TOKEN" "$EFFECTIVE_TOKEN" "$token_override"
    ensure_env_value "DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS" "$EFFECTIVE_INTERVAL" "$interval_override"
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    info "已更新配置文件：$ENV_FILE（保留已有值，仅补充缺失项或应用本次显式参数；权限 600）"
  fi

  info "配置摘要：域名=${EFFECTIVE_DOMAIN}，公网 URL=${EFFECTIVE_URL}，镜像标签=${EFFECTIVE_TAG}"
  if [ "$EFFECTIVE_ANALYTICS" = "on" ]; then
    if [ -n "$EFFECTIVE_ENDPOINT" ]; then
      info "配置摘要：遥测已开启，上报地址=${EFFECTIVE_ENDPOINT}"
    else
      info "配置摘要：遥测已开启"
    fi
  else
    info "配置摘要：遥测关闭（默认）"
  fi
  if [ -n "$EFFECTIVE_INTERVAL" ]; then
    info "配置摘要：遥测上报间隔=${EFFECTIVE_INTERVAL} 秒"
  fi
  if [ -n "$EFFECTIVE_EMAIL" ]; then
    info "配置摘要：证书邮箱=${EFFECTIVE_EMAIL}"
  fi
}

write_embedded_compose() {
  cat > "$COMPOSE_FILE" <<'COMPOSE_EMBED_EOF'
# DSH Pocket Relay 一键部署编排：relay + Caddy 自动 HTTPS（Docker 模式）。
# 由 dsh-pocket-relay/install/install.sh 管理；升级请执行 install.sh --upgrade --mode docker。
name: dsh-pocket-relay

services:
  dsh-pocket-relay:
      image: ghcr.io/Haken-Zeppo/dsh-pocket-relay:${DSH_POCKET_RELAY_IMAGE_TAG:-latest}
    restart: unless-stopped
    stop_grace_period: 20s
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    environment:
      # 对外通告的中继地址；必须与域名一致，客户端据此连接。
      DSH_POCKET_RELAY_PUBLIC_RELAY_URL: "${PUBLIC_RELAY_URL:?请在 .env 中设置 PUBLIC_RELAY_URL}"
      # 只信任 Caddy 容器地址发来的 X-Forwarded-* 头。
      DSH_POCKET_RELAY_TRUSTED_PROXIES: "${DSH_POCKET_RELAY_CADDY_IP:-172.30.250.2}/32"
      DSH_POCKET_RELAY_ANALYTICS: "${DSH_POCKET_RELAY_ANALYTICS:-off}"
      DSH_POCKET_RELAY_ANALYTICS_ENDPOINT: "${DSH_POCKET_RELAY_ANALYTICS_ENDPOINT:-}"
      DSH_POCKET_RELAY_ANALYTICS_TOKEN: "${DSH_POCKET_RELAY_ANALYTICS_TOKEN:-}"
      DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS: "${DSH_POCKET_RELAY_ANALYTICS_INTERVAL_SECS:-}"
      # 供 relay 上报当前部署的镜像标签；与上方 image 的 tag 一致。
      DSH_POCKET_RELAY_IMAGE_TAG: "${DSH_POCKET_RELAY_IMAGE_TAG:-latest}"
    ports:
      # HTTP API 只绑定宿主机回环，由 Caddy 对外提供 HTTPS。
      - "127.0.0.1:21116:21116/tcp"
      # QAD 与 STUN 由客户端直连宿主机，无法经过 HTTP 反向代理。
      - "7842:7842/udp"
      - "3478:3478/udp"
      - "3479:3479/udp"
    volumes:
      - relay_data:/data
    networks:
      - proxy
    healthcheck:
      # 复用镜像内二进制自带的健康探针；镜像里没有 curl/wget。
      test: ["CMD", "/usr/local/bin/dsh-pocket-relay", "--healthcheck", "--bind", "127.0.0.1:21116"]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 15s

  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    security_opt:
      - no-new-privileges:true
    depends_on:
      dsh-pocket-relay:
        condition: service_healthy
    environment:
      DSH_POCKET_RELAY_DOMAIN: "${DSH_POCKET_RELAY_DOMAIN:?请在 .env 中设置 DSH_POCKET_RELAY_DOMAIN}"
    ports:
      - "80:80/tcp"
      - "443:443/tcp"
      # HTTP/3；不使用 HTTP/3 时可在安全组保持关闭。
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    networks:
      proxy:
        ipv4_address: "${DSH_POCKET_RELAY_CADDY_IP:-172.30.250.2}"

networks:
  proxy:
    ipam:
      config:
        - subnet: "${DSH_POCKET_RELAY_PROXY_SUBNET:-172.30.250.0/24}"

volumes:
  relay_data:
  caddy_data:
  caddy_config:
COMPOSE_EMBED_EOF
  chmod 644 "$COMPOSE_FILE" 2>/dev/null || true
}

fetch_compose() {
  local raw_base url tmp
  raw_base="${DSH_POCKET_INSTALL_RAW_BASE:-$DEFAULT_RAW_BASE}"
  while [ "${raw_base%/}" != "$raw_base" ]; do
    raw_base="${raw_base%/}"
  done
  if [ -z "$raw_base" ]; then
    raw_base="$DEFAULT_RAW_BASE"
  fi
  url="${raw_base}/relay.compose.yaml"
  tmp="$WORK_DIR/relay.compose.yaml.download"
  info "获取 relay.compose.yaml：$url"

  if command -v curl >/dev/null 2>&1; then
    if curl -fsSL --connect-timeout 10 --max-time 60 "$url" -o "$tmp" 2>/dev/null \
      && [ -s "$tmp" ] \
      && grep -q '^services:' "$tmp" \
      && grep -q 'dsh-pocket-relay' "$tmp"; then
      mv -f "$tmp" "$COMPOSE_FILE"
      chmod 644 "$COMPOSE_FILE" 2>/dev/null || true
      info "已下载 relay.compose.yaml。"
      return 0
    fi
  elif command -v wget >/dev/null 2>&1; then
    if wget -q -T 30 -O "$tmp" "$url" 2>/dev/null \
      && [ -s "$tmp" ] \
      && grep -q '^services:' "$tmp" \
      && grep -q 'dsh-pocket-relay' "$tmp"; then
      mv -f "$tmp" "$COMPOSE_FILE"
      chmod 644 "$COMPOSE_FILE" 2>/dev/null || true
      info "已下载 relay.compose.yaml。"
      return 0
    fi
  fi

  rm -f "$tmp" 2>/dev/null || true
  if [ -f "$COMPOSE_FILE" ]; then
    warn "无法下载 $url，继续使用安装目录中已有的 $COMPOSE_FILE。"
    return 0
  fi
  warn "无法下载 $url，改用脚本内嵌的 relay.compose.yaml。"
  write_embedded_compose
}

write_caddyfile() {
  local tmp="$WORK_DIR/Caddyfile"
  {
    printf '%s\n' "# 由 dsh-pocket-relay install.sh 生成，供 Caddy 自动 HTTPS 使用。"
    if [ -n "$EFFECTIVE_EMAIL" ]; then
      printf '%s\n' "{"
      printf '    email %s\n' "$EFFECTIVE_EMAIL"
      printf '%s\n' "}"
      printf '\n'
    fi
    cat <<'CADDY_EMBED_EOF'
http://{$DSH_POCKET_RELAY_DOMAIN} {
    # Iroh 的 captive portal 探测禁用重定向并校验 HTTP 204 与 X-Iroh-Response，
    # 必须直通 dsh-pocket-relay 同源网关，不能由 Caddy 308 重定向或静态 204 拦截。
    handle /generate_204 {
        reverse_proxy dsh-pocket-relay:21116
    }

    handle {
        redir https://{$DSH_POCKET_RELAY_DOMAIN}{uri} 308
    }
}

https://{$DSH_POCKET_RELAY_DOMAIN} {
    reverse_proxy dsh-pocket-relay:21116
}
CADDY_EMBED_EOF
  } > "$tmp"
  chmod 644 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$CADDYFILE"
  info "已写入 Caddy 配置：$CADDYFILE"
}

compose_cmd() {
  if [ -f "$ENV_FILE" ]; then
    docker compose --project-directory "$INSTALL_DIR" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
  else
    docker compose --project-directory "$INSTALL_DIR" -f "$COMPOSE_FILE" "$@"
  fi
}

run_install_docker() {
  detect_distro
  ensure_docker
  prepare_install_dir
  check_ports_docker
  detect_public_ip
  configure_env
  check_dns "$EFFECTIVE_DOMAIN"
  info "提醒：云服务器需在安全组放行 TCP 80、443 与 UDP 7842、3478、3479；家庭宽带还需确认运营商未封锁 80/443。"
  fetch_compose
  write_caddyfile
  info "提示：首次启动时 Caddy 需要向 CA 申请 HTTPS 证书，通常需要几十秒到几分钟；DNS 未生效或 80/443 未放行时会等待更久或失败。"
  start_stack_docker
  configure_firewall
  print_docker_summary
}

run_upgrade_docker() {
  if [ ! -f "$ENV_FILE" ]; then
    die "未找到已有 Docker 安装（缺少 $ENV_FILE）。请先执行安装：sudo bash \"$SCRIPT_SELF\" --docker --domain <域名> --install-dir \"$INSTALL_DIR\""
  fi
  if [ ! -f "$COMPOSE_FILE" ]; then
    die "安装目录缺少 $COMPOSE_FILE，无法升级。请重新运行安装命令（不带 --upgrade）生成该文件。"
  fi
  if [ ! -f "$CADDYFILE" ]; then
    die "安装目录缺少 $CADDYFILE，无法升级。请重新运行安装命令（不带 --upgrade）生成该文件。"
  fi
  ensure_docker
  info "升级不会修改 .env、Caddyfile、relay.compose.yaml，也不会删除数据卷。"
  info "拉取镜像 ..."
  if ! compose_cmd pull; then
    die "镜像拉取失败。请检查网络、.env 中的 DSH_POCKET_RELAY_IMAGE_TAG 与镜像仓库访问权限，然后重试。"
  fi
  info "重建并启动容器 ..."
  if ! compose_cmd up -d; then
    warn "docker compose up -d 失败，最近日志："
    compose_cmd logs --tail=50 >&2 || true
    die "升级失败。请根据上面的日志排查后重试；数据卷与配置文件未改动。"
  fi
  wait_for_health
  print_docker_upgrade_summary
}

run_uninstall_docker() {
  if [ ! -f "$COMPOSE_FILE" ]; then
    info "在 $INSTALL_DIR 未发现 relay.compose.yaml，无需停止容器。"
    info "如曾手动部署过同名容器，请自行检查：docker ps -a"
    return 0
  fi
  if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
    die "未找到可用的 docker 或 docker compose，无法停止并移除容器。请在安装过 Docker 的环境执行，或手动停止容器；数据卷与配置文件不会被本脚本改动。"
  fi
  info "停止并移除本部署的容器与网络（不删除数据卷、.env 与配置文件）..."
  local down_ok=1
  # down 仍会解析 compose 中的必填变量；占位值只用于满足解析，不影响要停止的容器与网络。
  if ! DSH_POCKET_RELAY_DOMAIN="unused.invalid" PUBLIC_RELAY_URL="https://unused.invalid" compose_cmd down; then
    down_ok=0
  fi
  if [ "$down_ok" -ne 1 ]; then
    die "docker compose down 执行失败。容器可能仍在运行，请检查上面的错误信息；数据卷与配置文件未被改动。"
  fi
  info "已停止并移除 relay 与 caddy 容器，以及本部署创建的网络。"

  local volumes="" line
  volumes="$(docker volume ls --filter "label=com.docker.compose.project=dsh-pocket-relay" --format '{{.Name}}' 2>/dev/null || true)"
  printf '\n以下内容已保留，未删除：\n'
  printf '  - 配置与编排文件（如存在）：%s、%s、%s\n' "$ENV_FILE" "$CADDYFILE" "$COMPOSE_FILE"
  printf '  - 安装目录：%s\n' "$INSTALL_DIR"
  if [ -n "$volumes" ]; then
    printf '  - 数据卷（relay 数据、Caddy 证书与配置）：\n'
    while IFS= read -r line; do
      if [ -n "$line" ]; then
        printf '      %s\n' "$line"
      fi
    done <<< "$volumes"
  else
    printf '  - 数据卷：dsh-pocket-relay_relay_data、dsh-pocket-relay_caddy_data、dsh-pocket-relay_caddy_config\n'
  fi
  printf '  - 已拉取的镜像（relay 与 caddy:2-alpine）\n'
  printf '\n如需彻底删除（不可恢复，请确认不再需要数据）：\n'
  printf '  docker volume rm dsh-pocket-relay_relay_data dsh-pocket-relay_caddy_data dsh-pocket-relay_caddy_config\n'
  printf '  sudo rm -rf "%s"\n' "$INSTALL_DIR"
  info "卸载完成。"
  return 0
}

print_docker_summary() {
  local dir_opt="" upgrade_cmd="" uninstall_cmd="" resolved_one_line=""
  if [ "$INSTALL_DIR" != "$DEFAULT_INSTALL_DIR" ]; then
    dir_opt=" --install-dir \"$INSTALL_DIR\""
  fi
  upgrade_cmd="sudo bash \"$SCRIPT_SELF\" --mode docker --upgrade${dir_opt}"
  uninstall_cmd="sudo bash \"$SCRIPT_SELF\" --mode docker --uninstall${dir_opt}"

  printf '\n'
  printf '============================================================\n'
  printf '  DSH Pocket Relay 安装完成（Docker 模式）\n'
  printf '============================================================\n'
  printf '中转地址：   https://%s\n' "$EFFECTIVE_DOMAIN"
  printf '健康检查：   https://%s/api/v1/health\n' "$EFFECTIVE_DOMAIN"
  printf '             本机：http://127.0.0.1:21116/api/v1/health\n'
  printf '安装目录：   %s\n' "$INSTALL_DIR"
  printf '镜像标签：   %s\n' "$EFFECTIVE_TAG"

  if [ "$EFFECTIVE_ANALYTICS" = "on" ]; then
    printf '遥测上报：   已开启\n'
  else
    printf '遥测上报：   已关闭（默认）\n'
  fi

  if [ "$DNS_STATUS" != "ok" ]; then
    resolved_one_line="$(printf '%s\n' "$RESOLVED_IPS" | tr '\n' ' ')"
    printf '\n[!] DNS 校验未通过，请先修好 DNS 再继续使用 HTTPS：\n'
    case "$DNS_STATUS" in
      mismatch)
        printf '    %s 解析到 %s，与本机公网 IP 不一致。\n' "$EFFECTIVE_DOMAIN" "$resolved_one_line"
        ;;
      unresolved)
        printf '    %s 当前无法解析。\n' "$EFFECTIVE_DOMAIN"
        ;;
      unknown)
        printf '    无法自动确认 %s 是否指向本机公网 IP。\n' "$EFFECTIVE_DOMAIN"
        ;;
      *)
        printf '    未执行 DNS 校验。\n'
        ;;
    esac
    printf '    请添加或修正指向本机公网 IP 的 A（IPv6 为 AAAA）记录并等待生效；\n'
    printf '    DNS 生效前 Caddy 无法签发 HTTPS 证书。可用以下命令查看状态：\n'
    printf '      docker compose --project-directory "%s" -f "%s" --env-file "%s" logs --tail=100 caddy\n' "$INSTALL_DIR" "$COMPOSE_FILE" "$ENV_FILE"
    printf '    修好 DNS 后一般无需重装，Caddy 会自动重试；也可执行 --upgrade 重建容器。\n'
  fi

  printf '\n下一步：\n'
  printf '  1. 在 DSH Pocket 插件中填写中转地址：https://%s\n' "$EFFECTIVE_DOMAIN"
  printf '  2. 在插件中扫码完成配对。\n'
  printf '  3. 确认云服务器安全组/防火墙已放行 TCP 80、443 与 UDP 7842、3478、3479（使用 HTTP/3 另需 UDP 443）。\n'
  printf '\n升级命令：%s\n' "$upgrade_cmd"
  printf '卸载命令：%s\n' "$uninstall_cmd"
  printf '          （只停止并移除容器与网络，不删除数据卷、.env 与配置文件）\n'
  printf '查看日志：docker compose --project-directory "%s" -f "%s" --env-file "%s" logs --tail=100\n' "$INSTALL_DIR" "$COMPOSE_FILE" "$ENV_FILE"
  printf '\n'
}

print_docker_upgrade_summary() {
  local domain="" tag=""
  domain="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_DOMAIN)"
  tag="$(read_env_value "$ENV_FILE" DSH_POCKET_RELAY_IMAGE_TAG)"
  if [ -z "$tag" ]; then
    tag="$DEFAULT_IMAGE_TAG"
  fi
  printf '\n'
  printf '============================================================\n'
  printf '  DSH Pocket Relay 升级完成（Docker 模式）\n'
  printf '============================================================\n'
  printf '中转地址：https://%s\n' "$domain"
  printf '镜像标签：%s\n' "$tag"
  printf '数据卷、.env、Caddyfile 与 relay.compose.yaml 均未改动。\n'
  printf '\n'
}

# ---------- native 模式 ----------

native_check_linux_systemd() {
  local sys=""
  sys="$(uname -s 2>/dev/null || true)"
  if [ "$sys" != "Linux" ]; then
    die "native 模式仅支持 Linux（当前系统：${sys:-未知}）。请在 Linux 主机上运行，或改用 Docker 模式：sudo bash \"$SCRIPT_SELF\" --docker --domain <域名>"
  fi
  if ! command -v systemctl >/dev/null 2>&1 || [ ! -d "$ROOT_PREFIX/run/systemd/system" ]; then
    die "未检测到可用的 systemd（需要 systemctl 命令与 /run/systemd/system 目录）。native 模式要求以 systemd 作为 init 的 Linux 主机；容器等无 systemd 环境请改用 Docker 模式：sudo bash \"$SCRIPT_SELF\" --docker --domain <域名>"
  fi
}

native_resolve_arch() {
  local m=""
  m="$(uname -m 2>/dev/null || true)"
  case "$m" in
    x86_64|amd64)
      RELAY_ARCH="x86_64"
      CADDY_ARCH="amd64"
      ;;
    aarch64|arm64)
      RELAY_ARCH="aarch64"
      CADDY_ARCH="arm64"
      ;;
    *)
      die "不支持的 CPU 架构：${m:-未知}。native 模式仅支持 x86_64/amd64 与 aarch64/arm64；其他架构请改用 Docker 模式或手工部署。"
      ;;
  esac
}

# 安装/升级需要同时检查 Linux、systemd 与受支持的架构。
native_check_platform() {
  native_check_linux_systemd
  native_resolve_arch
}

prepare_install_dir() {
  if [ -e "$INSTALL_DIR" ] && [ ! -d "$INSTALL_DIR" ]; then
    die "安装路径已存在但不是目录：$INSTALL_DIR"
  fi
  if ! mkdir -p "$INSTALL_DIR"; then
    die "无法创建安装目录：$INSTALL_DIR"
  fi
  info "安装目录：$INSTALL_DIR"
}

user_exists() {
  local name="$1"
  if command -v getent >/dev/null 2>&1; then
    getent passwd "$name" >/dev/null 2>&1
  else
    id -u "$name" >/dev/null 2>&1
  fi
}

group_exists() {
  local name="$1"
  if command -v getent >/dev/null 2>&1; then
    getent group "$name" >/dev/null 2>&1
  else
    grep -qE "^${name}:" /etc/group 2>/dev/null
  fi
}

state_get() {
  read_env_value "$NATIVE_STATE" "$1"
}

state_set() {
  local key="$1" value="$2"
  if [ ! -f "$NATIVE_STATE" ]; then
    ( umask 027; : > "$NATIVE_STATE" ) || die "无法创建安装状态文件：$NATIVE_STATE"
  fi
  kv_set "$NATIVE_STATE" "$key" "$value"
  chmod 0640 "$NATIVE_STATE" 2>/dev/null || true
  chown "root:$RELAY_GROUP" "$NATIVE_STATE" 2>/dev/null || true
}

ensure_relay_user_and_dirs() {
  if ! group_exists "$RELAY_GROUP"; then
    info "创建系统组 $RELAY_GROUP ..."
    groupadd --system "$RELAY_GROUP" || die "创建系统组 $RELAY_GROUP 失败。"
  fi
  if ! user_exists "$RELAY_USER"; then
    info "创建系统用户 $RELAY_USER（nologin，不创建家目录）..."
    useradd --system --gid "$RELAY_GROUP" --home-dir /nonexistent --no-create-home --shell "$NOLOGIN_SHELL" "$RELAY_USER" || die "创建系统用户 $RELAY_USER 失败。"
  fi
  mkdir -p "$NATIVE_CONFIG_DIR" || die "无法创建配置目录：$NATIVE_CONFIG_DIR"
  chmod 0755 "$NATIVE_CONFIG_DIR" 2>/dev/null || true
  mkdir -p "$NATIVE_DATA_DIR" || die "无法创建数据目录：$NATIVE_DATA_DIR"
  if ! chown "$RELAY_USER:$RELAY_GROUP" "$NATIVE_DATA_DIR"; then
    die "无法设置数据目录属主（$RELAY_USER:$RELAY_GROUP）：$NATIVE_DATA_DIR"
  fi
  chmod 0700 "$NATIVE_DATA_DIR" || die "无法设置数据目录权限 0700：$NATIVE_DATA_DIR"
  mkdir -p "$(dirname "$NATIVE_BIN")" || die "无法创建二进制目录：$(dirname "$NATIVE_BIN")"
  if ! chown "$RELAY_USER:$RELAY_GROUP" "$(dirname "$NATIVE_BIN")"; then
    die "无法设置二进制目录属主（$RELAY_USER:$RELAY_GROUP）：$(dirname "$NATIVE_BIN")"
  fi
  chmod 0700 "$(dirname "$NATIVE_BIN")" || die "无法设置二进制目录权限 0700：$(dirname "$NATIVE_BIN")"
  mkdir -p "$NATIVE_UNIT_DIR" || die "无法创建 systemd 单元目录：$NATIVE_UNIT_DIR"
}

write_fresh_relay_toml() {
  local tmp="${NATIVE_CONFIG}.tmp.$$"
  mkdir -p "$NATIVE_CONFIG_DIR" || die "无法创建配置目录：$NATIVE_CONFIG_DIR"
  (
    umask 027
    {
    printf '%s\n' "# DSH Pocket Relay 配置（由 install.sh 生成）。"
    printf '%s\n' "# 重复安装会保留本文件中已有配置，只补充缺失项或更新显式传入的参数。"
    printf '%s\n' "# relay 的环境变量优先级高于本文件；不要另行设置冲突的 DSH_POCKET_RELAY_* 环境变量。"
    printf 'bind = "127.0.0.1:21116"\n'
    printf 'relay_bind = "127.0.0.1:3340"\n'
    printf 'relay_quic_bind = "0.0.0.0:7842"\n'
    printf 'stun_bind = "0.0.0.0:3478"\n'
    printf 'stun_alt_bind = "0.0.0.0:3479"\n'
    printf 'public_relay_url = "https://%s"\n' "$EFFECTIVE_DOMAIN"
    printf 'data_dir = "%s"\n' "$(toml_escape "$NATIVE_DATA_DIR")"
    printf '%s\n' 'trusted_proxies = ["127.0.0.1/32", "::1/128"]'
    if [ "$EFFECTIVE_ANALYTICS" = "on" ]; then
      printf 'analytics = "on"\n'
      if [ -n "$EFFECTIVE_ENDPOINT" ]; then
        printf 'analytics_endpoint = "%s"\n' "$(toml_escape "$EFFECTIVE_ENDPOINT")"
      fi
      if [ -n "$EFFECTIVE_TOKEN" ]; then
        printf 'analytics_token = "%s"\n' "$(toml_escape "$EFFECTIVE_TOKEN")"
      fi
      if [ -n "$EFFECTIVE_INTERVAL" ]; then
        printf 'analytics_interval_secs = %s\n' "$EFFECTIVE_INTERVAL"
      fi
      printf 'image_tag = "%s"\n' "$(toml_escape "$NATIVE_IMAGE_TAG")"
    else
      printf 'analytics = "off"\n'
    fi
    } > "$tmp"
  ) || {
    rm -f "$tmp" 2>/dev/null || true
    die "写入配置失败：$NATIVE_CONFIG"
  }
  if ! mv -f "$tmp" "$NATIVE_CONFIG"; then
    rm -f "$tmp" 2>/dev/null || true
    die "写入配置失败：$NATIVE_CONFIG"
  fi
}

is_managed_caddyfile() {
  [ -f "$CADDY_SYSTEM_CONFIG" ] && grep -qF "$CADDY_MARKER" "$CADDY_SYSTEM_CONFIG" 2>/dev/null
}

get_managed_caddyfile_email() {
  [ -f "$CADDY_SYSTEM_CONFIG" ] || return 0
  if ! is_managed_caddyfile; then
    return 0
  fi
  grep -E '^[[:space:]]*email[[:space:]]+' "$CADDY_SYSTEM_CONFIG" 2>/dev/null | head -n 1 | sed -E 's/^[[:space:]]*email[[:space:]]+([^[:space:]]+).*/\1/' || true
}

# 读取现有 relay.toml 与受管 Caddyfile，确定本次生效的域名、邮箱与遥测配置。
resolve_native_settings() {
  local existing_url="" existing_domain="" existing_analytics="" caddy_email="" tmp="" prior_on=0
  NATIVE_EXISTING=0
  NATIVE_HAS_URL_KEY=0
  NATIVE_ENDPOINT_EXPLICIT=0
  NATIVE_TOKEN_EXPLICIT=0
  NATIVE_INTERVAL_EXPLICIT=0
  EFFECTIVE_DOMAIN=""
  EFFECTIVE_EMAIL=""
  EFFECTIVE_URL=""
  EFFECTIVE_ENDPOINT=""
  EFFECTIVE_TOKEN=""
  EFFECTIVE_INTERVAL=""
  EFFECTIVE_ANALYTICS="off"
  NATIVE_DOMAIN_UPDATE=0

  if [ -f "$NATIVE_CONFIG" ]; then
    NATIVE_EXISTING=1
    existing_url="$(toml_get_string "$NATIVE_CONFIG" public_relay_url)"
    case "$existing_url" in
      https://*)
        tmp="${existing_url#https://}"
        ;;
      http://*)
        tmp="${existing_url#http://}"
        ;;
      *)
        tmp=""
        ;;
    esac
    if [ -n "$tmp" ]; then
      tmp="${tmp%%/*}"
      existing_domain="$(normalize_domain "$tmp")"
      if ! is_valid_domain "$existing_domain"; then
        existing_domain=""
      fi
    fi
    existing_analytics="$(printf '%s' "$(toml_get_string "$NATIVE_CONFIG" analytics)" | tr '[:upper:]' '[:lower:]')"
    if toml_has_key "$NATIVE_CONFIG" public_relay_url; then
      NATIVE_HAS_URL_KEY=1
    fi
  fi

  # 域名：显式 --domain 优先；否则沿用 relay.toml，只有交互模式才会询问。
  if [ "$DOMAIN_SET" -eq 1 ]; then
    EFFECTIVE_DOMAIN="$(normalize_domain "$DOMAIN_FLAG")"
    if ! is_valid_domain "$EFFECTIVE_DOMAIN"; then
      die "--domain 格式不正确：$DOMAIN_FLAG（应形如 relay.example.com，不含协议、端口或路径）。"
    fi
    NATIVE_DOMAIN_UPDATE=1
  elif [ "$INTERACTIVE" -eq 1 ]; then
    PROMPT_RESULT=""
    ask_domain "$existing_domain"
    EFFECTIVE_DOMAIN="$PROMPT_RESULT"
    if [ "$EFFECTIVE_DOMAIN" != "$existing_domain" ]; then
      NATIVE_DOMAIN_UPDATE=1
    fi
    if [ "$NATIVE_EXISTING" -eq 0 ] || [ "$NATIVE_HAS_URL_KEY" -eq 0 ]; then
      NATIVE_DOMAIN_UPDATE=1
    fi
  else
    if [ "$NATIVE_EXISTING" -eq 1 ] && [ "$NATIVE_HAS_URL_KEY" -eq 1 ] && [ -n "$existing_domain" ]; then
      EFFECTIVE_DOMAIN="$existing_domain"
    else
      die "缺少 --domain，且当前为非交互模式或现有 relay.toml 中没有可用域名。请使用：sudo bash \"$SCRIPT_SELF\" --domain relay.example.com"
    fi
  fi
  if [ "$NATIVE_HAS_URL_KEY" -eq 1 ] && [ "$existing_url" != "https://${EFFECTIVE_DOMAIN}" ]; then
    NATIVE_DOMAIN_UPDATE=1
  fi

  # 邮箱：显式参数优先；否则沿用我们生成的 Caddyfile 中的 email。
  if [ "$EMAIL_SET" -eq 1 ]; then
    EFFECTIVE_EMAIL="$(printf '%s' "$EMAIL_FLAG" | tr -d '[:space:]')"
    if [ -n "$EFFECTIVE_EMAIL" ] && ! is_valid_email "$EFFECTIVE_EMAIL"; then
      die "--email 格式不正确：$EMAIL_FLAG"
    fi
  else
    caddy_email="$(get_managed_caddyfile_email || true)"
    if [ -n "$caddy_email" ] && ! is_valid_email "$caddy_email"; then
      caddy_email=""
    fi
    EFFECTIVE_EMAIL="$caddy_email"
  fi

  # 遥测：默认关闭；已有 analytics = "on" 时保留开启，--enable-analytics 可显式开启。
  if [ "$NATIVE_EXISTING" -eq 1 ]; then
    case "$existing_analytics" in
      on) prior_on=1 ;;
      off|"") ;;
      *) warn "现有 relay.toml 中的 analytics 值无法识别：$existing_analytics（未显式开启时保持原样，请自行修正）。" ;;
    esac
  fi
  if [ "$ENABLE_ANALYTICS" -eq 1 ] || [ "$prior_on" -eq 1 ]; then
    EFFECTIVE_ANALYTICS="on"
  else
    EFFECTIVE_ANALYTICS="off"
  fi

  if [ "$ENDPOINT_SET" -eq 1 ]; then
    EFFECTIVE_ENDPOINT="$ENDPOINT_FLAG"
    NATIVE_ENDPOINT_EXPLICIT=1
  elif [ -n "$ENDPOINT_ENV" ]; then
    EFFECTIVE_ENDPOINT="$ENDPOINT_ENV"
    NATIVE_ENDPOINT_EXPLICIT=1
  fi
  if [ -n "$EFFECTIVE_ENDPOINT" ] && ! is_valid_endpoint "$EFFECTIVE_ENDPOINT"; then
    die "遥测上报地址格式不正确：$EFFECTIVE_ENDPOINT（需以 http:// 或 https:// 开头，且不能包含空白字符）。"
  fi

  if [ "$TOKEN_SET" -eq 1 ]; then
    EFFECTIVE_TOKEN="$TOKEN_FLAG"
    NATIVE_TOKEN_EXPLICIT=1
  elif [ -n "$TOKEN_ENV" ]; then
    EFFECTIVE_TOKEN="$TOKEN_ENV"
    NATIVE_TOKEN_EXPLICIT=1
  fi
  if [ -n "$EFFECTIVE_TOKEN" ] && ! is_valid_analytics_token "$EFFECTIVE_TOKEN"; then
    die "遥测上报令牌格式不正确（只允许字母、数字与 . _ ~ + / = -，不能包含空白字符）。"
  fi

  if [ "$INTERVAL_SET" -eq 1 ]; then
    EFFECTIVE_INTERVAL="$INTERVAL_FLAG"
    NATIVE_INTERVAL_EXPLICIT=1
  elif [ -n "$INTERVAL_ENV" ]; then
    EFFECTIVE_INTERVAL="$INTERVAL_ENV"
    NATIVE_INTERVAL_EXPLICIT=1
  fi
  if [ "$NATIVE_INTERVAL_EXPLICIT" -eq 1 ]; then
    if ! is_valid_interval_secs "$EFFECTIVE_INTERVAL"; then
      die "遥测上报间隔格式不正确：$EFFECTIVE_INTERVAL（应为不小于 30 的整数秒，例如 900；留空由 relay 使用默认值 900）。"
    fi
  fi

  if [ "$EFFECTIVE_ANALYTICS" = "on" ]; then
    if [ -n "$TARGET_VERSION" ]; then
      NATIVE_IMAGE_TAG="native-${TARGET_VERSION}"
    else
      NATIVE_IMAGE_TAG="native-local"
    fi
  else
    NATIVE_IMAGE_TAG=""
    if [ "$NATIVE_ENDPOINT_EXPLICIT" -eq 1 ] || [ "$NATIVE_TOKEN_EXPLICIT" -eq 1 ] || [ "$NATIVE_INTERVAL_EXPLICIT" -eq 1 ]; then
      info "提示：遥测当前关闭（缺少 --enable-analytics）；analytics_* 参数仅在遥测开启时写入 relay.toml。"
    fi
  fi
  EFFECTIVE_URL="https://${EFFECTIVE_DOMAIN}"
  return 0
}

apply_native_config() {
  if [ ! -f "$NATIVE_CONFIG" ]; then
    write_fresh_relay_toml
    info "已生成配置文件：$NATIVE_CONFIG（0640 root:$RELAY_GROUP）"
  else
    if [ "$NATIVE_DOMAIN_UPDATE" -eq 1 ]; then
      toml_set_string "$NATIVE_CONFIG" public_relay_url "https://${EFFECTIVE_DOMAIN}"
    fi
    if [ "$ENABLE_ANALYTICS" -eq 1 ] && [ "$EFFECTIVE_ANALYTICS" = "on" ]; then
      toml_set_string "$NATIVE_CONFIG" analytics "on"
    fi
    if [ "$EFFECTIVE_ANALYTICS" = "on" ]; then
      if [ "$NATIVE_ENDPOINT_EXPLICIT" -eq 1 ]; then
        toml_set_string "$NATIVE_CONFIG" analytics_endpoint "$EFFECTIVE_ENDPOINT"
      fi
      if [ "$NATIVE_TOKEN_EXPLICIT" -eq 1 ]; then
        toml_set_string "$NATIVE_CONFIG" analytics_token "$EFFECTIVE_TOKEN"
      fi
      if [ "$NATIVE_INTERVAL_EXPLICIT" -eq 1 ]; then
        toml_set_int "$NATIVE_CONFIG" analytics_interval_secs "$EFFECTIVE_INTERVAL"
      fi
      if [ "$VERSION_SET" -eq 1 ] || [ "$BINARY_SET" -eq 1 ] || ! toml_has_key "$NATIVE_CONFIG" image_tag; then
        toml_set_string "$NATIVE_CONFIG" image_tag "$NATIVE_IMAGE_TAG"
      fi
    fi
    info "已更新配置文件（保留用户已有设置）：$NATIVE_CONFIG"
  fi
  if ! chown "root:$RELAY_GROUP" "$NATIVE_CONFIG"; then
    die "无法设置配置属主（root:$RELAY_GROUP）：$NATIVE_CONFIG"
  fi
  chmod 0640 "$NATIVE_CONFIG" || die "无法设置配置文件权限 0640：$NATIVE_CONFIG"
}

write_native_relay_unit() {
  mkdir -p "$NATIVE_UNIT_DIR" || die "无法创建 systemd 单元目录：$NATIVE_UNIT_DIR"
  cat > "$NATIVE_UNIT" <<EOF
# dsh-pocket-relay installer managed file
[Unit]
Description=DSH Pocket Relay
Documentation=https://github.com/${REPO_OWNER}/${REPO_NAME}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RELAY_USER}
Group=${RELAY_GROUP}
ExecStart=${NATIVE_BIN} --config ${NATIVE_CONFIG}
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
EOF
  chmod 0644 "$NATIVE_UNIT" || die "无法设置 systemd 单元权限：$NATIVE_UNIT"
  chown root:root "$NATIVE_UNIT" 2>/dev/null || true
  info "已写入 systemd 单元：$NATIVE_UNIT"
}

write_native_caddyfile() {
  local tmp="$WORK_DIR/native-Caddyfile" backup="" n=1
  {
    printf '%s\n' "$CADDY_MARKER"
    printf '%s\n' "# 重新运行安装脚本会更新本文件；卸载时若存在本脚本创建的备份会恢复原 Caddyfile。"
    if [ -n "$EFFECTIVE_EMAIL" ]; then
      printf '%s\n' "{"
      printf '    email %s\n' "$EFFECTIVE_EMAIL"
      printf '%s\n' "}"
      printf '\n'
    fi
    printf 'http://%s {\n' "$EFFECTIVE_DOMAIN"
    printf '%s\n' "    # Iroh 的 captive portal 探测禁用重定向并校验 HTTP 204 与 X-Iroh-Response，"
    printf '%s\n' "    # 必须直通 relay 的 127.0.0.1:21116，不能由 Caddy 308 重定向或静态 204 拦截。"
    printf '%s\n' "    handle /generate_204 {"
    printf '%s\n' "        reverse_proxy 127.0.0.1:21116"
    printf '%s\n' "    }"
    printf '%s\n' ""
    printf '%s\n' "    handle {"
    printf '        redir https://%s{uri} 308\n' "$EFFECTIVE_DOMAIN"
    printf '%s\n' "    }"
    printf '%s\n' "}"
    printf '%s\n' ""
    printf 'https://%s {\n' "$EFFECTIVE_DOMAIN"
    printf '%s\n' "    reverse_proxy 127.0.0.1:21116"
    printf '%s\n' "}"
  } > "$tmp"

  mkdir -p "$CADDY_SYSTEM_DIR" || die "无法创建 Caddy 配置目录：$CADDY_SYSTEM_DIR"
  if [ -f "$CADDY_SYSTEM_CONFIG" ] && ! is_managed_caddyfile; then
    backup="$CADDY_SYSTEM_CONFIG.bak-dsh-pocket-$(date +%Y%m%d-%H%M%S)"
    while [ -e "$backup" ]; do
      backup="$CADDY_SYSTEM_CONFIG.bak-dsh-pocket-$(date +%Y%m%d-%H%M%S)-$n"
      n=$((n + 1))
    done
    if ! cp -p "$CADDY_SYSTEM_CONFIG" "$backup"; then
      die "备份现有 Caddyfile 失败：$CADDY_SYSTEM_CONFIG"
    fi
    CADDYFILE_BACKUP_USED="$backup"
    warn "检测到已有的 Caddyfile 不是本脚本生成的，已备份为：$backup，然后写入本脚本的站点配置。"
  fi
  if ! cp "$tmp" "$CADDY_SYSTEM_CONFIG"; then
    die "写入 Caddyfile 失败：$CADDY_SYSTEM_CONFIG"
  fi
  chmod 0644 "$CADDY_SYSTEM_CONFIG" 2>/dev/null || true
  chown root:root "$CADDY_SYSTEM_CONFIG" 2>/dev/null || true
  info "已写入 Caddy 配置：$CADDY_SYSTEM_CONFIG"
}

# 优先复用 PATH 中的 caddy；其次使用本脚本安装过的路径。
find_caddy_bin() {
  local saved="" c=""
  saved="$(state_get CADDY_BIN)"
  if [ -n "$saved" ] && [ -x "$saved" ]; then
    CADDY_BIN="$saved"
    return 0
  fi
  c="$(command -v caddy 2>/dev/null || true)"
  if [ -n "$c" ] && [ -x "$c" ]; then
    CADDY_BIN="$c"
    return 0
  fi
  if [ -x "$CADDY_BIN_INSTALLED" ]; then
    CADDY_BIN="$CADDY_BIN_INSTALLED"
    return 0
  fi
  if [ -x "$ROOT_PREFIX/usr/bin/caddy" ]; then
    CADDY_BIN="$ROOT_PREFIX/usr/bin/caddy"
    return 0
  fi
  return 1
}

install_caddy_binary() {
  local api="" json="" tag="" ver="" asset="" url="" extract="" caddy_tmp=""
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    warn "缺少 curl/wget，无法下载 Caddy 官方二进制。"
    return 1
  fi
  if [ -n "${DSH_POCKET_INSTALL_CADDY_VERSION:-}" ]; then
    ver="${DSH_POCKET_INSTALL_CADDY_VERSION#v}"
  else
    api="https://api.github.com/repos/caddyserver/caddy/releases/latest"
    if ! json="$(http_get "$api")"; then
      warn "无法查询 Caddy 最新版本（$api）。"
      return 1
    fi
    tag="$(printf '%s' "$json" | tr '\n' ' ' | grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/' || true)"
    tag="${tag#v}"
    if [ -z "$tag" ]; then
      warn "无法解析 Caddy 最新版本号（$api）。"
      return 1
    fi
    ver="$tag"
  fi
  case "$ver" in
    ""|*[!0-9A-Za-z._-]*)
      warn "Caddy 版本号无效：$ver"
      return 1
      ;;
  esac
  asset="caddy_${ver}_linux_${CADDY_ARCH}.tar.gz"
  url="https://github.com/caddyserver/caddy/releases/download/v${ver}/${asset}"
  info "下载 Caddy v$ver：$url"
  if ! download_to "$url" "$WORK_DIR/caddy.tar.gz"; then
    warn "下载 Caddy 失败：$url"
    return 1
  fi
  extract="$WORK_DIR/caddy-extract"
  rm -rf "$extract"
  mkdir -p "$extract" || return 1
  if ! tar -xzf "$WORK_DIR/caddy.tar.gz" -C "$extract" 2>/dev/null; then
    warn "解压 Caddy 压缩包失败。"
    return 1
  fi
  if [ ! -f "$extract/caddy" ]; then
    warn "Caddy 压缩包中没有找到 caddy 可执行文件。"
    return 1
  fi
  mkdir -p "$(dirname "$CADDY_BIN_INSTALLED")" || return 1
  caddy_tmp="$CADDY_BIN_INSTALLED.new.$$"
  cp "$extract/caddy" "$caddy_tmp" || return 1
  chmod 0755 "$caddy_tmp" || return 1
  chown root:root "$caddy_tmp" 2>/dev/null || true
  if ! mv -f "$caddy_tmp" "$CADDY_BIN_INSTALLED"; then
    rm -f "$caddy_tmp" 2>/dev/null || true
    return 1
  fi
  CADDY_BIN="$CADDY_BIN_INSTALLED"
  return 0
}

# 确保 Caddy 二进制可用；Debian/Ubuntu 先尝试 apt-get，失败或其他发行版回退到 GitHub Release。
ensure_caddy_installed() {
  CADDY_BIN=""
  CADDY_METHOD_THIS_RUN="existing"
  if find_caddy_bin; then
    state_set CADDY_BIN "$CADDY_BIN"
    info "复用已有的 Caddy：$CADDY_BIN"
    return 0
  fi
  if [ "$DISTRO_FAMILY" = "debian" ]; then
    info "未找到 caddy，尝试通过 apt-get 安装（Debian/Ubuntu，非交互）..."
    local apt_ok=0
    if command -v apt-get >/dev/null 2>&1; then
      if DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y caddy; then
        apt_ok=1
      else
        warn "apt-get 安装 caddy 失败，回退到下载 Caddy 官方二进制。"
      fi
    else
      warn "未找到 apt-get，回退到下载 Caddy 官方二进制。"
    fi
    if [ "$apt_ok" -eq 1 ] && find_caddy_bin; then
      CADDY_METHOD_THIS_RUN="package"
      state_set CADDY_INSTALLED_BY_SCRIPT 1
      state_set CADDY_METHOD package
      state_set CADDY_BIN "$CADDY_BIN"
      state_set CADDY_USER_CREATED 0
      state_set CADDY_GROUP_CREATED 0
      state_set CADDY_UNIT_CREATED 0
      info "已通过 apt 安装 Caddy：$CADDY_BIN"
      return 0
    fi
  else
    info "未找到 caddy；当前发行版（${DISTRO_ID}）将从 Caddy 官方 GitHub Release 下载二进制。"
  fi
  if ! install_caddy_binary; then
    die "安装 Caddy 失败。请手动安装 Caddy 2.x（确保 caddy 在 PATH 中，或至少已有可用的 caddy 二进制）后重新运行本脚本；Debian/Ubuntu 可执行：sudo apt-get update && sudo apt-get install -y caddy"
  fi
  CADDY_METHOD_THIS_RUN="binary"
  state_set CADDY_INSTALLED_BY_SCRIPT 1
  state_set CADDY_METHOD binary
  state_set CADDY_BIN "$CADDY_BIN"
  info "已安装 Caddy 二进制：$CADDY_BIN"
  return 0
}

caddy_unit_exists() {
  [ -f "$CADDY_UNIT_FILE" ] && return 0
  [ -f "$ROOT_PREFIX/lib/systemd/system/caddy.service" ] && return 0
  [ -f "$ROOT_PREFIX/usr/lib/systemd/system/caddy.service" ] && return 0
  return 1
}

# 没有现成 caddy.service 时，创建最小可用的单元（仅在确实创建时记录状态，供卸载清理）。
ensure_caddy_unit() {
  local var_lib_caddy="$ROOT_PREFIX/var/lib/caddy"
  if caddy_unit_exists; then
    if [ -f "$CADDY_UNIT_FILE" ] && grep -qF "$CADDY_UNIT_MARKER" "$CADDY_UNIT_FILE" 2>/dev/null; then
      state_set CADDY_UNIT_CREATED 1
    fi
    return 0
  fi
  info "未找到 caddy.service，创建供本脚本使用的 systemd 单元 ..."
  if ! group_exists caddy; then
    groupadd --system caddy >/dev/null 2>&1 || die "创建 caddy 系统组失败。"
    state_set CADDY_GROUP_CREATED 1
  fi
  if ! user_exists caddy; then
    useradd --system --gid caddy --home-dir "$var_lib_caddy" --no-create-home --shell "$NOLOGIN_SHELL" caddy >/dev/null 2>&1 || die "创建 caddy 系统用户失败。"
    state_set CADDY_USER_CREATED 1
  fi
  mkdir -p "$NATIVE_UNIT_DIR" || die "无法创建 systemd 单元目录：$NATIVE_UNIT_DIR"
  cat > "$CADDY_UNIT_FILE" <<EOF
${CADDY_UNIT_MARKER}
[Unit]
Description=Caddy (managed by dsh-pocket-relay installer)
Documentation=https://caddyserver.com/docs/
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
User=caddy
Group=caddy
ExecStart=${CADDY_BIN} run --environ --config ${CADDY_SYSTEM_CONFIG} --adapter caddyfile
ExecReload=${CADDY_BIN} reload --config ${CADDY_SYSTEM_CONFIG} --adapter caddyfile --force
TimeoutStopSec=5s
LimitNOFILE=1048576
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
StateDirectory=caddy
StateDirectoryMode=0700
WorkingDirectory=${var_lib_caddy}
Environment=XDG_DATA_HOME=${var_lib_caddy}/.local/share XDG_CONFIG_HOME=${var_lib_caddy}/.config
AmbientCapabilities=CAP_NET_BIND_SERVICE CAP_NET_ADMIN
CapabilityBoundingSet=CAP_NET_BIND_SERVICE CAP_NET_ADMIN
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  chmod 0644 "$CADDY_UNIT_FILE" || die "无法设置 caddy.service 权限。"
  chown root:root "$CADDY_UNIT_FILE" 2>/dev/null || true
  state_set CADDY_UNIT_CREATED 1
  CADDY_UNIT_CREATED_THIS_RUN=1
  info "已写入 systemd 单元：$CADDY_UNIT_FILE"
  return 0
}

apply_caddy_service() {
  if [ "$CADDY_UNIT_CREATED_THIS_RUN" -eq 1 ]; then
    if ! systemctl daemon-reload; then
      die "systemctl daemon-reload 失败，无法加载新建的 caddy.service。"
    fi
  fi
  info "启用 Caddy 并加载站点配置 ..."
  if ! systemctl enable --now caddy; then
    die "无法启用或启动 caddy 服务。请查看：journalctl -u caddy -n 50 --no-pager"
  fi
  if ! systemctl reload caddy >/dev/null 2>&1; then
    if ! systemctl restart caddy >/dev/null 2>&1; then
      die "caddy 服务重载/重启失败。请查看：journalctl -u caddy -n 50 --no-pager"
    fi
  fi
  if ! systemctl is-active --quiet caddy; then
    die "caddy 服务未处于运行状态。请查看：journalctl -u caddy -n 50 --no-pager"
  fi
  info "Caddy 已加载站点配置并运行。"
}

install_native_relay_binary() {
  local stage="$WORK_DIR/dsh-pocket-relay" target_tmp=""
  target_tmp="$NATIVE_BIN.new.$$"
  mkdir -p "$(dirname "$NATIVE_BIN")" || die "无法创建二进制目录：$(dirname "$NATIVE_BIN")"
  chown "$RELAY_USER:$RELAY_GROUP" "$(dirname "$NATIVE_BIN")" 2>/dev/null || true
  chmod 0700 "$(dirname "$NATIVE_BIN")" 2>/dev/null || true
  cp "$stage" "$target_tmp" || die "无法写入临时二进制：$target_tmp"
  chmod 0755 "$target_tmp" || die "无法设置临时二进制权限：$target_tmp"
  chown "$RELAY_USER:$RELAY_GROUP" "$target_tmp" 2>/dev/null || true
  if ! mv -f "$target_tmp" "$NATIVE_BIN"; then
    rm -f "$target_tmp" 2>/dev/null || true
    die "替换 relay 二进制失败：$NATIVE_BIN"
  fi
  info "已安装 relay 二进制：$NATIVE_BIN"
}

check_native_env_conflicts() {
  local names="" name="" value="" line="" show="" line_name="" dropin_hit=0
  for name in $(compgen -e | grep '^DSH_POCKET_RELAY_' || true); do
    value="${!name:-}"
    if [ -n "$value" ]; then
      case " $names " in
        *" $name "*) ;;
        *) names="$names $name" ;;
      esac
    fi
  done
  if command -v systemctl >/dev/null 2>&1; then
    show="$(systemctl show-environment 2>/dev/null || true)"
    while IFS= read -r line; do
      case "$line" in
        DSH_POCKET_RELAY_*=*)
          value="${line#*=}"
          if [ -n "$value" ]; then
            line_name="${line%%=*}"
            case " $names " in
              *" $line_name "*) ;;
              *) names="$names $line_name" ;;
            esac
          fi
          ;;
      esac
    done <<< "$show"
  fi
  if [ -d "$NATIVE_UNIT.d" ] && grep -rqs 'DSH_POCKET_RELAY_' "$NATIVE_UNIT.d"; then
    dropin_hit=1
  fi
  if [ -n "$names" ] || [ "$dropin_hit" -eq 1 ]; then
    warn "relay 的环境变量优先级高于 relay.toml。检测到可能覆盖配置的环境项，请确认不会与本次配置冲突（尤其是 DSH_POCKET_RELAY_ANALYTICS）："
    if [ -n "$names" ]; then
      warn "  环境变量：$names"
    fi
    if [ "$dropin_hit" -eq 1 ]; then
      warn "  systemd drop-in 目录 $NATIVE_UNIT.d 中包含 DSH_POCKET_RELAY_* 配置，请检查。"
    fi
    warn "  如不需要，请取消对应环境变量或移除 drop-in 后重启 dsh-pocket-relay 服务。"
  fi
  return 0
}

run_install_native() {
  detect_distro
  native_check_platform
  resolve_target_version
  prepare_relay_binary
  detect_public_ip
  check_ports_native
  resolve_native_settings
  check_dns "$EFFECTIVE_DOMAIN"
  check_native_env_conflicts
  info "提醒：云服务器需在安全组放行 TCP 80、443 与 UDP 7842、3478、3479；家庭宽带还需确认运营商未封锁 80/443。"
  ensure_relay_user_and_dirs
  ensure_caddy_installed
  ensure_caddy_unit
  apply_native_config
  write_native_relay_unit
  write_native_caddyfile
  install_native_relay_binary
  info "提示：首次启动时 Caddy 需要向 CA 申请 HTTPS 证书，通常需要几十秒到几分钟；DNS 未生效或 80/443 未放行时会等待更久或失败。"
  if ! systemctl daemon-reload; then
    die "systemctl daemon-reload 失败，无法加载 dsh-pocket-relay.service。"
  fi
  if ! systemctl enable dsh-pocket-relay >/dev/null 2>&1; then
    die "启用 dsh-pocket-relay 服务失败。请检查 systemctl status dsh-pocket-relay。"
  fi
  if ! systemctl restart dsh-pocket-relay; then
    warn "启动 dsh-pocket-relay 服务失败，最近日志："
    print_relay_logs_tail
    die "无法启动 dsh-pocket-relay 服务。请根据日志排查后重新运行安装命令。"
  fi
  wait_for_health
  apply_caddy_service
  configure_firewall
  print_native_summary
}

run_upgrade_native() {
  native_check_platform
  if [ ! -f "$NATIVE_CONFIG" ] || [ ! -f "$NATIVE_UNIT" ] || [ ! -f "$NATIVE_BIN" ]; then
    die "未找到已有的 native 安装（需要 $NATIVE_CONFIG、$NATIVE_UNIT 与 $NATIVE_BIN）。请先执行安装：sudo bash \"$SCRIPT_SELF\" --domain <域名>"
  fi
  resolve_target_version
  prepare_relay_binary
  local installed="" target_label=""
  installed="$(get_binary_version "$NATIVE_BIN" || true)"
  if [ -n "$TARGET_VERSION" ] && [ -n "$installed" ] && [ "$installed" = "$TARGET_VERSION" ]; then
    info "当前已安装的 relay 版本为 $installed，将重新安装同一版本。"
  else
    info "relay 版本：${installed:-未知} → ${TARGET_VERSION:-未知（--binary）}"
  fi
  target_label="${TARGET_VERSION:-未知（--binary）}"
  info "升级不会修改 relay.toml、数据目录与 Caddy 配置。"
  install_native_relay_binary
  if ! systemctl restart dsh-pocket-relay; then
    warn "重启 dsh-pocket-relay 服务失败，最近日志："
    print_relay_logs_tail
    die "升级失败，relay 服务未能重启。请根据日志排查后重试。"
  fi
  wait_for_health
  print_native_upgrade_summary "$target_label"
}

# 卸载后重置 Caddy 归属记录，避免下次安装沿用过期状态。
reset_caddy_state() {
  if [ -f "$NATIVE_STATE" ]; then
    state_set CADDY_INSTALLED_BY_SCRIPT 0
    state_set CADDY_METHOD ""
    state_set CADDY_USER_CREATED 0
    state_set CADDY_GROUP_CREATED 0
    state_set CADDY_UNIT_CREATED 0
    state_set CADDY_BIN ""
  fi
}

run_uninstall_native() {
  native_check_linux_systemd
  local b="" backup="" has_install=0 installed="" method="" user_created="" group_created="" unit_ours=0 touched=0

  for b in "$CADDY_SYSTEM_CONFIG".bak-dsh-pocket-*; do
    if [ -f "$b" ]; then
      backup="$b"
    fi
  done
  if [ -f "$NATIVE_UNIT" ] || [ -f "$NATIVE_BIN" ] || [ -f "$NATIVE_CONFIG" ] || [ -f "$NATIVE_STATE" ] || is_managed_caddyfile; then
    has_install=1
  fi
  if [ "$has_install" -eq 0 ] && [ -z "$backup" ]; then
    info "未发现 native 安装（缺少 relay unit、二进制、配置与受管 Caddyfile），无需卸载。"
    return 0
  fi

  info "停止并移除 dsh-pocket-relay 服务 ..."
  systemctl disable --now dsh-pocket-relay >/dev/null 2>&1 || true
  if [ -f "$NATIVE_UNIT" ]; then
    if rm -f "$NATIVE_UNIT"; then
      info "已删除 systemd 单元：$NATIVE_UNIT"
    else
      warn "无法删除 systemd 单元：$NATIVE_UNIT"
    fi
  fi
  systemctl daemon-reload >/dev/null 2>&1 || warn "systemctl daemon-reload 失败，请手动执行：sudo systemctl daemon-reload"
  if [ -f "$NATIVE_BIN" ]; then
    if rm -f "$NATIVE_BIN"; then
      info "已删除 relay 二进制：$NATIVE_BIN"
    else
      warn "无法删除 relay 二进制：$NATIVE_BIN"
    fi
  fi

  # Caddyfile：优先恢复本脚本创建的备份；没有备份且当前文件是本脚本生成的才移除；用户文件不碰。
  CADDYFILE_RESULT="untouched"
  if [ -n "$backup" ]; then
    if mv -f "$backup" "$CADDY_SYSTEM_CONFIG"; then
      CADDYFILE_RESULT="restored"
      info "已恢复原有 Caddyfile（来自备份 $backup）。"
    else
      warn "恢复 Caddyfile 备份失败：$backup；当前 Caddyfile 保持原样。"
      CADDYFILE_RESULT="restore-failed"
    fi
  elif is_managed_caddyfile; then
    if rm -f "$CADDY_SYSTEM_CONFIG"; then
      CADDYFILE_RESULT="removed"
      info "已移除本脚本生成的 Caddyfile：$CADDY_SYSTEM_CONFIG"
    else
      warn "无法移除 Caddyfile：$CADDY_SYSTEM_CONFIG"
      CADDYFILE_RESULT="remove-failed"
    fi
  else
    info "当前 Caddyfile 不是本脚本生成的，未做修改。"
  fi

  installed="$(state_get CADDY_INSTALLED_BY_SCRIPT)"
  method="$(state_get CADDY_METHOD)"
  user_created="$(state_get CADDY_USER_CREATED)"
  group_created="$(state_get CADDY_GROUP_CREATED)"
  if [ -f "$CADDY_UNIT_FILE" ] && grep -qF "$CADDY_UNIT_MARKER" "$CADDY_UNIT_FILE" 2>/dev/null; then
    unit_ours=1
  fi
  if [ "$installed" = "1" ] || [ "$user_created" = "1" ] || [ "$group_created" = "1" ] || [ "$unit_ours" -eq 1 ]; then
    touched=1
  fi

  if [ "$touched" -eq 1 ]; then
    info "停用本脚本安装或接管的 Caddy 服务，并清理本脚本创建的单元/二进制/用户 ..."
    systemctl disable --now caddy >/dev/null 2>&1 || true
    if [ "$unit_ours" -eq 1 ]; then
      if rm -f "$CADDY_UNIT_FILE"; then
        systemctl daemon-reload >/dev/null 2>&1 || warn "systemctl daemon-reload 失败，请手动执行：sudo systemctl daemon-reload"
      else
        warn "无法删除 caddy.service：$CADDY_UNIT_FILE"
      fi
    fi
    if [ "$installed" = "1" ] && [ "$method" = "binary" ]; then
      if [ -f "$CADDY_BIN_INSTALLED" ]; then
        if rm -f "$CADDY_BIN_INSTALLED"; then
          info "已删除本脚本安装的 Caddy 二进制：$CADDY_BIN_INSTALLED"
        else
          warn "无法删除本脚本安装的 Caddy 二进制：$CADDY_BIN_INSTALLED"
        fi
      fi
    fi
    if [ "$user_created" = "1" ] && user_exists caddy; then
      if userdel caddy >/dev/null 2>&1; then
        info "已删除本脚本创建的 caddy 用户。"
      else
        warn "无法删除 caddy 用户（可能仍有进程占用）；请手动检查后执行：sudo userdel caddy"
      fi
    fi
    if [ "$group_created" = "1" ] && group_exists caddy; then
      groupdel caddy >/dev/null 2>&1 || warn "无法删除 caddy 组；如确认不再使用请手动执行：sudo groupdel caddy"
    fi
    reset_caddy_state
  else
    # 复用的 Caddy 保持安装状态，只让它加载恢复后的原配置。
    if [ "$CADDYFILE_RESULT" = "restored" ] || [ "$CADDYFILE_RESULT" = "removed" ]; then
      if systemctl is-active --quiet caddy >/dev/null 2>&1; then
        systemctl reload caddy >/dev/null 2>&1 || warn "Caddy 已恢复原配置，但 reload 失败；请手动执行：sudo systemctl reload caddy"
      fi
    fi
  fi

  printf '\n以下内容已保留，未删除：\n'
  printf '  - relay 数据目录：%s（QAD 证书、私钥、遥测实例 ID 等）\n' "$NATIVE_DATA_DIR"
  printf '  - relay 配置目录：%s（relay.toml 与 install-state）\n' "$NATIVE_CONFIG_DIR"
  printf '  - 系统用户与组：%s / %s\n' "$RELAY_USER" "$RELAY_GROUP"
  printf '  - Caddy 的证书与数据目录（如 /var/lib/caddy；未删除任何数据）\n'
  printf '  - 防火墙规则（未撤销）\n'
  if [ "$CADDYFILE_RESULT" = "restored" ]; then
    printf '  - Caddyfile：已恢复卸载前原有的备份\n'
  elif [ "$CADDYFILE_RESULT" = "removed" ]; then
    printf '  - Caddyfile：本脚本生成的文件已移除\n'
  elif [ "$CADDYFILE_RESULT" = "untouched" ]; then
    printf '  - Caddyfile：非本脚本生成，保持原样\n'
  fi
  if [ "$installed" = "1" ] && [ "$method" = "package" ]; then
    printf '  - 通过 apt 安装的 caddy 软件包（服务已停用，未卸载软件包）\n'
  elif [ "$unit_ours" -eq 0 ] && [ "$touched" -eq 0 ]; then
    printf '  - 复用的已有 Caddy 软件与服务（只恢复了站点配置）\n'
  fi
  printf '\n如需彻底清理（不可恢复，请确认不再需要数据）：\n'
  printf '  sudo rm -rf "%s" "%s"\n' "$NATIVE_DATA_DIR" "$NATIVE_CONFIG_DIR"
  printf '  sudo userdel %s\n' "$RELAY_USER"
  printf '  sudo groupdel %s\n' "$RELAY_GROUP"
  printf '\n'
  info "卸载完成。数据目录与配置目录已保留。"
  return 0
}

print_native_upgrade_summary() {
  local target="$1" domain=""
  domain="$(toml_get_string "$NATIVE_CONFIG" public_relay_url)"
  printf '\n'
  printf '============================================================\n'
  printf '  DSH Pocket Relay 升级完成（native 模式）\n'
  printf '============================================================\n'
  printf '中转地址：%s\n' "${domain:-未知}"
  printf 'relay 版本：%s\n' "$target"
  printf '配置（relay.toml）、数据目录与 Caddy 配置均未改动。\n'
  printf '\n'
}

print_native_summary() {
  local upgrade_cmd="" uninstall_cmd="" resolved_one_line="" caddy_desc=""
  upgrade_cmd="sudo bash \"$SCRIPT_SELF\" --mode native --upgrade"
  uninstall_cmd="sudo bash \"$SCRIPT_SELF\" --mode native --uninstall"
  case "$CADDY_METHOD_THIS_RUN" in
    package) caddy_desc="由 apt 安装（服务由本脚本启用）" ;;
    binary) caddy_desc="由 Caddy 官方二进制安装：$CADDY_BIN" ;;
    *) caddy_desc="复用已有：$CADDY_BIN" ;;
  esac

  printf '\n'
  printf '============================================================\n'
  printf '  DSH Pocket Relay 安装完成（native 模式：systemd + Caddy）\n'
  printf '============================================================\n'
  printf '中转地址：   https://%s\n' "$EFFECTIVE_DOMAIN"
  printf '健康检查：   https://%s/api/v1/health\n' "$EFFECTIVE_DOMAIN"
  printf '             本机：http://127.0.0.1:21116/api/v1/health\n'
  if [ -n "$TARGET_VERSION" ]; then
    printf 'relay 版本： %s\n' "$TARGET_VERSION"
  else
    printf 'relay 版本： 未知（使用 --binary 本地二进制）\n'
  fi
  printf '二进制：     %s\n' "$NATIVE_BIN"
  printf '配置：       %s\n' "$NATIVE_CONFIG"
  printf '数据目录：   %s\n' "$NATIVE_DATA_DIR"
  printf 'systemd：    dsh-pocket-relay.service（User=%s）\n' "$RELAY_USER"
  printf 'Caddy：      %s\n' "$caddy_desc"
  if [ -n "$CADDYFILE_BACKUP_USED" ]; then
    printf '原 Caddyfile 已备份为：%s\n' "$CADDYFILE_BACKUP_USED"
  fi
  if [ "$EFFECTIVE_ANALYTICS" = "on" ]; then
    printf '遥测上报：   已开启\n'
  else
    printf '遥测上报：   已关闭（默认）\n'
  fi

  if [ "$DNS_STATUS" != "ok" ]; then
    resolved_one_line="$(printf '%s\n' "$RESOLVED_IPS" | tr '\n' ' ')"
    printf '\n[!] DNS 校验未通过，请先修好 DNS 再继续使用 HTTPS：\n'
    case "$DNS_STATUS" in
      mismatch)
        printf '    %s 解析到 %s，与本机公网 IP 不一致。\n' "$EFFECTIVE_DOMAIN" "$resolved_one_line"
        ;;
      unresolved)
        printf '    %s 当前无法解析。\n' "$EFFECTIVE_DOMAIN"
        ;;
      unknown)
        printf '    无法自动确认 %s 是否指向本机公网 IP。\n' "$EFFECTIVE_DOMAIN"
        ;;
      *)
        printf '    未执行 DNS 校验。\n'
        ;;
    esac
    printf '    请添加或修正指向本机公网 IP 的 A（IPv6 为 AAAA）记录并等待生效；\n'
    printf '    DNS 生效前 Caddy 无法签发 HTTPS 证书。可用以下命令查看状态：\n'
    printf '      sudo journalctl -u caddy -n 100 --no-pager\n'
    printf '    修好 DNS 后一般无需重装，Caddy 会自动重试；也可执行：sudo systemctl reload caddy\n'
  fi

  printf '\n下一步：\n'
  printf '  1. 在 DSH Pocket 插件中填写中转地址：https://%s\n' "$EFFECTIVE_DOMAIN"
  printf '  2. 在插件中扫码完成配对。\n'
  printf '  3. 确认云服务器安全组/防火墙已放行 TCP 80、443 与 UDP 7842、3478、3479（使用 HTTP/3 另需 UDP 443）。\n'
  printf '\n升级命令：%s\n' "$upgrade_cmd"
  printf '卸载命令：%s\n' "$uninstall_cmd"
  printf '          （停止并移除服务；不删除 relay 数据、配置与用户）\n'
  printf '查看日志：sudo journalctl -u dsh-pocket-relay -n 100 --no-pager\n'
  printf '          sudo journalctl -u caddy -n 100 --no-pager\n'
  printf '\n'
}

# ---------- 启动、健康检查与防火墙（两种模式共用） ----------

detect_health_mode() {
  if command -v curl >/dev/null 2>&1; then
    HEALTH_MODE="curl"
  elif command -v wget >/dev/null 2>&1; then
    HEALTH_MODE="wget"
  elif [ "$INSTALL_MODE" = "native" ]; then
    HEALTH_MODE="binary"
    info "未找到 curl 与 wget，改用 relay 自带的 --healthcheck 探测本机健康接口。"
  else
    HEALTH_MODE="docker"
    info "未找到 curl 与 wget，改用容器健康状态检测（relay 镜像内置 --healthcheck）。"
  fi
}

health_ok() {
  local cid=""
  case "$HEALTH_MODE" in
    curl)
      curl -fsS --max-time 3 -o /dev/null "http://127.0.0.1:21116/api/v1/health" >/dev/null 2>&1
      ;;
    wget)
      wget -q -T 3 -O /dev/null "http://127.0.0.1:21116/api/v1/health" >/dev/null 2>&1
      ;;
    binary)
      "$NATIVE_BIN" --healthcheck --bind 127.0.0.1:21116 >/dev/null 2>&1
      ;;
    docker)
      cid="$(compose_cmd ps -q dsh-pocket-relay 2>/dev/null | sed -n '1p' || true)"
      [ -n "$cid" ] || return 1
      [ "$(docker inspect --format '{{.State.Health.Status}}' "$cid" 2>/dev/null || true)" = "healthy" ]
      ;;
    *)
      return 1
      ;;
  esac
}

print_relay_logs_tail() {
  if [ "$INSTALL_MODE" = "native" ]; then
    if command -v journalctl >/dev/null 2>&1; then
      printf '\n----- journalctl -u dsh-pocket-relay -n 50 -----\n' >&2
      journalctl -u dsh-pocket-relay -n 50 --no-pager >&2 || true
      printf '%s\n' '------------------------------------------------' >&2
    else
      warn "未找到 journalctl，无法读取服务日志；请执行：systemctl status dsh-pocket-relay --no-pager"
    fi
  else
    printf '\n----- docker compose logs --tail=50 -----\n' >&2
    compose_cmd logs --tail=50 >&2 || true
    printf '%s\n' '----------------------------------------' >&2
  fi
}

wait_for_health() {
  local attempt=1
  if [ -z "$HEALTH_MODE" ]; then
    detect_health_mode
  fi
  info "等待中继健康检查通过（最多约 60 秒）：http://127.0.0.1:21116/api/v1/health"
  while [ "$attempt" -le 30 ]; do
    if health_ok; then
      info "中继健康检查通过。"
      return 0
    fi
    if [ "$attempt" -lt 30 ]; then
      sleep 2
    fi
    attempt=$((attempt + 1))
  done
  warn "等待约 60 秒后健康检查仍未通过。"
  print_relay_logs_tail
  if [ "$INSTALL_MODE" = "native" ]; then
    die "中继未就绪。请根据上面的 journalctl 日志排查（常见原因：端口被占用、配置错误、二进制无法启动）；修复后可重新运行安装命令或 --upgrade。"
  else
    die "中继未就绪。请根据上面的日志排查（常见原因：端口被占用、镜像拉取失败、域名或网络配置问题）；修复后可重新运行安装命令或 --upgrade。"
  fi
}

start_stack_docker() {
  detect_health_mode
  info "启动容器（首次运行会拉取镜像）..."
  if ! compose_cmd up -d; then
    warn "docker compose up -d 失败，最近日志："
    compose_cmd logs --tail=50 >&2 || true
    die "启动失败。请根据上面的日志排查；修复后重新运行安装命令（已有 .env 会保留）。"
  fi
  wait_for_health
}

configure_firewall() {
  local active=0 failed=0 rule port ufw_status=""
  if command -v ufw >/dev/null 2>&1; then
    ufw_status="$(LC_ALL=C ufw status 2>/dev/null || true)"
    case "$ufw_status" in
      *"Status: active"*)
        active=1
        info "检测到 ufw 已启用，放行 TCP 80、443 与 UDP 7842、3478、3479 ..."
        for rule in 80/tcp 443/tcp 7842/udp 3478/udp 3479/udp; do
          if ! ufw allow "$rule" >/dev/null 2>&1; then
            failed=1
            warn "ufw 放行 $rule 失败，请手动执行：sudo ufw allow $rule"
          fi
        done
        if [ "$failed" -eq 0 ]; then
          info "ufw 放行规则已添加。"
        fi
        ;;
      *)
        info "检测到 ufw 但未启用，跳过自动放行；如果之后启用 ufw，请放行 TCP 80、443 与 UDP 7842、3478、3479。"
        ;;
    esac
  fi

  if command -v firewall-cmd >/dev/null 2>&1; then
    if firewall-cmd --state >/dev/null 2>&1; then
      active=1
      failed=0
      info "检测到 firewalld 正在运行，永久放行 TCP 80、443 与 UDP 7842、3478、3479 ..."
      for port in 80/tcp 443/tcp 7842/udp 3478/udp 3479/udp; do
        if ! firewall-cmd --permanent --add-port="$port" >/dev/null 2>&1; then
          failed=1
          warn "firewalld 放行 $port 失败，请手动执行：sudo firewall-cmd --permanent --add-port=$port"
        fi
      done
      if ! firewall-cmd --reload >/dev/null 2>&1; then
        failed=1
        warn "firewalld 重载失败，请手动执行：sudo firewall-cmd --reload"
      elif [ "$failed" -eq 0 ]; then
        info "firewalld 放行规则已生效。"
      fi
    else
      info "检测到 firewalld 但未运行，跳过自动放行；如果之后启用 firewalld，请放行 TCP 80、443 与 UDP 7842、3478、3479。"
    fi
  fi

  if [ "$active" -eq 0 ]; then
    info "未检测到已启用的 ufw/firewalld。请到云厂商安全组或主机防火墙手动放行：TCP 80、443 与 UDP 7842、3478、3479（HTTP/3 另需 UDP 443）。"
  fi
  return 0
}

main() {
  parse_args "$@"
  require_root
  trap cleanup EXIT
  init_work_dir
  init_install_paths
  if [ "$ACTION" = "uninstall" ]; then
    if [ "$INSTALL_MODE" = "native" ]; then
      run_uninstall_native
    else
      run_uninstall_docker
    fi
    return 0
  fi
  if [ "$ACTION" = "upgrade" ]; then
    if [ "$INSTALL_MODE" = "native" ]; then
      run_upgrade_native
    else
      run_upgrade_docker
    fi
    return 0
  fi
  if [ "$INSTALL_MODE" = "native" ]; then
    run_install_native
  else
    run_install_docker
  fi
}

main "$@"
