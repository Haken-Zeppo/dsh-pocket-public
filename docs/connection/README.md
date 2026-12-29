# DSH Pocket 绑定与登录流程

手机通过 `DSH Pocket Relay` 找到设备端的 DSH，再用设备发来的登录链接换取本机 Cookie。
本文按实际调用顺序整理：扫码绑定 → 建立隧道 → 自动登录 → 打开 Web GUI。

登录流程的三条规则：

1. **Cookie 是唯一凭据**：`authReady` 由真实的 `dsh-auth-…` Cookie 校验，不直接相信
   档案里持久化的 `authValid`。
2. **不打开未鉴权的页面**：没有通过登录前，不把 WebView 指向远端根地址。
3. **登录失败给原生验证页**：不再向用户展示 DSH 的网页登录页，改用原生的
   「登录未完成」页提供重试、重新扫码和返回原设备的出口。

## 参与方

| 参与方 | 文件 | 职责 |
| --- | --- | --- |
| 设备端插件 | `plugin/index.js`、`plugin/bridge-session.js` | 生成绑定二维码、接收隧道会话、发送 `host-info` 与 `login-url` |
| 手机端状态机 | `PocketViewModel.kt` | 管理 host、连接、登录、页面状态 |
| 手机端隧道 | `TunnelClient.kt` | 本地回环入口 ↔ 传输层 ↔ 设备端 DSH Web |
| 本地代理 | `OfflineProxy.kt`、`RuntimeCacheStore.kt` | 保持 `127.0.0.1:<host.localPort>` 地址不变；在线转发、离线回放 |

`host.localPort` 是 WebView 看到的地址，绑定后不再变化；Cookie、localStorage、IndexedDB
和会话缓存都按这个 origin 隔离。隧道内部另有由 `InternalPortAllocator` 分配的 `listenPort`，
只用于 `OfflineProxy` 与 `TunnelClient` 之间转发。

## 1. 扫码绑定

1. 设备端的 **DSH Pocket Bridge** 设置页点「显示绑定二维码」，生成 v2 绑定链接：
   `dshpocket://bind?v=2&endpoint=…&server=…&relayOnly=…&code=…&name=…&webPort=…&exp=…`。
   二维码两分钟后过期，修改服务器地址、配对码或「只走中继」会使旧码立即失效。
2. 手机走「设置 → 设备 → 绑定新设备」或空设备页的「扫码绑定设备」进入 `QrScannerScreen`；
   扫描结果依次交给 `PocketViewModel.onScanPayload` → `BindLink.parse`。
3. `BindLink.parse` 的结果：
   - `Invalid`：提示「这不是 DSH Pocket 的绑定二维码」。
   - `Expired`：提示二维码已过期，回设备重新生成。
   - `Valid`：先把 payload 转成 `BindCandidate` 并进入 `PocketScreen.BIND` 确认页。
4. `confirmBind` 做最后检查并落档：
   - 同一个 `endpointId` 或同一个配对码已经存在：直接 `selectHost(existing.id)`，不新建档案。
   - 新设备：`LocalPortAllocator.findAvailable` 从 57917 起分配 `localPort`（同时分配
     `magpieLocalPort`）；`DshHost(authValid = false, lastPage = "/")` 写入 `HostStore`。
   - `addHostAndConnect(host)` 先记下绑定前的 active host（`lastHostBeforeBind`），
     再把它设为 active host，然后调用 `connectTo(host)`（非静默）。

绑定二维码里的 `endpointId / serverUrl / relayOnly` 决定走哪条 Relay 与 P2P 路径；
`webPort` 可先作初始 `targetPort`，连上后由 `host-info` 再次校正。

### 1.1 设备端只有扫码一条路

插件配置页是独立的本地网页 `/__dsh-pocket/ui`：**设置 → DSH Pocket** 和插件页的配置入口都打开它。
在 DSH 页面上它以弹层打开，弹层右上角的关闭按钮（或 Esc）回到原页面；直接打开这个地址时页面顶栏有「返回 DSH」按钮。
页面分三段：

