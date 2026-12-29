# DSH Pocket 原生传输

`native/pocket-net` 是 Rust 传输库和桌面 sidecar，`native/pocket-mobile` 是供 Android 使用的 JNI `cdylib`。传输核心组合端点、QUIC 打洞、路径切换、配对码握手、回环桥和 DSH 链接消息；固定的第三方传输源码及其许可见 [第三方声明](../THIRD_PARTY_NOTICES.md)。

## 模块

| 模块 | 职责 |
| --- | --- |
| `pocket-net::transport` | 包装 Iroh 传输端点；使用 DSH ALPN，把文本和二进制链接封装为 `ControlMessage::DshLink`，并读取路径与 RTT 统计。 |
| `pocket-net::handshake` | 配对码或受信任节点挑战应答；主机验证成功后才返回成功，客户端收到结果后才返回。 |
| `pocket-net::server` | 读取 `dsh-pocket-relay` 的 `/api/v1/health`，构造 Relay、QAD、STUN 和固定证书配置；`relay_only` 强制中继。 |
| `pocket-net::bridge` | 以一次性 token 连接仅回环 WebSocket，原样转发文本和二进制链接。 |
| `pocket-net::client` | 手机侧端点构造、健康配置读取、连接指定 `EndpointId` 并完成配对码鉴权。 |
| `pocket-net::identity` | 读取或生成并持久化 32 字节端点种子；已有文件不覆盖。 |
| `pocket-net::cutover` | 使用 `DeliveryCursor` 拒绝重复和缺口；`ReplayWindow` 是重放窗口的实现和测试对象。 |
| `src/bin/dsh-pocket-sidecar.rs` | 桌面 sidecar：从 stdin 读取一行 JSON（桥地址、token、配对码、服务器等），认证后连接本机插件桥；stdout 只发送 ready 事件。 |
| `pocket-mobile/src/lib.rs` | JNI `NativePocket.start/sendText/sendBinary/requestUpgrade/close`，事件回调为 `onReady/onPath/onText/onBinary/onClosed`。 |

连接链路：手机 `connect_client` → 读取 health 配置 → Iroh QUIC（Relay 或直连）→ 配对码握手 → 带序号的文本/二进制链接。主机 sidecar 与手机使用同一套会话和 `DshLink` 消息；主机认证成功后通过受 token 保护的回环 WebSocket 交给插件的每连接会话处理器。

## 构建与测试

工具链由根目录 `rust-toolchain.toml` 固定（Rust 1.98.1、Edition 2024）。

```bash
cargo test -p dsh-pocket-net
cargo build --release -p dsh-pocket-net --bin dsh-pocket-sidecar
```

sidecar 输出到 `target/release/`。当前只提供 Windows x64 的打包路径；其他平台需自行构建并填写 `sidecarPath`，或放到插件的 `bin/<platform>-<arch>/` 目录。

回环桥的 Node 测试：

```bash
node plugin/loopback-bridge.test.mjs
node plugin/bridge-session.test.mjs
```

## Android JNI 库

先安装 Android NDK 并设置 `ANDROID_NDK_HOME`，再使用 cargo-ndk 构建应用所需的 ABI：

```bash
cargo ndk -t arm64-v8a -o android/app/src/main/jniLibs build -p dsh-pocket-mobile --release
```

输出为 `android/app/src/main/jniLibs/arm64-v8a/libdsh_pocket_net.so`。Android 工程声明的最小平台为 API 26；Kotlin 编译和 JVM 单测可在 `android/` 下运行 `./gradlew :app:compileDebugKotlin :app:testDebugUnitTest`。

## 真实中继与端到端检查

`real_relay` 测试只在提供可用服务地址时运行：

```bash
DSH_POCKET_RELAY_TEST_HEALTH=http://127.0.0.1:21116 cargo test -p dsh-pocket-net --test real_relay -- --nocapture
```

`live_tunnel` 示例以 `relay_only=true` 连接 `DSH_E2E_HOST_ID`，检查 `ready`、`host-info`、`file-list-result`、`OPEN_ACK` 和到 DSH Web 的 HTTP 响应。运行前从当前 profile 读取主机 EndpointId 与配对码，只放在本地环境变量中：

```bash
DSH_E2E_SERVER=https://relay.example.com \
DSH_E2E_HOST_ID=... \
DSH_E2E_CODE=... \
DSH_E2E_EXPECT_LOGIN_URL=1 \
cargo run -p dsh-pocket-net --example live_tunnel
```

`DSH_E2E_RELAY_ONLY=0` 可允许自动选路。`health_preconfigured` 示例从 `DSH_POCKET_RELAY_TEST_URL` 读取服务地址，只用于诊断 TLS 与健康接口。

## 验证边界

- 验证直连时，同一局域网的主机可能自动选择 `DirectLan`；要验证纯 Relay，需要在受限网络或阻断 UDP 的测试进程中运行。
- 真实手机的相机、输入法、后台恢复和长时间弱网切换需要按设备验证。
