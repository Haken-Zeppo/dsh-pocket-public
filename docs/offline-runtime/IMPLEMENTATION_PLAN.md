# DSH Pocket 原版本地运行实施方案

> 版本：2026-12-21<br>
> 目标：让 DSH 官方前端在手机端原样运行；联网自动更新本地缓存；离线使用最新缓存 JS/CSS/HTML 和数据；保留 Pocket 自有增强功能。
>
> 实施说明：当前实现由 OfflineProxy 在本地 HTTP 层完成静态资源与 API 的缓存/回放（含 HTML 注入），并缓存 DSH 的 JSON RPC POST 响应、按当前请求重写 rpcId。Runtime Shim 专注 WebSocket 接管：按 remote.mux 的 open/streamId 语义回放逻辑流帧，并维护离线状态；没有 androidx.webkit 依赖。

---

## 1. 目标与边界

### 1.1 产品目标

当前 App 的长期目标不是“离线看一份相似页面”，而是：

> **离线时继续运行 DSH 官方前端 JS，由本地缓存驱动官方组件渲染；联网时自动拉取官方最新页面资源和数据，不需要我们改 DSH 源码。**

具体表现：

- 官方页面改版后，联网打开一次，下次离线运行的就是新版页面。
- 离线时页面 DOM、样式、组件、滚动行为都来自 DSH 官方前端。
- 会话列表、消息历史、WebSocket 更新由本地缓存接管。
- Pocket 自有功能继续保留：下载按钮、文件卡片下载、左侧栏设备切换、设置入口、侧栏手势、输入增强等。
- 断网和恢复联网不重载页面、不白屏、不需要用户点退出离线。

### 1.2 必须保留的 Pocket 增强

以下功能不是 DSH 官方页面的一部分，必须作为独立增强层保留：

| 功能 | 当前实现 |
|---|---|
| 会话页下载按钮 | `JS_INSTALL_DOWNLOAD_HOOK` |
| 文件卡片下载 | `JS_INSTALL_FILE_CARD_DOWNLOADS` |
| 左侧栏设备切换与设置入口 | `JS_INSTALL_DEVICE_BAR` |
| 侧栏开合状态同步 | `JS_INSTALL_SIDEBAR_WATCH` |
| 侧栏左右滑动 | `JS_INSTALL_SIDEBAR_DRAG` |
| 输入框焦点保护 | `JS_INSTALL_FOCUS_GUARD` |
| 粘贴规范化 | `JS_INSTALL_PASTE_NORMALIZER` |
| 回车发送 | `JS_INSTALL_ENTER_SEND` |
| 图片预览状态监听 | `JS_INSTALL_IMAGE_PREVIEW_WATCH` |