1. **配对连接**：填 **DSH Pocket Relay 服务器地址**，点 **一键配对并显示二维码** —— 插件自动生成
   26 位配对码、打开桥接、保存配置并显示限时二维码；
2. **已绑定手机**：查看在线状态、首次与最近连接时间，逐台修改名称、解绑，或开启
   「允许访问所有目录」——开启后该手机的浏览、下载与上传不再限制在 `fileRoot` 内；
3. **高级设置**：配对码（重新生成）、只走中继、设备名称、文件根目录、备用端口、Magpie 等参数。

页面通过同源的 `GET/POST /__dsh-pocket/config`、`POST /__dsh-pocket/qr` 与
`POST /__dsh-pocket/devices` 读写配置和手机权限。

## 2. 建立连接与本地代理

`PocketViewModel.connectTo(host, silent)` 是连接入口：

1. `transportReady = false`，Runtime 模式同时把 `runtimeTransportReady = false`。
2. `ensureProxy(host)` 在 `host.localPort` 启动 `OfflineProxy`；未连上时它只回放缓存，
   连上后 `onTransportReady` 才把 `proxiedPorts[host.id] = listenPort` 接上。
3. `TunnelClient` 用 `code / endpointId / serverUrl` 启动原生传输；就绪顺序是
   `opened → paired（收到 role=client 的 ready）→ notifyTransportReady()`。
4. 设备端在连接握手后立刻发 `host-info`（设备名、webPort、文件根目录、Magpie）和
   `login-url`（当前 DSH 登录链接，只走加密隧道）。

### 2.1 页面启动门控（`canStartPendingPage`）

`pendingUrl` 是「下一步要载入的 WebView 地址」。`maybeStartPendingPage()` 用它决定何时
把 `webUrl` 交给 WebView：

| 模式 | 条件 |
| --- | --- |
| Runtime（默认） | 隧道未就绪：只有该 host 已有有效缓存才允许先从缓存起页；隧道已就绪：必须 `authReady` |
| 非 Runtime | 必须同时 `transportReady && authReady` |

`authReady` 只在 `hasDshAuthCookie(localPort)` 为真时成立（`init`、`selectHost`、
`connectTo` 三处都用 `host.authValid && hasDshAuthCookie(host.localPort)` 计算，不再单独
相信 `authValid`）。这样旧版本遗留的 `authValid = true` 不会让没有 Cookie 的设备被误判为
已登录。

新绑定的设备没有任何缓存，会先停在「正在连接…」的加载画面，等隧道和登录都完成后直接
进入 DSH，不会看到 `503 {"offline":true,"message":"设备离线，当前内容尚未缓存"}` 的
本地 JSON 页面。

`RuntimeCacheStore.hasHostData(hostId)` 以该 host 的 manifest 是否还有 HTTP / WS 条目
判断「有没有缓存」；`runtimeLoadedFromCache` 记录页面是否是在隧道未 ready 时提前从缓存
启动的。隧道 ready 且登录换票完成（`runtimeLoginReady`）之前，Runtime 页面一直按离线回放；
两者都就绪后不重载页面，由 shim 触发 DSH 自己重连。登录令牌换票期间 `OfflineProxy` 对带
token / k 的地址放行，直接从上游换 Cookie。

### 2.2 不缓存登录凭据

`OfflineProxy.saveCacheIfAllowed` 跳过两类响应：

- URL 的 query 带 `token` 或 `k`（`hasAuthSecretQuery`，一次性登录链接）；
- HTML 里含 `id="auth-card"` 的 DSH 登录页（`isDshAuthPage`）。

即使浏览器已经渲染过登录页，下次离线回放也不会再把登录页重新显示出来。若 WebView 仍然
检测到登录页，`reportWebPageAuthRequired(true)` 会把 `authReady = false`、
`host.authValid = false`，并 `runtimeCacheStore.clearHost(hostId)` 清掉该 host 的旧缓存。

