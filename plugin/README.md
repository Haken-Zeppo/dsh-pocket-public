# DSH Pocket Bridge

DSH Pocket Bridge 是 DSH 的桌面插件。它把当前 DSH Web GUI 暴露给已配对的 DSH Pocket 手机，并提供限定在 `fileRoot` 内的文件浏览与传输。启用 Magpie Web 后，手机还可以通过同一套隧道打开这台电脑上的 Magpie 原生 Web UI。插件不读取会话内容，也不解密 DSH 登录；隧道数据只转发到已配置的目标。

## 配置

设置页只有一个目标：**扫码配对**。入口有两处，内容相同：

- DSH **设置 → DSH Pocket**（独立页面，推荐）；
- DSH **插件 → DSH Pocket Bridge** 行上的配置入口。

配对只需两步：

1. 填 **DSH Pocket Relay 服务器地址**：自建 `dsh-pocket-relay` 的 HTTP(S) 根地址，不带 `/api` 路径。没有内置公共实例。
2. 点 **开启并显示二维码**：插件自动生成配对码、打开桥接并保存配置，然后显示二维码。用手机 DSH Pocket 扫码即可绑定。

不需要登录账号，也没有密码输入框。配对码默认由本机随机生成 26 位；需要更换时在「高级设置」里点 **重新生成配对码**，旧码立即失效。

「高级设置」默认收起，包含：配对码、只走中继、设备名称、文件根目录、DSH Web GUI 备用端口、Magpie Web 开关、优先端口、自动启动与自动更新开关。

保存并启用后，插件会在 `127.0.0.1` 的随机端口启动仅回环、一次性 token 的 WebSocket 桥，然后启动 `bin/<platform>-<arch>/dsh-pocket-sidecar`。sidecar 从服务器的 `/api/v1/health` 取得 Relay、QAD、STUN 与固定证书配置，用持久端点身份接受通过配对码鉴权的手机。端点身份就绪后，插件把 `endpointId` 写入当前 profile。启动前插件会先结束上一次运行残留、父进程已退出的同名 sidecar；sidecar 也会在父进程关闭 stdin（进程退出）时自行结束，避免旧端点进程与新桥并存。

二维码内容是 `dshpocket://bind?v=2&endpoint=…&server=…&relayOnly=…&code=…&name=…&exp=…`，两分钟后自动隐藏；修改配对码、服务器地址或「只走中继」会使旧码失效。二维码不发送到服务器、不写入日志、不含 DSH 登录令牌，但包含配对码，请勿外传。

插件还会把 DSH WebApp 自动上报的 Web 端口、设备名称和文件根目录放进 `host-info`，把当前登录链接作为 `login-url` 发到已鉴权的会话。正常无需手工维护 `targetPort`。

## 配置项

可直接编辑当前 profile 中本插件的 `config`。`plugin/cordis.patch.yml` 的默认配置如下：

```yaml
- insert:
    - id: dsh-pocket-bridge
      name: '@haken0302/dsh-pocket-bridge'
      config:
        enabled: false
        relayServerUrl: ''
        relayOnly: false
        sidecarPath: ''
        sidecarAutoUpdate: true
        statePath: ''
        endpointId: ''
        pushGatewayUrl: ''
        pushGatewayToken: ''
        pushGatewayEndpointId: ''
        code: ''
        deviceName: ''
        fileRoot: ''
        allowAllDirectoriesPhones: []
        phoneNames: {}
        targetHost: '127.0.0.1'
        targetPort: 57917
        magpieWebEnabled: true
        magpieWebPort: 3430
        magpieWebAutoStart: true
```

- `relayServerUrl` 必须是 `http://` 或 `https://` 根地址；空白值不能启用桥接。
- `endpointId` 由 sidecar 就绪后自动写入，通常留空即可。
- `code` 是配对码兼访问凭据，由设置页的配对按钮自动生成；留空时无法启用桥接。
- `deviceName` 是扫码和手机设备列表显示的设备名，留空时使用系统主机名。
- `fileRoot` 是手机可浏览和传输文件的根目录，必须是绝对路径；留空时使用当前 DSH 工作区。符号链接指向目录之外时会被拒绝。
- `allowAllDirectoriesPhones` 是允许访问整台电脑目录的已绑定手机编号列表，默认空；`phoneNames` 保存这些手机的显示名。两项都由配置中心的「已绑定手机」页维护，通常不需要手改。
  - 手机首次连上时按鉴权后的端点身份登记到 `<statePath>.phones.json`，界面显示在线状态、首次与最近连接时间。
  - 对某台手机开启「允许访问所有目录」后，该手机的浏览、下载与上传不再限制在 `fileRoot` 内；关闭后立即恢复限制。该权限只影响文件访问范围，不改变配对码或 DSH 登录权限。
  - 解除绑定会把它从 `<statePath>.trusted.json` 白名单移除并断开当前会话，下次连接需要重新扫码或输入配对码。