这些注入入口目前集中在 [ViewerScreen.kt](../../android/app/src/main/java/com/dshmobile/pocket/ViewerScreen.kt#L1167)。

### 1.3 明确不做什么

- 不把 DSH 源码复制到仓库里维护。
- 不解析 DSH 业务 JSON 字段。
- 不硬编码会话列表、消息结构、工作区字段。
- 不再保留 MHTML 展开副本实现，旧解析、存档、离线会话路由与设置入口全部删除。
- 不用 Service Worker 作为 WebSocket 方案。

说明：Service Worker 不能拦截 WebSocket，Chromium 的 Web Platform Test 明确验证 WebSocket 握手不会被 Service Worker 拦截：[Service Worker: WebSocket handshake channel is not intercepted](https://chromium.googlesource.com/chromium/src/+/7bdce74f0626abfbd7ac81fdd70c622966b2cd0a/third_party/WebKit/LayoutTests/external/wpt/service-workers/service-worker/websocket.https.html#1)。

---

## 2. 总体架构

### 2.1 分层

```text
WebView
  │  http://127.0.0.1:<host.localPort>
  ▼
OfflineProxy（Pocket 本地透明代理）
  │
  ├─ 联网：转发到 TunnelClient 内部监听端口
  │
  ├─ 联网旁路缓存：
  │    ├─ HTML / JS / CSS / 图片 / 字体
  │    ├─ fetch / XHR 原始响应
  │    └─ WebSocket 帧序列
  │
  └─ 离线：
       ├─ 静态资源从本地缓存返回
       ├─ API 请求从本地缓存返回
       └─ WebSocket 由本地假连接回放缓存帧
```

页面内还有两层注入：

```text
官方 DSH 前端
  ↑ 文档起始阶段注入
Pocket Runtime Shim
  ├─ fetch / XHR / WebSocket 接管
  ├─ 读写本地缓存
  └─ 暴露稳定 Native bridge
  ↑ DOM 就绪 / SPA 路由变化后注入
Pocket UI Enhancements
  ├─ 下载按钮
  ├─ 文件卡片下载
  ├─ 左侧栏设备条
  ├─ 设置入口
  ├─ 侧栏手势与状态同步
  └─ 输入、粘贴、焦点、图片预览增强
```

### 2.2 关键原则

1. **WebView 地址和端口不变**
   - 继续访问 `http://127.0.0.1:<host.localPort>`。
   - 当前登录 Cookie 名称按 authority（含端口）生成，见 [PocketViewModel.kt](../../android/app/src/main/java/com/dshmobile/pocket/PocketViewModel.kt#L55)。
   - 换端口会破坏 Cookie、localStorage、IndexedDB 和 origin 隔离。

2. **缓存原始响应，不缓存业务解释**
   - 静态资源按 URL 缓存原始字节。
   - API 按 URL + method 缓存原始响应。
   - WebSocket 按连接 URL 缓存原始帧。
   - 不解析 DSH 业务字段，官方改字段后我们不用改代码。

3. **运行时接管与 UI 增强分层**
   - Runtime Shim 不依赖 DSH DOM。
   - UI Enhancements 依赖 DOM，但要可重入、可降级、可独立维护。

4. **唯一运行时链路**
   - Runtime 链路是唯一离线运行链路，不再保留 MHTML fallback。
   - 功能开关只用于开发期比较在线直连与 Runtime 模式；关闭开关时没有离线能力，也不会回到页面存档。

---

## 3. 组件设计

### 3.1 OfflineProxy

职责：

- 监听 `host.localPort`，这是 WebView 看到的地址。
- 联网时把 socket 透明转发到 TunnelClient 内部端口。
- 离线时处理本地请求：
  - 静态资源：从 RuntimeCacheStore 返回。
  - API GET：从 RuntimeCacheStore 返回缓存响应。
  - WebSocket：由 Runtime Shim 在页面内接管，Proxy 不需要伪装 WS。
- 观察联网流量并记录缓存。

建议新增文件：

```text
android/app/src/main/java/com/dshmobile/pocket/OfflineProxy.kt
```

关键接口：

```kotlin
class OfflineProxy(
    private val publicPort: Int,
    private val upstreamPort: Int,
    private val cache: RuntimeCacheStore,
    private val offlineState: () -> Boolean,
) : AutoCloseable {
    fun start()
}
```

转发策略：

```text
socket accepted on publicPort
  ↓
offline?
  ├─ no  → connect upstreamPort and pipe bytes both ways
  └─ yes → 交给本地响应逻辑
```

注意：

- 静态资源和 API 的响应观察可以在 Proxy 层做，也可以在 JS Shim 层做。
- 第一阶段建议 JS Shim 记录 API 响应，Proxy 只负责静态资源缓存与转发。
- 这样能先验证官方前端能否从缓存数据启动，避免一开始写完整 HTTP 解析代理。

### 3.2 TunnelClient 内部监听端口

当前 `TunnelClient` 直接监听 `localPort`，见 [TunnelClient.kt](../../android/app/src/main/java/com/dshmobile/pocket/TunnelClient.kt#L39)。

改造为：

```text
host.localPort      → WebView / OfflineProxy 对外端口，保持不变
tunnel.listenPort   → TunnelClient 实际监听端口，内部动态分配
```

实现建议：

- 给 `TunnelClient` 增加 `listenPort` 参数。
- `startLocalListener(SERVICE_DSH, listenPort)` 使用新端口。
- `localPort` 继续用于：
  - 登录 URL 转换
  - Cookie 检查
  - authority 一致性
- `listenPort` 可从 `LocalPortAllocator` 分配，排除所有 `host.localPort`。

启动顺序：

```text
1. 分配 listenPort
2. 启动 TunnelClient 监听 listenPort
3. 启动 OfflineProxy 监听 host.localPort
4. WebView 继续访问 host.localPort
```

TunnelClient 已有“未 ready 时挂起 socket、ready 后 drain”的机制，见 [TunnelClient.kt](../../android/app/src/main/java/com/dshmobile/pocket/TunnelClient.kt#L88)，所以 Proxy 提前转发不会丢连接。

### 3.3 RuntimeCacheStore

职责：

- 按 host 隔离缓存。
- 保存静态资源、API 响应、WebSocket 帧。
- 维护 manifest、预算、LRU、低磁盘保护。
- 对 JS bridge 提供同步读取能力。

建议新增文件：

```text
android/app/src/main/java/com/dshmobile/pocket/RuntimeCacheStore.kt
```

目录结构：

```text
files/pocket-runtime/
  hosts/
    <hostId>/
      manifest.json
      assets/
        <sha256>
      api/
        <sha256>
      ws/
        <connectionHash>/
          frames.jsonl
```

manifest 示例：

```json
{
  "version": 1,
  "hostId": "...",
  "entries": [
    {
      "kind": "asset",
      "url": "http://127.0.0.1:4310/assets/index-abc.js",
      "method": "GET",
      "contentType": "application/javascript",
      "file": "assets/abc123",
      "etag": "...",
      "lastModified": "...",
      "fetchedAt": 1760000000000,
      "lastUsedAt": 1760000000000,
      "bytes": 123456
    }
  ]
}
```

缓存 key：

```text
sha256(hostId + "|" + method + "|" + urlWithoutFragment)
```

API 响应需要保留：

- status
- headers 子集：`content-type`, `etag`, `last-modified`, `cache-control`
- raw body bytes

WebSocket 帧记录：

```json
{"seq":1,"direction":"in","data":"base64...","at":1760000000000}
```

预算：

- 复用或扩展 `OfflineCacheConfig`，见 [OfflineCacheConfig.kt](../../android/app/src/main/java/com/dshmobile/pocket/OfflineCacheConfig.kt#L10)。
- 新增建议配置：
  - `runtimeCacheLimitMb`
  - `runtimeAssetMaxMb`
  - `runtimeApiMaxMb`
  - `runtimeWsMaxMb`
  - `runtimeTtlDays`
- 保留低磁盘保护与自动淘汰。

### 3.4 RuntimeBridge

职责：

- 给页面内 Runtime Shim 提供 Native 能力。
- 必须是稳定接口，不含 DSH 业务字段。

建议新增文件：

```text
android/app/src/main/java/com/dshmobile/pocket/RuntimeBridge.kt
```

接口：

```kotlin
@JavascriptInterface
fun isOffline(): Boolean

@JavascriptInterface
fun cacheHttp(
    url: String,
    method: String,
    status: Int,
    headersJson: String,
    bodyBase64: String,
)

@JavascriptInterface
fun getCachedHttp(url: String, method: String): String?

@JavascriptInterface
fun recordWsOpen(url: String)

@JavascriptInterface
fun recordWsFrame(url: String, direction: String, dataBase64: String)

@JavascriptInterface
fun getWsFrames(url: String): String?

@JavascriptInterface
fun getCachedAsset(url: String): String?
```

传输大 body 时优先用 `WebViewCompat.addWebMessageListener` 的异步 reply，避免大字符串同步返回造成卡顿。若先用 `addJavascriptInterface`，需要限制单次 body 大小并分片。

### 3.5 Runtime Shim

前端资源：

```text
android/app/src/main/assets/pocket/runtime-shim.js
```

注入时机：

- 当前离线 Gradle 缓存没有 `androidx.webkit`，不增加无法离线构建的依赖。
- OfflineProxy 对同源主文档 HTML 响应注入 `<script src="/__pocket/runtime-shim.js"></script>`，放在 `<head>` 最前面，保证在页面脚本前执行。
- 注入时处理 gzip/deflate、Content-Length、ETag 与 Last-Modified；缓存保存的是已注入并重写头的 HTML。
- `/__pocket/runtime-shim.js` 由 OfflineProxy 直接返回 assets 内容，不经过隧道。

Runtime Shim 职责：

```text
1. 保存原生 fetch / XMLHttpRequest / WebSocket
2. 在线时旁路写入缓存
3. 离线时从缓存返回
4. 暴露 window.__dshPocketRuntime
5. 不操作 DSH DOM
```

#### fetch 接管

在线：

```js
const response = await originFetch(input, init);
cloneAndCache(url, method, response);
return response;
```

离线：

```js
const cached = await bridge.getCachedHttp(url, method);
return new Response(cached.bodyBytes, {
  status: cached.status,
  headers: cached.headers,
});
```

规则：

- GET / HEAD 才缓存和回放。
- POST / PUT / DELETE 离线时返回 503 或明确错误，不伪造成功。
- `data:`、`blob:`、`file:` 放过。
- `/__dsh-pocket/account/*` 等 Pocket 自有接口单独处理，不按普通 DSH API 缓存。
- 带 token 的一次性登录 URL 不缓存。

#### XMLHttpRequest 接管

如果 DSH 前端仍使用 XHR，必须同样包一层：

- `open()` 记录 method + url。
- `send()` 在线时读取 `responseText/response` 并缓存。
- 离线时直接构造缓存响应并触发 `readystatechange/load`。

#### WebSocket 接管

在线：

```text
new WebSocket(url, protocols)
  → 创建原生 WebSocket
  → 注册内部 message 监听记录入站帧
  → 覆盖实例 send() 记录出站帧
```

离线：

```text
new WebSocket(url, protocols)
  → 返回 FakeWebSocket
  → readyState: CONNECTING → OPEN
  → 按顺序回放缓存的入站帧
  → 保持 OPEN，避免 DSH 前端显示连接断开
```

FakeWebSocket 必须实现：

- `url`
- `protocol`
- `readyState`
- `bufferedAmount`
- `binaryType`
- `onopen` / `onmessage` / `onerror` / `onclose`
- `addEventListener` / `removeEventListener` / `dispatchEvent`
- `send`
- `close`

回放策略：

- 先按 connection URL 精确匹配。
- 没有精确匹配时按 path 匹配。
- 只回放 `direction=in` 的帧。
- `direction=out` 的帧用于后续做请求/响应配对，不在首版使用。
- 帧之间可保留原始时间间隔，避免前端状态跳变。

### 3.6 UI Enhancements

建议新增前端资源：

```text
android/app/src/main/assets/pocket/ui-enhancements.js
```

职责：

- 承载当前所有 Pocket UI 注入。
- 与 Runtime Shim 分开。
- DOM ready 后执行。
- SPA 路由变化后重新挂载。
- 依赖 Native bridge，不直接访问网络。

注册时机：

```text
document-start:
  runtime-shim.js

DOMContentLoaded / onPageCommitVisible / onPageFinished:
  ui-enhancements.js

MutationObserver:
  DOM 变化后重新 mount UI enhancements
```

必须可重入：

```js
if (window.__pocketUiEnhancementsInstalled) return;
window.__pocketUiEnhancementsInstalled = true;
```

DOM 节点重挂载要 separate：

```js
window.__pocketUiEnhancementsMount = function() {
  installDownloadHooks();
  installDeviceBar();
  installSettingsEntry();
  installSidebarWatch();
  installSidebarDrag();
  installInputEnhancements();
};
```

选择器策略：

1. 优先 `data-*`
2. 再 ARIA / role
3. 再语义标签
4. class 子串作为兜底

任何增强找不到锚点时安静返回，不影响官方页面。

---

## 4. 在线与离线流程

### 4.1 在线流程

```text
WebView 打开 http://127.0.0.1:<host.localPort>
  ↓
OfflineProxy 转发到 TunnelClient listenPort
  ↓
TunnelClient 通过隧道访问电脑 DSH Web GUI
  ↓
Runtime Shim 观察 fetch/XHR 响应并写入 RuntimeCacheStore
  ↓
OfflineProxy / WebView HTTP Cache 保存静态资源
  ↓
WebSocket 帧经 Runtime Shim 记录
```

官方改版自动更新：

```text
官方 HTML/JS/CSS 文件名或内容变化
  ↓
WebView 在线请求新 URL 或新响应
  ↓
RuntimeCacheStore 按 URL 写入新内容
  ↓
下次离线运行新版本
```

### 4.2 断网流程

```text
NetworkCallback.onLost
  ↓
networkOffline = true
  ↓
Runtime Shim 通过 bridge.isOffline() 读到离线
  ↓
后续 fetch/XHR 从缓存返回
  ↓
新 WebSocket 使用 FakeWebSocket 回放缓存帧
  ↓
已有在线 WebSocket 尽量保持现有连接状态
```

要求：

- 不销毁 WebView。
- 不重载页面。
- 不弹出“连接断开”提示。
- Pocket UI Enhancements 继续工作。

### 4.3 恢复联网流程

```text
NetworkCallback.onAvailable
  ↓
静默重连 TunnelClient
  ↓
transportReady
  ↓
networkOffline = false
  ↓
Runtime Shim 后续请求恢复真实 fetch/XHR/WebSocket
  ↓
页面不重载
```

恢复策略：

- 已存在的 FakeWebSocket 不强制关闭，可在下一次前端重建连接时切回真实 WS。
- 如果前端长期不重建 WS，可通过桥接通知页面主动重连，但不能重载页面。
- 该点需要在验证阶段重点观察。

### 4.4 冷启动离线流程

```text
App 启动
  ↓
恢复 host.localPort 与 lastPage
  ↓
启动 OfflineProxy 监听 host.localPort
  ↓
TunnelClient 可暂未 ready
  ↓
WebView 加载原地址
  ↓
OfflineProxy 从 RuntimeCacheStore 返回缓存 HTML/JS/CSS
  ↓
document-start Runtime Shim 接管 fetch/XHR/WebSocket
  ↓
官方 DSH 前端从本地缓存启动
  ↓
Pocket UI Enhancements 挂载
```

验收重点：

```text
飞行模式冷启动
  → 官方 DSH 页面启动
  → 显示缓存会话列表和消息
  → 左侧栏设备条存在
  → 设置入口存在
  → 下载按钮存在
```

---

## 5. 改造清单

### 5.1 新增文件

```text
android/app/src/main/java/com/dshmobile/pocket/OfflineProxy.kt
android/app/src/main/java/com/dshmobile/pocket/RuntimeCacheStore.kt
android/app/src/main/java/com/dshmobile/pocket/RuntimeBridge.kt
android/app/src/main/java/com/dshmobile/pocket/PocketScriptLoader.kt
android/app/src/main/assets/pocket/runtime-shim.js
android/app/src/main/assets/pocket/ui-enhancements.js
docs/offline-runtime/IMPLEMENTATION_PLAN.md
```

### 5.2 修改文件

| 文件 | 改动 |
|---|---|
| `TunnelClient.kt` | 支持独立 `listenPort` |
| `PocketViewModel.kt` | 管理 OfflineProxy、RuntimeCacheStore、runtime offline 状态 |
| `ViewerScreen.kt` | 接入 document-start 注入；保留 UI 增强；WebView URL 不变 |
| `MainActivity.kt` | 网络回调保持，增加 runtime offline 状态同步 |
| `build.gradle` | 增加 `androidx.webkit` |
| `OfflineCacheConfig.kt` | 增加 runtime 缓存预算配置 |
| 设置页相关文件 | 展示 runtime 缓存占用与清理入口 |

### 5.3 依赖

```gradle
implementation "androidx.webkit:webkit:<version>"
```

建议：

- 至少 `1.9.0`，因为该版本引入 document-start 注入能力。
- 实际版本以当前离线 Gradle 缓存中已有版本为准。
- 如果离线环境没有该依赖，先 vendor 或走 HTML 注入过渡方案。

---

## 6. 分阶段实施

### 阶段 0：增加功能开关

目标：开发期可对比在线直连与 Runtime 模式，不提供 MHTML fallback。

新增：

```text
runtimeOfflineModeEnabled = false
```

行为：

- false：只走在线直连，没有离线能力。
- true：启用 OfflineProxy + Runtime Shim。
- 默认 true；实机验证失败时关闭开关只回到在线直连。

验收：

```text
开关关闭时现有功能完全不受影响
```

### 阶段 1：TunnelClient 端口拆分

目标：WebView 地址不变，TunnelClient 监听内部端口。

步骤：

1. `TunnelClient` 增加 `listenPort`。
2. `startLocalListener` 使用 `listenPort`。
3. `PocketViewModel.connectTo()` 分配 `listenPort`。
4. 不接 OfflineProxy，直接让 WebView 暂时继续访问原端口的转发链路，或先让 Proxy 纯转发。

验收：

```text
在线登录正常
Cookie 正常
页面地址不变
隧道重连正常
```

### 阶段 2：OfflineProxy 纯转发

目标：Proxy 只做透明转发，不缓存。

步骤：

1. Proxy 监听 `host.localPort`。
2. 转发到 TunnelClient `listenPort`。
3. 支持断线关闭 socket。
4. 支持 App 退出时 close。

验收：

```text
在线页面与未加 Proxy 时一致
WS 正常
下载正常
登录正常
```

### 阶段 3：RuntimeCacheStore + fetch/XHR 缓存

目标：缓存静态资源和 API 原始响应。

步骤：

1. 实现 RuntimeCacheStore。
2. 实现 RuntimeBridge。
3. 接入 document-start 注入。
4. Runtime Shim 只接管 fetch/XHR。
5. 在线缓存，离线回放。

验收：

```text
联网打开会话
飞行模式
页面不再报接口错误
会话列表和消息由缓存渲染
```

### 阶段 4：WebSocket 接管

目标：离线时保持官方前端连接状态。

步骤：

1. 在线记录 WS 帧。
2. 离线 FakeWebSocket 回放。
3. 处理 onopen/onmessage/onclose。
4. 处理重连策略。

验收：

```text
断网后无“连接丢失”提示
会话内容仍由官方组件渲染
恢复联网后不刷新页面即可恢复真实连接
```

### 阶段 5：冷启动离线运行

目标：飞行模式下从本地缓存启动官方前端。

步骤：

1. Proxy 离线时直接服务缓存 HTML/JS/CSS。
2. Runtime Shim 离线回放 API/WS。
3. UI Enhancements 挂载。

验收：

```text
飞行模式冷启动
官方页面正常启动
显示缓存数据
Pocket 增强功能存在
```

### 阶段 6：UI Enhancements 迁移

目标：把当前 Kotlin 字符串脚本迁移为独立 JS 资源。

步骤：

1. 拆出 `ui-enhancements.js`。
2. 下载、设备条、设置、侧栏、输入、图片预览逐项迁移。
3. 每项保留 guard 与 mount 函数。
4. 用 MutationObserver 重挂载。

验收：

```text
下载按钮仍在
左侧栏设备切换仍在
设置入口仍在
侧栏手势仍在
输入增强仍在
```

### 阶段 7：彻底移除旧 MHTML 方案

目标：只保留 Runtime 一条离线链路。

步骤：

1. 删除 MHTML 解析、shared.css、多会话正文合并、离线导航脚本与 OfflineArchiveLayer。
2. 删除 OfflineStore 的存档/尾部/封面数据结构和设置入口。
3. 删除 PocketViewModel 与 ViewerScreen 中所有存档预览、离线会话、file:// 路径。
4. 清理测试与文档，只验证 Runtime 链路。

验收：

```text
仓库内不再存在 MHTML 运行链路
构建与单测通过
用户无感
```

---

## 7. 验证矩阵

| 场景 | 通过标准 |
|---|---|
| 联网启动 | 官方页面正常，Cookie 正常 |
| 官方改版 | 联网打开后，离线运行新版 JS/CSS |
| 断网 | 页面不白屏，不报接口错误 |
| 断网点会话 | 官方前端渲染缓存会话 |
| 离线切会话 | 不重载页面 |
| 离线 WebSocket | 不出现连接丢失提示 |
| 恢复联网 | 不重载，恢复真实数据 |
| 飞行模式冷启动 | 官方前端从本地缓存启动 |
| 下载按钮 | 在线可用；离线有明确降级提示 |
| 设备切换 | 左侧栏设备条存在并可切换 |
| 设置入口 | 左侧栏设置入口存在 |
| 多设备 | 缓存与 Cookie 隔离 |
| 低磁盘 | 不写爆磁盘，按 LRU 淘汰 |
| 缓存清理 | 设置页可清理 runtime 缓存 |

---

## 8. 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| `androidx.webkit` 离线依赖不可用 | 无法用 document-start API | 先 vendor 或用 Proxy 注入同源脚本过渡 |
| WebSocket 回放与前端状态机不匹配 | 页面显示连接异常 | 记录完整帧序列；必要时按 send/reply 配对；失败回退 MHTML |
| 官方 DOM 改版导致 UI 增强失效 | 下载/设备条/设置消失 | 选择器分级；增强失败静默降级；Native 兜底入口 |
| 缓存体积过大 | 占磁盘 | 分 host、分类型预算；LRU；低磁盘保护 |
| API 响应带动态 token | 离线回放失效 | 不缓存一次性 token URL；敏感 header 单独处理 |
| 离线 POST 被伪造成功 | 用户误以为消息已发送 | 明确返回离线错误，不伪造成功 |
| 端口拆分影响登录 | 登录失败 | WebView 地址与 authority 保持不变，Cookie 检查继续用 host.localPort |
| 多设备 origin 冲突 | 缓存串设备 | 所有缓存 key 带 hostId |
| 页面 CSP 阻止注入脚本 | Shim 不执行 | 优先 document-start API；备用同源脚本注入 |

---

## 9. 完成定义

只有同时满足以下条件，才算新方案完成：

1. 官方 DSH 前端在离线状态由本地缓存 JS/CSS/HTML 启动。
2. 官方改版后联网打开一次，离线自动运行新版页面。
3. 会话列表、消息历史、WebSocket 更新由缓存驱动，官方文档组件渲染。
4. 断网、恢复联网、切会话均无白屏、无重载、无按钮。
5. 下载按钮、文件卡片下载、左侧栏设备切换、设置入口等 Pocket 增强全部保留。
6. 缓存按 host 隔离，有预算、LRU、低磁盘保护和清理入口。
7. 旧 MHTML 方案代码、设置入口与文档完全移除，无 fallback。
8. 实机验证矩阵全部通过。

---

## 10. 一句话总结

> 把 App 从“离线页面副本”升级为“官方 DSH 前端的本地运行容器”：WebView 地址不变，OfflineProxy 负责在线转发和离线供给，Runtime Shim 接管 fetch/XHR/WebSocket，UI Enhancements 保留 Pocket 自有功能，所有缓存保存原始响应，因此官方改版后联网自动更新、离线自动运行最新版。