## 3. 自动登录

### 3.1 登录链接

设备端 `bridge-session.js` 的 `handleControlMessage('ready', host)` 会：

- 发送 `host-info`；
- 调用 `tokenLoginUrl()`：从 DSH WebApp 的 `webserver/entry-url` 事件取当前带
  `token=` 的入口 URL，发送 `{"type":"login-url","url":"…?token=…"}`。

手机端 `TunnelClient.handleCarrierText` 收到 `login-url` 后调用 `onLoginUrl(raw)`。
`toPhoneLoginUrl(raw, localPort)` 只保留 token，改写成
`http://127.0.0.1:<localPort>/?token=<token>`：WebView 始终面对同一个 origin，Cookie
的 authority 才能对上。

### 3.2 Cookie 与换票

DSH 的浏览器 Cookie 名前缀是 `dsh-auth-<base64url(sha256("127.0.0.1:<port>"))>`
（见 `dshAuthCookieName`）。`hasDshAuthCookie(localPort)` 用来判断这台 host 是否已经
有本机登录态。

`onLoginUrl` 的流程：

1. `shouldLogin` 成立时（有未启动的 `pendingUrl`、页面为空/失败、`needsLoginAfterConnect`、
   `runtimeLoadedFromCache` 或 `!authReady`），记下 `pendingLoginUrl` 并置
   `loginExchangePending = true`。
2. `exchangeLoginToken(login, localPort)` 用 OkHttp 通过本地回环对 `/?token=…` 发 GET
   （`followRedirects(false)`）。DSH 对合法 token 返回 `303` + `Set-Cookie: dsh-auth-…`；
   手机把 Cookie 写入 `CookieManager("http://127.0.0.1:<port>/")` 并 `flush()`。换票期间页面
   仍在离线回放，`OfflineProxy` 对带 token / k 的地址直通上游。最多试 3 次，每次连接/读取
   超时 1.2 秒。
3. 换票成功：`completeLogin(hostId, reloadPage = true)` → `authReady = true`、
   `runtimeLoginReady = true`（同时清掉 `runtimeLoadedFromCache`）、
   `markHostAuthenticated(hostId)`（`authValid = true` 持久化）。如果 `pendingUrl` 还在，
   立即 `maybeStartPendingPage()`；否则 Runtime 页面原地切在线，由 shim 触发 DSH 重连，
   `webReloadKey` 不增加。非 Runtime 模式仍给 `webReloadKey + 1`。
4. 换票失败但已有 Cookie：`completeLogin(hostId, reloadPage = false)`，按现有 Cookie 切在线。
5. 换票失败且没有 Cookie：把 `pendingUrl` 设为带 token 的登录链接并置
   `runtimeLoginReady = true`，由 WebView 自己跟随 DSH 的 303 设置 Cookie。

两项兜底与主流程并行：

- `scheduleAuthFallback(1200ms)`：等 `pendingUrl` 仍在且 `authReady == false` 时，把
  `pendingUrl` 换成 `pendingLoginUrl` 并直接开页。
- `schedulePageStartWatchdog(4000ms)`：连接已经 `transportReady` 但始终没有页面地址时，
  有 `pendingLoginUrl` 才用它开页；没有登录链接时不再打开未鉴权的根地址，直接
  `reportWebPageAuthRequired(true)` 进入原生验证页。

`reportWebPageLoaded()` 只在 `hasDshAuthCookie(host.localPort)` 为真时把
`authValid` 标为 true；登录页加载成功不会被当成已登录。

### 3.3 时序（新设备首次连接）

```text
confirmBind
   │  host 无缓存，authValid=false
   ▼
connectTo(host) ── runtimeTransportReady=false ──▶ 页面门控：hasHostData=false，等待
   │
TunnelClient.start → transportReady → runtimeTransportReady=true
   │                                     页面门控仍等 authReady
   │
login-url 到达 ──▶ hasDshAuthCookie=false ──▶ exchangeLoginToken ──▶ 303 + Set-Cookie
   │
completeLogin(reloadPage=true) → authReady=true
   │
maybeStartPendingPage → webUrl = http://127.0.0.1:<localPort>/
   ▼
WebView 加载已鉴权的 DSH 页面
```

