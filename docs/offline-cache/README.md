# DSH Pocket 离线缓存架构与无感切换方案

> 最后更新：2026-12-21<br>
> 当前实现：本地提交 `2449a27`，构建通过，113 项单测通过，已实机验证。
>
> 已废弃：MHTML 页面存档方案已按用户决定彻底移除，运行时离线链路见 [offline-runtime/IMPLEMENTATION_PLAN.md](../offline-runtime/IMPLEMENTATION_PLAN.md)。

## 1. 目标

这套方案服务于一个明确目标：

> 用户已经打开过的 DSH 页面，在断网、冷启动、切换会话、恢复联网时，都能继续看、能操作，且没有按钮、没有白屏、没有整页重载。

具体表现为：

- **冷启动不空屏**：先铺开最近一次可离线查看的会话页面。
- **断网无感**：页面内容保留，侧栏可打开，会话可点击。
- **切会话无感**：在离线存档里切会话只替换正文，不重新加载页面。
- **恢复联网无感**：自动撤掉本地存档层，露出一直挂载的在线页，并回到原会话。
- **不依赖截图**：首屏不是图片，而是可交互的本地页面。

---

## 2. 架构总览

### 2.1 两条并行链路

```text
在线链路
  在线 WebView
    ├─ 正常显示 DSH 页面
    ├─ 采集结构化消息
    ├─ 采集完整侧栏列表
    └─ 导出 MHTML 页面存档

离线链路
  OfflineStore / OfflineArchive
    ├─ 分层存储
    ├─ 展开 MHTML 为普通 HTML
    ├─ 合并多个会话正文
    ├─ 注入离线导航脚本
    └─ 作为独立 WebView 层覆盖显示
```

### 2.2 双 WebView 分层

```text
ViewerScreen
  ├─ 在线 WebView
  │    ├─ 始终挂载 webUrl
  │    ├─ 断网时不销毁
  │    └─ 恢复时原样露出
  │
  └─ OfflineArchiveLayer
       ├─ 独立 WebView
       ├─ 加载 file:// 本地 HTML
       ├─ 通过 VISIBLE / GONE 切换
       └─ 不从 Compose 树里摘除
```

恢复联网时只撤掉离线层，在线页不需要重新加载。

### 2.3 关键状态

| 状态 | 作用 |
|---|---|
| `webUrl` | 在线页地址；在线 WebView 只认这个地址 |
| `offlinePreviewUrl` | 当前显示的本地存档地址 |
| `offlinePreviewPinned` | 用户主动从侧栏打开了本地存档 |
| `offlineSessionId` | 离线时正在看的会话 id |
| `restoreSessionId` | 恢复联网后在线页要回到的会话 |
| `webReloadKey` | 只在真正需要刷新在线页时增加；恢复联网不增加 |
| `webPageLoaded` / `webPageVisible` | 控制加载遮罩是否已可撤掉 |
| `networkOffline` | 系统报告无网络，立即进入离线路由 |
| `reconnecting` / `restoring` | 隧道恢复阶段，配合 HTTP 缓存策略 |

---

## 3. 冷启动方案

### 3.1 目标

冷启动时，隧道、鉴权、在线页面都需要时间恢复。方案要求这段时间内用户先看到内容，而不是连接页或加载遮罩。

### 3.2 启动流程

```text
App 启动
  ↓
HostStore 恢复 activeHost 与 lastPage
  ↓
构造 pendingUrl = http://127.0.0.1:<port><lastPage>
  ↓
进入 VIEWER，状态 reconnecting / restoring
  ↓
并行启动：
  ├─ 静默隧道重连
  └─ 读取离线索引并展开最近存档
  ↓
设置 offlinePreviewUrl
  ↓
ViewerScreen 显示本地存档层
  ↓
在线页 ready 后清空 offlinePreviewUrl
  ↓
撤掉存档层，露出在线页
```

### 3.3 实现要点

1. **恢复上次设备**
   - 从 `HostStore` 读取 active host。
   - 用 `lastPage` 拼出本机回环地址。
   - 进入 `VIEWER`，状态为 `restoring / reconnecting`。

2. **静默重连**
   - 冷启动调用 `connectTo(host, silent = true)`。
   - 不打断当前显示内容。
   - 隧道 ready 后再把在线地址交给在线 WebView。

3. **本地存档先铺首屏**
   - 从离线索引中找当前设备最近打开、且有完整存档的会话。
   - 通过 `openInteractiveArchive()` 展开为 `file://` 页面。
   - 设置 `offlinePreviewUrl`。
   - `ViewerScreen` 在 `webUrl == null && offlinePreviewUrl != null` 时显示存档层。

