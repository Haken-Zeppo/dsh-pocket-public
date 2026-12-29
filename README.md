# DSH Pocket 公开组件

本仓库是 DSH Pocket 的公开部分，由私有源码仓库按白名单同步生成（快照式，提交说明里带有私有仓库的提交号）。

包含：

| 目录 | 内容 |
| --- | --- |
| `dsh-pocket-relay/` | 自托管中继服务（GPL-3.0-or-later），含 `install/` 一键安装脚本 |
| `plugin/` | DSH Web GUI 的 Pocket Bridge 插件（npm 包 `@haken0302/dsh-pocket-bridge`） |
| `native/` | 传输层：`pocket-net`（桌面 sidecar 与移动端共用）与 `pocket-mobile`（Android JNI） |
| `third_party/` | 第三方依赖与声明 |

不包含（闭源）：Android 客户端、后台管理服务 admin。

## 安装中继

```bash
sudo bash install.sh --domain relay.example.com
```

详见 [`dsh-pocket-relay/install/README.md`](dsh-pocket-relay/install/README.md)。默认原生 systemd + Caddy，不需要 Docker；需要容器部署时加 `--docker`。

## 发布产物

- 中继二进制、插件包、native sidecar：见本仓库的 GitHub Releases。
- 中继容器镜像：`ghcr.io/Haken-Zeppo/dsh-pocket-relay`。

## 许可

各目录以自身 `LICENSE`/包声明为准；`dsh-pocket-relay` 为 GPL-3.0-or-later。