已有 Cookie 的（例如重开 App 或切回已登录 host）：门控允许先用缓存起页；隧道就绪后
等待 login-url 换票成功（`runtimeLoginReady`），随后不重载页面，由 shim 在
`offline.changed=false` 时分派的 `offline` → `online` 事件让 DSH 自己重连并取新数据。

### 3.4 Runtime 页面的在线切换与缓存流回放

- 离线→在线只改 `runtimeLoginReady` / `runtimeTransportReady`，由 `ViewerScreen` 把
  `offline.changed=false` 推给页面。`runtime-shim.js` 在切在线时先派发 `offline` 再派发
  `online`：DSH 的 `ConnectionController` 因此在原地重启连接代并重开所有流，页面不 reload。
- 隧道与登录在页面导航前已就绪时（`canStartRuntimePageOnline`），`maybeStartPendingPage`
  直接以在线态起页（`runtimeOfflineSettled=false`），不走“回放再在线重来”的一圈。
- DSH 的流走 `/api/remote.mux` 的 `open` → `item`/`error`/`end` 帧。回放要求第一条响应
  确实是流的开头：`session/follow` 首帧必须是 `snapshot`，`$events` 首帧必须是 `ready`，
  其余接口看录制时打的 `opening` 标记（shim 在真实 WebSocket 上把每条流的首帧响应标出来，
  存在 `frames.jsonl` 里）。首帧缺失或被淘汰时整条流不回放，避免从半截历史开始触发 DSH 的
  `emitted an entry before its opening cursor`。
- 单帧上限 24 MB（base64），WS 缓存预算默认 48 MB：DSH 的历史快照按 2 轮窗口可达数 MB，
  且随会话增长，上限太低会把快照帧丢掉、只剩后面的 entry。预算内 `frames.jsonl` 只追加，
  触发裁剪时才整文件重写；裁剪优先淘汰非首帧，尽量保留每条流的开头。

## 4. 登录失败：原生验证页

DSH 的网页登录页（`#auth-card`，含「连接到此 Host」「输入登录令牌或链接」「申请配对」）
没有应用侧栏，注入的设备条不会出现。**未登录时 DSH 对根地址返回 401，响应体才是登录页
HTML**；带 `?login=qr` 的登录地址返回 200 的同款页面。因此 `OfflineProxy` 对所有 GET 主文档
HTML 响应（`isHtmlDocumentResponse`，不限状态码）先按 `Content-Encoding` 解码，再用
`isDshAuthPage` 识别；命中就换成 `buildAuthPlaceholderPage()` 的空白占位页并返回 200——
没有标题、没有输入框、没有「连接到此 Host」的卡片，只有一行立刻回报
`DshPocketBridge.authRequired()` 的脚本。只有 200 的正常 HTML 才注入 `AUTH_PROBE_SCRIPT_TAG`
与运行时 shim（`shouldInjectRuntimeShim`）。代理同时不缓存登录页，也不回放历史遗留的
登录页缓存。

WebView 侧还有两道兜底：`onPageFinished` 检查
`document.getElementById('auth-card') !== null`；主文档收到 401
（`onReceivedHttpError`，`isDshAuthHttpError`）也直接回报原生层。两者都通过
`reportWebPageAuthRequired(true)` 把 `webPageAuthRequired` 置为 true——关闭运行时离线模式后
WebView 走直连隧道、不经过代理改写时，靠它们接住登录页。

`onPageFinished` 只在命中 `#auth-card` 时回报 true，不会因为页面没有 `auth-card` 而清除
`webPageAuthRequired`：占位页本身没有登录表单，它靠 bridge 报 true，下一次 `onPageStarted`
才复位。