4. **展开缓存复用**
   - 展开结果放在 `cache/offline/view/<hash>-v3/index.html`。
   - `sessions.txt` 记录侧栏列表和存档时间戳签名。
   - 存档和会话列表未变时直接复用，避免冷启动重新解析 MHTML。

5. **在线就绪后无感让位**
   - 隧道与鉴权 ready 后设置 `webUrl`。
   - 清空 `offlinePreviewUrl`。
   - 在线 WebView 加载原页面。
   - 存档层撤掉，页面自然露出。

### 3.4 HTTP 缓存配合

在线 WebView 在以下状态使用 `LOAD_CACHE_ELSE_NETWORK`：

```text
reconnecting || connecting || restoring || !webPageLoaded
```

这样冷启动和重连期间，HTTP 层还能优先复用 WebView 已有缓存。

---

## 4. 在线采集方案

### 4.1 触发时机

在线页面在以下时机调度抓取：

- 页面内容就绪后
- DSH 前端路由变化后
- 会话切换后

抓取延迟 3 秒，避开首帧和滚动，避免序列化 DOM 时掉帧。

### 4.2 结构化抽取

通过 `JS_EXTRACT_OFFLINE_TAIL` 从在线页抽取：

| 字段 | 用途 |
|---|---|
| `sessionId` | 离线会话标识 |
| `title` | 会话标题 |
| `turns` | 轮数 |
| `messages` | 最近 60 条消息纯文本 |
| `sessions` | 完整侧栏会话列表 |
| `ws` | 会话所属工作区 id |

侧栏列表上报在正文判断之前，即使页面仍在“载入历史…”，侧栏也会刷新。

正文写入缓存只看：

```text
turns > 0 || messages.isNotEmpty()
```

不通过“载入历史”文案判断空壳，避免正文里讨论这几个字时误判。

### 4.3 MHTML 存档

页面存档通过 `WebView.saveWebArchive()` 导出。

节流条件：

- 会话切换
- 轮数增长
- 距上次抓取超过 30 秒

只有满足其中之一才重新导出。

导出后交给 `PocketViewModel` gzip 写入 `archives/`。

---

## 5. 本地存储结构

```text
files/offline/
  index.json        # L0 索引
  sidebar.json      # 完整侧栏会话列表
  tails/            # L1 最近消息尾部
  full/             # L1b 置顶/收藏会话完整尾部
  archives/         # L2 gzip MHTML 存档

cache/offline/
  tmp/              # 解压与抓取临时目录
  view/
    shared.css      # 公共样式
    <hash>-v3/
      index.html    # 可交互离线页面
      sessions.txt  # 展开缓存签名
```

### 5.1 索引内容

每条会话记录：

- `hostId`
- `sessionId`
- `path`
- `title`
- `updatedAt`
- `lastOpenedAt`
- `pinned`
- `favorite`
- `turnCount`
- `tailBytes`
- `fullBytes`
- `archiveBytes`

多设备通过 `hostId` 隔离。

### 5.2 预算与淘汰

写入时维护各层字节数。

超过预算时按三级降级：

1. **第一级**：各层数量上限 + 非保护项 LRU。
2. **第二级**：降级保护项，先清非当前会话存档，再清置顶/收藏的完整尾部。
3. **第三级**：只保留索引与当前会话，其余数据全部清掉。

保护项包括：

- 当前会话
- 置顶会话
- 收藏会话
- 最近打开的 3 个会话

低磁盘时直接跳过写入。当前统计里仍保留封面目录字段，但首帧截图写入已移除，首屏不依赖截图。

---

## 6. MHTML 展开与可交互化

### 6.1 为什么必须展开

`WebView.saveWebArchive()` 导出的 MHTML 在 WebView 中作为 sandbox 文档处理，脚本不能执行。

因此离线页要能响应侧栏点击，必须先转换为普通 HTML：

1. 解析 MHTML 分块。
2. 内联 CSS。
3. 图片、字体等资源转 data URI。
4. 删除原页面脚本。
5. 删除 CSP 和 base 标签。
6. 注入离线导航脚本。
7. 注入当前侧栏会话列表。
8. 合并多个会话正文。

### 6.2 共享 CSS

不同会话存档的组件样式几乎完全一致。现在把 CSS 抽到公共文件：

```text
cache/offline/view/shared.css
```

每份 `index.html` 只引用：

```html
<link rel="stylesheet" href="../shared.css">
```

单份存档从约 1.48MB 降到约 487KB。

### 6.3 多会话正文合并

打开存档时，把当前会话和最近打开的若干会话正文合并进同一个文档：

```js
window.__dshPocketSessionBodies = {
  "session-id-1": "<div data-conversation-content>...</div>",
  "session-id-2": "<div data-conversation-content>...</div>"
}
```

合并上限为 8 个会话。

切会话时只替换 `[data-conversation-content]`：