- `targetPort` 仅在无法自动检测时作为备用值。
- `sidecarAutoUpdate` 控制插件本体与 sidecar 的统一自动更新：启动时检查 npm 上的插件新版本与签名 manifest 中的 sidecar 资产，有新版本时自动应用；本地路径或 Git 安装的插件只更新 sidecar，不自动替换插件代码。
- `sidecarPath`、`statePath` 可覆盖随包 sidecar 和持久身份文件的位置。默认身份文件为 `~/.dsh-pocket/endpoint.secret`，健康缓存为同目录的 `endpoint.secret.health.json`。
- `pushGatewayUrl`、`pushGatewayToken`、`pushGatewayEndpointId` 三项齐全时，`notify-alert` 会另报 Push Gateway 的 `/api/v1/push/event`；`pushGatewayEndpointId` 留空时依次用 `endpointId` 和 sidecar 就绪后的端点 ID。缺任一项时 no-op，上报失败不影响本地隧道通知。
- `magpieWebEnabled` 默认开启：插件自动探测本机 Magpie Web、匹配登录 key，并向手机上报真实可用状态；可用状态变化时会主动推给已连接的手机，不用重连。
  - 端口不用手填：按 `magpieWebPort`（默认 `3430`）→ 环境变量 `MAGPIE_WEB_PORT` → 默认 `3430` 的顺序向外探测相邻端口，找到回 `401/302/303` 的 Magpie Web；手机连的是实际探测到的端口。手动配置的 `magpieWebPort` 只是优先探测的起点。
  - 登录 key 自动匹配：按 `MAGPIE_WEB_KEY` 环境变量 → key 文件（`MAGPIE_WEB_KEY_FILE` 或 `DSH_HOME/magpie-web-key`，默认 `~/.dsh/magpie-web-key`）逐个在候选端口上验证，匹配上哪个就用哪对。
  - `magpieWebAutoStart` 默认开启：没有能匹配 key 的实例时（例如只开着 Magpie 桌面版，网页版没在跑或 key 是随机的），在手机点开 Magpie 时按需用本机 `magpie` 可执行文件（`MAGPIE_BIN` 或常见安装路径 / `PATH`）拉起一个独立的 `magpie web` 实例并复用它的端口和 key。平时只做本机回环探测，不会因为探测而启动进程。
  - 本机没装 Magpie、且当前没有 Magpie Web 在运行时，`magpieWebAvailable` 如实上报 `false`，手机显示「设备端未启用 Magpie Web」。
  - 不想让它碰 Magpie 时在「高级设置」里关闭「启用 Magpie Web」即可完全停用。

## 通知

- 订阅 DSH Host 的授权、问答、失败、完成、定时提醒等事件，生成 `notify-alert`、`notify-live`、`notify-cancel`、`notify-dismiss` 发给手机；正文由手机按 `titleKey` 在本地生成，不带会话正文与工具参数。
- 子智能体的运行、完成与失败不发通知；它发起的审批归到根会话展示，点开落在用户可见的主会话。
- 通知携带会话标题；单问题问答附带问题正文与选项标签，供手机渲染按钮和内联文字回复。
- 手机新连接建立时补发当前实时状态与仍待处理的审批、问答；动作超时、请求被取消或已由桌面处理时发 `notify-dismiss`，手机据此撤下对应通知。

## 安全与限制

- 只转发 TCP；DSH Web GUI 的 HTTP 与 WebSocket 都基于 TCP。
- 文件列表按目录优先、名称排序返回；传输句柄在断开或取消时释放。
- Relay 只转发端到端加密的 QUIC 密文，不解析隧道帧。配对码泄露等同于把本机 DSH Web GUI 暴露给持有者。
- 关闭「只走中继」后的真实直连、切路与回退依赖网络环境，需按实际网络验证。
- 配置入口位于 **设置 → DSH Pocket**，插件页的配置入口打开同一页面。