此时 `ViewerScreen` 用一张全屏的原生 **「登录未完成」** 页面盖住 WebView，并把 WebView 层
整体隐藏（`visible = layer.visible && !state.webPageAuthRequired`），所以网页登录页既不会
被画出来，也没有可点的输入框。页面提供四个出口：

- **重试登录**：`viewModel.retryConnection()` → `connectTo(host)`，重新走完整连接与换票；
- **重新扫码绑定**：`viewModel.openScanner()`；
- **返回之前的设备**：`viewModel.returnToPreviousHost()`，优先按绑定前记住的
  `lastHostBeforeBind` 切回；重开 App 后没有该记录时，退回选择 `lastConnectedAt > 0`
  的最近设备；
- **设备设置**：打开 `SettingsFlow(initialPage = SettingsPage.DEVICES)`，可选设备、
  删除绑定或重新扫码。没有可回的其他设备时，「返回之前的设备」也落到这里。

页面开始加载（`onPageStarted`）或 `selectHost` 切换设备时，`webPageAuthRequired`
复位为 false。`SettingsFlow` 增加 `initialPage` 参数（默认 `SettingsPage.HOME`），
其他入口仍打开设置首页。

## 5. 重开 App / 切换设备

- App 启动：从 `HostStore.load()` 取 active host。若有 host，设置
  `screen=VIEWER`、`pendingUrl = http://127.0.0.1:<port><lastPage>`、
  `authReady = host.authValid && hasDshAuthCookie(host.localPort)`、
  `needsLoginAfterConnect = true`，然后 `connectTo(host, silent = true)`。
  有缓存时可从缓存起页，随后由 `login-url` 换票成功切到在线，DSH 原地重连刷新数据。
- 设备切换：`selectHost(id)` 递增 `runtimeEpoch`（失效旧 WebView 的 bridge 回调），
  选 Runtime 模式设 `pendingPrewarmHostId` 预热新 WebView 层，切换完成后
  `reportWebViewContentReady` 交换可见层。`HostStore` 持久化 activeHostId 与 lastPage。
  常驻池里已在线（`onlineHostIds`）的页面切走后，其 `TunnelClient` 留在 `standbyClients`
  继续保活，页面按 `isLayerRuntimeOffline` 仍算在线；切回命中时直接换回原 `TunnelClient`
  并复用在线态，不调用 `connectTo`，不换 connection generation。隧道断开、被淘汰、删除
  或关闭常驻池时从 `onlineHostIds` 与 `standbyClients` 移除。
- 网络：`onNetworkLost` 设 `networkOffline = true` 并让 Runtime Shim 进入离线回放；
  `onNetworkAvailable` 不打断已存在的 `client`，只在 `transportReady` 时恢复在线状态，
  否则等待 `onTransportReady`。
- `disconnect` 清空 `pendingUrl / pendingLoginUrl / authReady / runtimeTransportReady /
  runtimeLoginReady / runtimeLoadedFromCache / webUrl` 等，回到设备页；`deleteHost` 同样清理
  该 host 的缓存与代理。

## 6. 相关文件

- `android/app/src/main/java/com/dshmobile/pocket/PocketViewModel.kt`：`connectTo`、
  `maybeStartPendingPage`、`onLoginUrl`、`completeLogin`、`reportWebPageAuthRequired`
- `android/app/src/main/java/com/dshmobile/pocket/TunnelClient.kt`：本地监听、控制消息
- `android/app/src/main/java/com/dshmobile/pocket/OfflineProxy.kt`：在线转发与离线缓存回放
- `android/app/src/main/java/com/dshmobile/pocket/RuntimeCacheStore.kt`：`hasHostData`
- `android/app/src/main/java/com/dshmobile/pocket/ViewerScreen.kt`：登录页检测、原生「登录未完成」页
- `android/app/src/main/java/com/dshmobile/pocket/SettingsScreen.kt`：`SettingsFlow(initialPage)`
- `plugin/index.js`：`tokenLoginUrl()`；`plugin/bridge-session.js`：`host-info` / `login-url`