- 不重新加载文档
- 侧栏保持原位
- 输入区保持原位
- 每个会话记录自己的 scrollY
- 未读过的会话滚到最新消息

### 6.4 视口高度处理

MHTML 中的 `html/body` 被序列化成固定 0 高，`vh`、百分比、`px !important` 都可能算成 0。

方案：

```css
html,body{height:var(--dshpocket-vh,0px)}
```

运行时由脚本实测：

```js
var h = window.innerHeight || (window.visualViewport && window.visualViewport.height);
document.documentElement.style.setProperty('--dshpocket-vh', h + 'px');
```

正文和侧栏分别滚动，避免滑侧栏带动背景正文。

---

## 7. 在线切离线方案

### 7.1 网络状态感知

`MainActivity` 注册 `ConnectivityManager.NetworkCallback`：

| 回调 | 处理 |
|---|---|
| `onAvailable` | `viewModel.onNetworkAvailable()` |
| `onLost` | `viewModel.onNetworkLost()` |

`onNetworkLost()` 立即设置：

```text
networkOffline = true
```

不必等隧道超时。

### 7.2 在线页会话点击拦截

当满足以下任一条件时，在线页进入离线路由模式：

```text
offlinePreviewUrl != null ||
reconnecting ||
webPageFailed ||
networkOffline
```

注入脚本会拦截侧栏会话点击：

```text
用户点在线页侧栏会话
  ↓
window.__dshPocketOfflineMode === true
  ↓
preventDefault / stopPropagation
  ↓
DshPocketBridge.openOfflineSession(id)
```

行内“更多”等操作按钮仍交给页面，不误拦。

### 7.3 打开本地存档

`openOfflineSession()` 处理：

1. 按 sessionId 找当前设备的离线会话。
2. 有完整存档 → 打开可交互 `file://` 页面。
3. 只有结构化尾部 → 退化为只读文本视图。
4. 没有缓存 → 提示“联网打开一次就能离线查看”。

打开存档时设置：

```text
offlinePreviewUrl = file://.../index.html#dshpocket-sidebar
offlinePreviewPinned = true
offlineSessionId = sessionId
```

### 7.4 存档层显示

显示规则：

```kotlin
archiveVisible = offlinePreviewUrl != null &&
                 (offlinePreviewPinned || onlineUrl == null)
```

离线层 WebView 设置：

```text
blockNetworkLoads = true
allowFileAccess = true
javaScriptEnabled = true
```

因此离线存档不会访问网络，但本地脚本可以执行。

### 7.5 离线层为什么用 visibility

离线层通过 `VISIBLE / GONE` 切换，不从 Compose 树里摘除。

原因：

- 摘掉 WebView 会让它停在旧帧。
- 再挂回时容易出现假性卡死。
- 仅切 visibility 可以保持在线页状态。

加载本地 URL 前先让 WebView `VISIBLE`，避免 GONE 状态下视口高度为 0 导致白屏。

---

## 8. 离线切会话方案

### 8.1 侧栏列表同步

抓档时侧栏可能全部折叠，存档里没有会话行。

离线脚本用工作区行作模板克隆会话行，并按 `sidebar.json` 的 `ws` 分组挂回正确工作区。

### 8.2 点击会话

点击会话时：

1. 先收起侧栏。
2. 优先调用 `swapConversation(id)` 替换正文。
3. 合并文档里没有该正文时，才回调原生打开另一个存档。

因此大多数情况下：

```text
点会话 → 正文替换 → 页面不重载 → 无白屏
```

### 8.3 滚动记忆

每个会话保存自己的 scrollY：

- 读过一半的会话切回来还在一半。
- 没读过的会话滚到最新消息。

---

## 9. 离线恢复在线方案

### 9.1 目标

恢复联网时用户不需要点“退出离线”，页面自动回到在线，并回到原会话。

### 9.2 网络恢复处理

`onNetworkAvailable()` 处理：

```text
networkOffline = false
```

然后根据连接状态分三种情况：

| 情况 | 处理 |
|---|---|
| 已有等待中的重连 | 取消退避，立刻静默重连 |
| 隧道已 ready | 直接 `resumeOnlineAfterRecovery()` |
| 隧道已断 | `connectTo(host, silent = true)`，`onTransportReady` 后再恢复 |

### 9.3 恢复在线页

`resumeOnlineAfterRecovery()` 设置：

```text
offlinePreviewUrl = null
offlinePreviewPinned = false
webPageFailed = false
webPageLoaded = true
webPageVisible = true
restoreSessionId = offlineSessionId
```

关键点是：**不增加 `webReloadKey`。**

所以在线页不会被整页重载。

### 9.4 回到原会话

恢复后通过 `restoreSessionId` 让在线页点侧栏里的对应会话行：

