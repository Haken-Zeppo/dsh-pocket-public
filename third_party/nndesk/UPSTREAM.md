# nnDesk transport snapshot

来源：<https://github.com/kongweiguang/nndesk>  
提交：`1219a3ccede648e330a98b5df29a1a064bdb4d97`（`0.1.31`）  
许可：`GPL-3.0-or-later`，完整许可见 [LICENSE](LICENSE)。

这里复制了传输栈的依赖闭包：

- `crates/domain`
- `crates/protocol`
- `crates/application`
- `crates/transport`

原仓库的根 `Cargo.toml` 是完整工作区；本项目的根 [Cargo.toml](../../Cargo.toml) 将这四项和 `native/pocket-net` 编入同一 workspace，沿用其版本、特性和依赖锁定。上游原锁文件保存在 [Cargo.lock.upstream](Cargo.lock.upstream)，用于核对原版本。

没有复制 `nndesk-ui`、`nndesk-desktop`、`nndesk-host`、`nndesk-media`、`nndesk-infrastructure`、`xtask`。这些 crate 提供远程桌面 UI、媒体、账号持久化和业务编排，不属于 DSH Pocket 的网络适配范围。

本地只有四个上游文件带 DSH 适配补丁；传输算法、打洞预算与切路状态机源码未改：

1. `crates/transport/Cargo.toml`：删除未启用的可选 `str0m` 依赖，把 `webrtc-host` 保留为空特性。
   DSH Pocket 不编译浏览器 WebRTC 桥，启用该特性不会得到远程桌面桥。
2. `crates/protocol/src/frame.rs`：`PROTOCOL_ALPN` 改为 `dshpocket/1`，`APP_PROTOCOL_ALPN` 改为
   `dshpocket-app/1`，让 TLS 层的 ALPN 与 nnDesk 自身隔离。
3. `crates/protocol/src/control.rs`：在枚举末尾追加 `ControlMessage::DshLink { payload: Vec<u8> }`
   （判别子 76），把 `MAX_CONTROL_MESSAGE_DISCRIMINANT` 改为 76，并限制 `payload` 不超过 2 MiB。
   DSH 链接消息因此走 nnDesk 原有的控制流切换栅栏、累计确认与有界重放，而不是新开普通 bulk 流。
   `required_feature_bit` 保持基础值 0，因为该变体只在两端都使用 DSH ALPN 的 fork 会话中出现。
4. `crates/transport/src/discovery.rs`：把 mDNS 服务名从 `nndesk` 改为 `dshpocket`，
   避免与同机 nnDesk 互相发现；mDNS 是否启用由 DSH 的端点配置决定（只走 Relay 时关闭，
   允许直连时开启）。

除这四个文件外，当前 vendor 内容与固定上游提交相同。`SHA256SUMS.txt` 在每次修改后覆盖列出的
vendored 文件；代码注释不记录修改史，补丁说明只放在本文档和集成记录中。

`SHA256SUMS.txt` 记录当前 vendored 文件的哈希，可按以下 PowerShell 片段复核：

```powershell
Get-Content third_party/nndesk/SHA256SUMS.txt |
  ForEach-Object { $h, $p = $_ -split '  ', 2; (Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash.ToLower() -eq $h }
```

运行测试和构建的命令见 [native/README.md](../../native/README.md)。