```js
var row = document.querySelector('[data-row-key="session:<id>"]');
var label = row.querySelector('[class*="title"]') || row;
label.dispatchEvent(new MouseEvent('click', {
  bubbles: true,
  cancelable: true,
  view: window
}));
```

重试时机：

```text
600ms / 1500ms / 3000ms / 5000ms
```

同一 session 只尝试一次，避免每帧重组都点。

这条路径只是前端导航，不刷新页面。

### 9.5 加载遮罩策略

加载遮罩只在“完全没有内容”时出现：

```kotlin
!webPageVisible && !webPageLoaded && !webPageFailed
```

恢复联网时如果在线页内容还在，就不会盖遮罩，避免看起来像卡死。

---

## 10. 关键不变量

实现和后续修改应始终遵守：

1. **在线 WebView 常驻**
   - 断网不销毁。
   - 恢复不重建。

2. **离线层是独立 WebView**
   - 用 visibility 切换。
   - 不从 Compose 树摘除。

3. **恢复联网不增加 `webReloadKey`**
   - 不整页刷新。
   - 不重新 `loadUrl`。

4. **在线页回到会话靠前端点击**
   - 不靠 URL 重载。
   - 不靠重新打开页面。

5. **离线切会话靠 DOM 替换**
   - 只换正文容器。
   - 页面不刷新。

6. **遮罩只在无内容时出现**
   - 断网、重连、已加载页面不盖遮罩。

7. **存档页不依赖外部资源**
   - CSS、图片都内联或 data URI。
   - `blockNetworkLoads = true`。

8. **首屏不依赖截图**
   - 冷启动铺的是可交互本地存档。

---

## 11. 能力边界

| 边界 | 说明 |
|---|---|
| 未打开过的会话 | 无法完整离线查看 |
| 只有结构化尾部 | 退化为只读文本视图 |
| 合并文档会话数 | 上限 8 个 |
| 历史消息 | 只保存当前已渲染窗口，不主动滚动加载 |
| 低磁盘 | 跳过写入 |
| 超预算 | 按 LRU 淘汰，保护当前/置顶/收藏/最近会话 |
| 多设备 | 按 `hostId` 隔离 |

---

## 12. 实机验证清单

| 场景 | 预期 | 当前结果 |
|---|---|---|
| 联网启动 | 在线页正常显示 | 通过 |
| 开飞行模式 | 页面内容保留，无遮罩 | 通过 |
| 飞行模式下打开侧栏 | 侧栏正常展开 | 通过 |
| 断网点会话 | 进入本地存档 | 通过 |
| 存档里切会话 | 正文更新，页面不重载 | 通过 |
| 正文上下滚动 | 正常 | 通过 |
| 侧栏滚动 | 独立滚动，不带动背景 | 通过 |
| 恢复联网 | 自动回在线页，不停留遮罩 | 通过 |
| 恢复后会话 | 回到断网前会话 | 通过 |

---

## 13. 代码落点

| 模块 | 文件 |
|---|---|
| 冷启动恢复、网络回调、离线上报、恢复策略 | [PocketViewModel.kt](../../android/app/src/main/java/com/dshmobile/pocket/PocketViewModel.kt#L248) |
| 生命周期与 ConnectivityManager | [MainActivity.kt](../../android/app/src/main/java/com/dshmobile/pocket/MainActivity.kt#L127) |
| 双层渲染、抓取调度、JS 注入、恢复会话 | [ViewerScreen.kt](../../android/app/src/main/java/com/dshmobile/pocket/ViewerScreen.kt#L172) |
| 在线结构化抽取脚本 | [ViewerScreen.kt](../../android/app/src/main/java/com/dshmobile/pocket/ViewerScreen.kt#L2505) |
| 在线离线会话路由脚本 | [ViewerScreen.kt](../../android/app/src/main/java/com/dshmobile/pocket/ViewerScreen.kt#L1731) |
| 分层存储、预算淘汰、展开缓存 | [OfflineStore.kt](../../android/app/src/main/java/com/dshmobile/pocket/OfflineStore.kt#L85) |
| MHTML 展开、共享 CSS、正文合并、离线侧栏脚本 | [OfflineArchive.kt](../../android/app/src/main/java/com/dshmobile/pocket/OfflineArchive.kt#L168) |
| 离线存档层 WebView | [OfflineSessionScreen.kt](../../android/app/src/main/java/com/dshmobile/pocket/OfflineSessionScreen.kt#L41) |

---

## 14. 一句话总结

> 当前方案把“离线缓存”做成了在线页面的本地可交互副本：冷启动先铺副本，联网后无感让位；断网时用副本继续浏览，恢复后撤掉副本回到一直挂着的在线页，全程不重载、不白屏、不需要用户点按钮。
