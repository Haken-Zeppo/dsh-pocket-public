(() => {
  'use strict'

  const messages = {
    en: {
      pageTitle: 'DSH Pocket Configuration',
      pageSubtitle: 'Pair phones, manage access, and tune the local bridge',
      skipToContent: 'Skip to main content',
      backToDsh: 'Back to DSH',
      refresh: 'Refresh',
      navLabel: 'Configuration sections',
      navPair: 'Pairing',
      navDevices: 'Paired phones',
      navAdvanced: 'Advanced',
      navGuide: 'Guide',
      endpointId: 'Endpoint ID',
      notReady: 'Not ready yet',
      statusReady: 'Bridge on, endpoint ready',
      statusWaiting: 'Bridge on, waiting for endpoint',
      statusOff: 'Bridge off',
      pairTitle: 'Pairing',
      pairIntro: 'Enter your Relay address, then enable the bridge and show the phone pairing code.',
      relayServerUrl: 'DSH Pocket Relay server URL',
      relayServerHint: 'HTTP(S) root of your self-hosted Relay server. Required for first pairing.',
      pairNow: 'Enable and show QR code',
      pairHint: 'Generates a pairing code if needed, saves the bridge settings, and opens a timed QR code.',
      qrTitle: 'Scan to pair',
      qrIntro: 'In DSH Pocket on your phone, tap “Bind a device” and scan this code.',
      qrTimeLeft: 'Hides in',
      qrWarning: 'The QR code contains the pairing code. Do not share it.',
      refreshQr: 'Refresh QR code',
      hideQr: 'Hide QR code',
      devicesTitle: 'Paired phones',
      devicesIntro: 'Manage names, directory access, and bindings for paired phones.',
      allowAllIntro: 'With “Allow all directories” off, a phone can only access the file root. Turning it on lets that phone browse other directories on this computer. Enable only for phones you trust.',
      allowAllDirectories: 'Allow access to all directories',
      allowAllHint: 'Applies to this phone immediately.',
      online: 'Online',
      offline: 'Offline',
      firstSeen: 'First seen',
      lastSeen: 'Last seen',
      phoneModel: 'Phone model',
      osVersion: 'System',
      appVersion: 'App version',
      deviceUnknown: 'Device details appear after the phone connects.',
      unknown: 'Unknown',
      unnamedPhone: 'Unnamed phone',
      rename: 'Rename',
      unbind: 'Unbind',
      renameLabel: 'Phone name',
      renameSave: 'Save name',
      cancel: 'Cancel',
      unbindTitle: 'Unbind this phone?',
      unbindConfirm: '“{name}” will lose its pairing with this computer. Its saved directory access ends immediately.',
      unbindOk: 'Unbind phone',
      devicesEmptyTitle: 'No paired phones yet',
      devicesEmptyHint: 'Scan the pairing QR code on your phone. Paired devices will appear here.',
      goPair: 'Go to pairing',
      advancedTitle: 'Advanced settings',
      advancedIntro: 'Pairing code, network route, file root, and local service options.',
      code: 'Pairing code',
      codeHint: 'Generated locally and stored in plain text in this profile. Treat it like a password.',
      showCode: 'Show code',
      hideCode: 'Hide code',
      regenerateCode: 'New code',
      relayOnly: 'Force Relay only',
      relayOnlyHint: 'Keep this on when the phone and this computer cannot reach each other directly.',
      deviceName: 'Computer name',
      deviceNameHint: 'Shown on the phone after binding. Leave empty to use the system hostname.',
      fileRoot: 'File root directory',
      fileRootHint: 'Leave empty to use the current DSH workspace. Browsing and transfers stay inside this directory.',
      targetPort: 'DSH Web GUI port (fallback)',
      targetPortHint: 'Detected automatically. Used only when automatic detection is unavailable.',
      magpieWebEnabled: 'Enable Magpie Web',
      magpieWebEnabledHint: 'Discover local Magpie Web and show the Magpie entry in the phone Plugins tab.',
      magpieWebPort: 'Preferred Magpie Web port',
      magpieWebPortHint: 'Checked first during discovery. Defaults to 3430.',
      magpieWebAutoStart: 'Start Magpie Web when not running',
      magpieWebAutoStartHint: 'Start a local instance on demand when the phone opens Magpie.',
      sidecarAutoUpdate: 'Auto-update',
      sidecarAutoUpdateHint: 'Check the plugin package and its signed Sidecar on startup, and apply newer versions automatically.',
      guideTitle: 'How to use DSH Pocket',
      guideIntro: 'No public Relay is bundled. Deploy your own DSH Pocket Relay, then pair it with your phone by QR code.',
      guideStep1Title: '1. Deploy a Relay on your Linux server',
      guideStep1Body: 'Point a domain at the server public IP and open TCP 80/443 plus UDP 7842, 3478, 3479 (80 for certificate issuance, 443 for HTTPS and /relay, UDP for QAD and STUN). The default native mode uses systemd and Caddy; add --docker for containers.',
      guideStep1Note: 'The installer prints the Relay URL https://<domain> and upgrade/uninstall commands. Wait for DNS to propagate before certificate issuance.',
      guideStep2Title: '2. Pair in this plugin',
      guideStep2Body: 'Open “Pairing”, enter the Relay root URL printed by the installer (for example https://relay.example.com, without /api), and click “Enable and show QR code”.',
      guideStep3Title: '3. Scan on your phone',
      guideStep3Body: 'Install DSH Pocket on your phone, tap “Bind a device” and scan the QR code. You can then open the DSH Web GUI, browse and transfer files, use Magpie Web, and receive session notifications. Direct connections are preferred, with Relay as fallback.',
      guideInstallDocs: 'Relay installation guide',
      guideOpenRelease: 'Android release page',
      checkTitle: 'Save check',
      checkPass: 'All checks passed. Ready to save.',
      checkFail: '{count} field(s) need attention before saving.',
      checkRelay: 'Relay address',
      checkRelayMissing: 'Enter an http:// or https:// server URL',
      checkCode: 'Pairing code',
      checkCodeReady: 'Set ({length} characters)',
      checkCodeMissing: 'Generate a pairing code in Advanced settings',
      checkRoot: 'File root',
      checkRootInvalid: 'Enter an absolute path or leave it empty',
      checkPorts: 'Ports',
      checkFix: 'Fix',
      checkSave: 'Save effect',
      checkEffect: 'Saving applies these values to the local bridge.',
      save: 'Save configuration',
      saving: 'Saving…',
      discard: 'Discard changes',
      dirty: 'Unsaved changes',
      clean: 'All changes saved',
      readOnly: 'This configuration is read-only.',
      loading: 'Loading configuration…',
      unavailable: 'Configuration is unavailable in this profile.',
      rejected: 'The host rejected the change. Check the values and try again.',
      saveError: 'Could not save:',
      deviceError: 'Could not update the phone:',
      qrError: 'Could not create the QR code:',
      conflict: 'The configuration changed elsewhere. Your draft was kept; use Discard changes to load the latest values.',
      errCode: 'Use 6–128 letters, digits, underscores, or hyphens.',
      errFileRoot: 'Enter an absolute path, or leave it empty.',
      errTargetPort: 'Port must be a whole number from 1 to 65535.',
      errMagpiePort: 'Port must be a whole number from 1 to 65535.',
      errRelayServer: 'Enter a valid http:// or https:// server URL without a query string.',
      summaryTitle: 'Connection summary',
      summaryBridge: 'Bridge',
      summaryPhones: 'Paired phones',
      summaryCode: 'Pairing code',
      summaryFileRoot: 'File root',
      summaryFoot: 'Saving applies the configuration to the local bridge. Phone permission changes take effect immediately.',
      enabled: 'On',
      disabled: 'Off',
      codeSet: 'Configured',
      codeMissing: 'Not set',
      workspaceRoot: 'DSH workspace',
      phonesValue: '{total} paired, {online} online',
      savedEnabled: 'Configuration saved. Bridge is on.',
      savedDisabled: 'Configuration saved. Bridge is off.',
      deviceUpdated: 'Phone updated.',
      deviceUnbound: 'Phone unbound.',
    },
    zh: {
      pageTitle: 'DSH Pocket 配置中心',
      pageSubtitle: '配对手机、管理目录权限与本机桥接设置',
      skipToContent: '跳到主要内容',
      backToDsh: '返回 DSH',
      refresh: '刷新',
      navLabel: '配置分区',
      navPair: '配对连接',
      navDevices: '已绑定手机',
      navAdvanced: '高级设置',
      navGuide: '使用指南',
      endpointId: '端点 ID',
      notReady: '尚未就绪',
      statusReady: '桥接已开启，端点已就绪',
      statusWaiting: '桥接已开启，等待端点身份',
      statusOff: '桥接已关闭',
      pairTitle: '配对连接',
      pairIntro: '填好中继地址，一键开启桥接并显示手机可扫描的二维码。',
      relayServerUrl: 'DSH Pocket Relay 服务器地址',
      relayServerHint: '自建 Relay 服务的 HTTP(S) 根地址，首次配对必填。',
      pairNow: '一键配对并显示二维码',
      pairHint: '必要时自动生成配对码，保存桥接设置后展示限时二维码。',
      qrTitle: '扫码配对',
      qrIntro: '在手机 DSH Pocket 中点「绑定设备」，扫描这个二维码。',
      qrTimeLeft: '自动隐藏倒计时',
      qrWarning: '二维码含配对码，请勿外传。',
      refreshQr: '刷新二维码',
      hideQr: '收起二维码',
      devicesTitle: '已绑定手机',
      devicesIntro: '管理已配对手机的名称、目录权限与绑定关系。',
      allowAllIntro: '「允许访问所有目录」关闭时，手机只能访问文件根目录；开启后可浏览这台电脑上的其他目录。请仅对信任的手机开启。',
      allowAllDirectories: '允许访问所有目录',
      allowAllHint: '对该手机立即生效。',
      online: '在线',
      offline: '离线',
      firstSeen: '首次连接',
      lastSeen: '最近连接',
      phoneModel: '手机型号',
      osVersion: '系统版本',
      appVersion: '客户端版本',
      deviceUnknown: '手机连接后显示设备信息。',
      unknown: '暂无记录',
      unnamedPhone: '未命名手机',
      rename: '重命名',
      unbind: '解绑',
      renameLabel: '手机名称',
      renameSave: '保存名称',
      cancel: '取消',
      unbindTitle: '解绑这台手机？',
      unbindConfirm: '「{name}」将失去与这台电脑的配对关系，已授予的目录权限会立即失效。',
      unbindOk: '确认解绑',
      devicesEmptyTitle: '还没有绑定的手机',
      devicesEmptyHint: '先用手机扫描配对二维码，绑定成功后设备会出现在这里。',
      goPair: '去配对',
      advancedTitle: '高级设置',
      advancedIntro: '配对码、网络路径、文件根目录与本地服务选项。',
      code: '配对码',
      codeHint: '本机随机生成，以明文保存在当前 profile 中，请像密码一样保管。',
      showCode: '显示配对码',
      hideCode: '隐藏配对码',
      regenerateCode: '重新生成',
      relayOnly: '只走中继',
      relayOnlyHint: '手机与这台电脑无法直连时保持开启。',
      deviceName: '设备名称',
      deviceNameHint: '扫码后显示在手机上；留空则使用系统主机名。',
      fileRoot: '文件根目录',
      fileRootHint: '留空使用当前 DSH 工作区，文件浏览和传输只会在此目录内进行。',
      targetPort: 'DSH Web GUI 端口（备用）',
      targetPortHint: '插件会自动读取 DSH 端口；仅在自动检测不可用时使用。',
      magpieWebEnabled: '启用 Magpie Web',
      magpieWebEnabledHint: '自动发现本机 Magpie Web，并在手机「插件」页提供 Magpie 入口。',
      magpieWebPort: 'Magpie Web 优先端口',
      magpieWebPortHint: '自动探测时最先检查的端口，默认 3430。',
      magpieWebAutoStart: '未运行时自动启动 Magpie Web',
      magpieWebAutoStartHint: '没有可用实例时，在手机打开 Magpie 自动拉起本机服务。',
      sidecarAutoUpdate: '自动更新',
      sidecarAutoUpdateHint: '启动时检查插件本体与已签名的 Sidecar，有新版本时自动更新。',
      guideTitle: '使用指南',
      guideIntro: '项目不内置公共中继。先部署自己的 DSH Pocket Relay，再与手机扫码配对。',
      guideStep1Title: '1. 在自有 Linux 服务器一键部署中继',
      guideStep1Body: '域名解析指向服务器公网 IP，放行 TCP 80/443 与 UDP 7842、3478、3479（80 用于证书签发，443 为 HTTPS 与 /relay，UDP 用于 QAD 和 STUN）。默认 systemd + Caddy，不需要 Docker；加 --docker 走容器。',
      guideStep1Note: '安装完成后输出中继地址 https://<域名> 与升级/卸载命令。证书签发前需先让域名解析生效。',
      guideStep2Title: '2. 在插件中配对',
      guideStep2Body: '打开「配对连接」，填入安装输出的中继根地址（如 https://relay.example.com，不带 /api），点「一键配对并显示二维码」。',
      guideStep3Title: '3. 手机扫码绑定',
      guideStep3Body: '在手机安装 DSH Pocket 后点「绑定设备」扫码。之后可打开 DSH Web GUI、浏览和传输文件、访问 Magpie Web 并接收会话通知；直连可用时自动走直连，否则经中继。',
      guideInstallDocs: '中继安装文档',
      guideOpenRelease: 'Android 发布页',
      checkTitle: '保存检查',
      checkPass: '配置校验通过，可以保存。',
      checkFail: '有 {count} 项需要修正后才能保存。',
      checkRelay: 'Relay 地址',
      checkRelayMissing: '请填写 http:// 或 https:// 服务器地址',
      checkCode: '配对码',
      checkCodeReady: '已设置（{length} 位）',
      checkCodeMissing: '请在高级设置中生成配对码',
      checkRoot: '文件根目录',
      checkRootInvalid: '请填写绝对路径或留空',
      checkPorts: '端口设置',
      checkFix: '去修正',
      checkSave: '保存影响',
      checkEffect: '保存后配置将应用到本机桥接。',
      save: '保存配置',
      saving: '正在保存…',
      discard: '放弃修改',
      dirty: '有未保存的修改',
      clean: '所有修改已保存',
      readOnly: '当前配置为只读。',
      loading: '正在读取配置…',
      unavailable: '当前 profile 无法使用此配置页。',
      rejected: 'Host 拒绝了修改，请检查填写内容后重试。',
      saveError: '保存失败：',
      deviceError: '更新手机设置失败：',
      qrError: '生成二维码失败：',
      conflict: '配置在别处已更新，你的草稿仍保留。可点「放弃修改」载入最新配置。',
      errCode: '配对码应为 6–128 位字母、数字、下划线或连字符。',
      errFileRoot: '请输入绝对路径，或留空。',
      errTargetPort: '端口必须是 1–65535 的整数。',
      errMagpiePort: '端口必须是 1–65535 的整数。',
      errRelayServer: '请输入不含查询串的 http:// 或 https:// 服务器根地址。',
      summaryTitle: '连接摘要',
      summaryBridge: '桥接状态',
      summaryPhones: '已绑定手机',
      summaryCode: '配对码',
      summaryFileRoot: '文件根目录',
      summaryFoot: '保存配置会应用到本机桥接。已绑定手机的权限变更立即生效。',
      enabled: '已开启',
      disabled: '已关闭',
      codeSet: '已设置',
      codeMissing: '未设置',
      workspaceRoot: 'DSH 工作区',
      phonesValue: '{total} 台，{online} 台在线',
      savedEnabled: '配置已保存，桥接已开启。',
      savedDisabled: '配置已保存，桥接已关闭。',
      deviceUpdated: '手机设置已更新。',
      deviceUnbound: '手机已解绑。',
    },
  }

  const defaults = {
    relayServerUrl: '',
    relayOnly: false,
    deviceName: '',
    fileRoot: '',
    targetPort: 57917,
    magpieWebEnabled: true,
    magpieWebPort: 3430,
    magpieWebAutoStart: true,
    sidecarAutoUpdate: true,
  }
  const CONFIG_FIELDS = [
    'enabled', 'relayServerUrl', 'relayOnly', 'code',
    'deviceName', 'fileRoot', 'targetPort', 'magpieWebEnabled', 'magpieWebPort', 'magpieWebAutoStart', 'sidecarAutoUpdate',
  ]
  const PLACEHOLDER_CODE = 'CHANGE-ME-SECRET'
  const DRAFT_KEY = 'dsh-pocket-config-draft'

  function pickLocale() {
    const candidates = [
      new URLSearchParams(location.search).get('lang'),
      globalThis.__DSH_LOCALE__,
      document.documentElement.dataset.dshLocale,
      globalThis.localStorage?.getItem('dsh-locale'),
      navigator.language,
    ]
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && /^en\b/i.test(candidate.trim())) return 'en'
    }
    return 'zh'
  }

  const locale = pickLocale()
  const t = (key, vars) => {
    const template = messages[locale][key] || messages.zh[key] || key
    return vars ? template.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? '')) : template
  }

  const $ = id => document.getElementById(id)
  const dateFormat = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })

  function asDraft(value) {
    const source = value && typeof value === 'object' ? value : {}
    return {
      enabled: source.enabled === true,
      relayServerUrl: typeof source.relayServerUrl === 'string' ? source.relayServerUrl : defaults.relayServerUrl,
      relayOnly: source.relayOnly === true,
      code: typeof source.code === 'string' && source.code !== PLACEHOLDER_CODE ? source.code : '',
      deviceName: typeof source.deviceName === 'string' ? source.deviceName : '',
      fileRoot: typeof source.fileRoot === 'string' ? source.fileRoot : '',
      targetPort: String(source.targetPort ?? defaults.targetPort),
      magpieWebEnabled: source.magpieWebEnabled !== false,
      magpieWebPort: String(source.magpieWebPort ?? defaults.magpieWebPort),
      magpieWebAutoStart: source.magpieWebAutoStart !== false,
      sidecarAutoUpdate: source.sidecarAutoUpdate !== false,
    }
  }

  function toPayload(draft) {
    return {
      enabled: draft.enabled === true,
      relayServerUrl: draft.relayServerUrl.trim().replace(/\/+$/, ''),
      relayOnly: draft.relayOnly === true,
      code: draft.code.trim(),
      deviceName: draft.deviceName.trim(),
      fileRoot: draft.fileRoot.trim(),
      targetPort: Number(draft.targetPort),
      magpieWebEnabled: draft.magpieWebEnabled === true,
      magpieWebPort: Number(draft.magpieWebPort),
      magpieWebAutoStart: draft.magpieWebAutoStart !== false,
      sidecarAutoUpdate: draft.sidecarAutoUpdate !== false,
    }
  }

  function validateDraft(draft) {
    const errors = {}
    let server = null
    try {
      server = new URL(draft.relayServerUrl.trim())
    } catch {}
    if (!server || !['http:', 'https:'].includes(server.protocol) || !server.hostname || server.search || server.hash) {
      errors.relayServerUrl = t('errRelayServer')
    }
    if (!/^[A-Za-z0-9_-]{6,128}$/.test(draft.code.trim())) errors.code = t('errCode')
    const fileRoot = draft.fileRoot.trim()
    const absoluteRoot = /^[A-Za-z]:[\\/]/.test(fileRoot) || fileRoot.startsWith('/') || fileRoot.startsWith('\\\\')
    if (fileRoot && (fileRoot.includes('\0') || !absoluteRoot)) errors.fileRoot = t('errFileRoot')
    if (!/^\d+$/.test(String(draft.targetPort).trim()) || !Number.isInteger(Number(draft.targetPort)) || Number(draft.targetPort) < 1 || Number(draft.targetPort) > 65535) {
      errors.targetPort = t('errTargetPort')
    }
    if (!/^\d+$/.test(String(draft.magpieWebPort).trim()) || !Number.isInteger(Number(draft.magpieWebPort)) || Number(draft.magpieWebPort) < 1 || Number(draft.magpieWebPort) > 65535) {
      errors.magpieWebPort = t('errMagpiePort')
    }
    return errors
  }

  function makePairingCode() {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
    const bytes = new Uint8Array(26)
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
      globalThis.crypto.getRandomValues(bytes)
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
    }
    let code = ''
    for (const byte of bytes) code += alphabet[byte % alphabet.length]
    return code
  }

  function formatCountdown(milliseconds) {
    const total = Math.max(0, Math.ceil(milliseconds / 1000))
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
  }

  function formatTime(value) {
    if (value === null || value === undefined || value === '') return t('unknown')
    const date = typeof value === 'number'
      ? new Date(value < 1e12 ? value * 1000 : value)
      : new Date(value)
    return Number.isNaN(date.getTime()) ? String(value) : dateFormat.format(date)
  }

  function endpointReady(endpointId) {
    return /^[A-Za-z0-9_-]{8,128}$/.test(String(endpointId || '').trim())
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) },
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      const error = new Error(data.error || `HTTP ${response.status}`)
      error.status = response.status
      throw error
    }
    return data
  }

  const state = {
    values: {},
    baselineKey: '',
    draft: asDraft({}),
    status: { enabled: false, endpointId: '', activeSessions: 0, phones: [] },
    writable: true,
    loading: true,
    saving: false,
    conflict: false,
    notice: null,
    section: 'pair',
    qr: null,
    qrTimer: null,
    showCode: false,
    editingPhoneId: null,
    confirmingUnbindId: null,
    phonesBusy: false,
    savedAt: null,
  }

  function isDirty() {
    return JSON.stringify(toPayload(state.draft)) !== state.baselineKey
  }

  function saveDraftStorage() {
    try {
      if (isDirty()) {
        sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ baselineKey: state.baselineKey, draft: state.draft }))
      } else {
        sessionStorage.removeItem(DRAFT_KEY)
      }
    } catch {}
  }

  function restoreDraftStorage() {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY)
      if (!raw) return false
      const saved = JSON.parse(raw)
      if (!saved || saved.baselineKey !== state.baselineKey || !saved.draft) return false
      state.draft = asDraft(saved.draft)
      return true
    } catch {
      return false
    }
  }

  function setNotice(kind, text, showDiscard = false) {
    state.notice = text ? { kind, text, showDiscard } : null
    renderNotice()
  }

  function renderNotice() {
    const box = $('global-notice')
    if (!state.notice) {
      box.hidden = true
      return
    }
    box.hidden = false
    box.className = `notice${state.notice.kind ? ` notice--${state.notice.kind}` : ''}`
    box.setAttribute('role', state.notice.kind === 'error' ? 'alert' : 'status')
    $('global-notice-text').textContent = state.notice.text
    $('notice-discard').hidden = !state.notice.showDiscard
  }

  function localize() {
    document.documentElement.lang = locale
    document.title = t('pageTitle')
    for (const node of document.querySelectorAll('[data-i18n]')) {
      node.textContent = t(node.dataset.i18n)
    }
    for (const node of document.querySelectorAll('[data-i18n-attr]')) {
      for (const pair of node.dataset.i18nAttr.split(',')) {
        const [attr, key] = pair.split(':')
        if (attr && key) node.setAttribute(attr.trim(), t(key.trim()))
      }
    }
    $('relayServerUrl').placeholder = 'https://relay.example.com'
  }

  function renderStatus() {
    const status = state.status || {}
    const endpoint = String(status.endpointId || state.values.endpointId || '').trim()
    const pill = $('bridge-state')
    if (status.enabled !== true) {
      pill.className = 'state-pill'
      pill.textContent = t('statusOff')
    } else if (endpointReady(endpoint)) {
      pill.className = 'state-pill is-on'
      pill.textContent = t('statusReady')
    } else {
      pill.className = 'state-pill is-waiting'
      pill.textContent = t('statusWaiting')
    }
    $('topbar-endpoint').textContent = endpoint || t('notReady')
    $('topbar-endpoint').title = endpoint || t('notReady')
    $('rail-endpoint').textContent = endpoint || t('notReady')
  }

  function renderSummary() {
    const phones = Array.isArray(state.status.phones) ? state.status.phones : []
    const online = phones.filter(phone => phone.online === true).length
    $('summary-enabled').textContent = state.status.enabled === true ? t('enabled') : t('disabled')
    $('summary-endpoint').textContent = String(state.status.endpointId || state.values.endpointId || '').trim() || t('notReady')
    $('summary-phones').textContent = t('phonesValue', { total: phones.length, online })
    $('summary-code').textContent = state.draft.code.trim() ? t('codeSet') : t('codeMissing')
    $('summary-root').textContent = state.draft.fileRoot.trim() || t('workspaceRoot')
    const count = $('rail-device-count')
    count.hidden = phones.length === 0
    count.textContent = String(phones.length)
  }

  function renderFields() {
    const draft = state.draft
    $('relayServerUrl').value = draft.relayServerUrl
    $('code').value = draft.code
    $('code').type = state.showCode ? 'text' : 'password'
    $('code-toggle').textContent = t(state.showCode ? 'hideCode' : 'showCode')
    $('deviceName').value = draft.deviceName
    $('fileRoot').value = draft.fileRoot
    $('targetPort').value = draft.targetPort
    $('magpieWebPort').value = draft.magpieWebPort
    for (const [id, value] of [
      ['relayOnly', draft.relayOnly],
      ['magpieWebEnabled', draft.magpieWebEnabled],
      ['magpieWebAutoStart', draft.magpieWebAutoStart],
      ['sidecarAutoUpdate', draft.sidecarAutoUpdate],
    ]) {
      $(id).setAttribute('aria-checked', value === true ? 'true' : 'false')
    }
    for (const id of ['relayServerUrl', 'code', 'deviceName', 'fileRoot', 'targetPort', 'magpieWebEnabled', 'magpieWebPort', 'magpieWebAutoStart', 'sidecarAutoUpdate']) {
      $(id).disabled = state.loading || state.saving || !state.writable
    }
    for (const id of ['code-toggle', 'code-regenerate', 'relayOnly']) {
      $(id).disabled = state.loading || state.saving || !state.writable
    }
    $('pair-now').disabled = state.loading || state.saving || !state.writable
    $('qr-refresh').disabled = state.loading || state.saving || !state.writable
  }

  function renderValidation() {
    const errors = validateDraft(state.draft)
    for (const name of ['relayServerUrl', 'code', 'fileRoot', 'targetPort', 'magpieWebPort']) {
      const error = $(`error-${name}`)
      const input = $(name)
      error.textContent = errors[name] || ''
      error.hidden = !errors[name]
      input.setAttribute('aria-invalid', errors[name] ? 'true' : 'false')
    }
    const list = $('check-list')
    list.replaceChildren()
    const rows = [
      {
        label: t('checkRelay'),
        ok: !errors.relayServerUrl,
        value: errors.relayServerUrl || toPayload(state.draft).relayServerUrl || t('checkRelayMissing'),
        jump: errors.relayServerUrl ? 'relayServerUrl' : null,
      },
      {
        label: t('checkCode'),
        ok: !errors.code,
        value: errors.code || t('checkCodeReady', { length: state.draft.code.trim().length }),
        jump: errors.code ? 'advanced' : null,
      },
      {
        label: t('checkRoot'),
        ok: !errors.fileRoot,
        value: errors.fileRoot || state.draft.fileRoot.trim() || t('workspaceRoot'),
        jump: errors.fileRoot ? 'fileRoot' : null,
      },
      {
        label: t('checkPorts'),
        ok: !errors.targetPort && !errors.magpieWebPort,
        value: errors.targetPort || errors.magpieWebPort || `${state.draft.targetPort.trim()} / ${state.draft.magpieWebPort.trim()}`,
        jump: errors.targetPort ? 'targetPort' : (errors.magpieWebPort ? 'magpieWebPort' : null),
      },
      {
        label: t('checkSave'),
        advisory: true,
        value: t('checkEffect'),
      },
    ]
    for (const row of rows) {
      const li = document.createElement('li')
      li.className = `check-item${row.advisory ? ' is-advisory' : (row.ok ? '' : ' is-block')}`
      const mark = document.createElement('span')
      mark.className = 'check-mark'
      mark.textContent = row.advisory ? 'i' : (row.ok ? '✓' : '!')
      const label = document.createElement('span')
      label.className = 'check-label'
      label.textContent = `${row.label}:`
      const value = document.createElement('span')
      value.className = 'check-value'
      value.textContent = row.value
      li.append(mark, label, value)
      if (row.jump) {
        const fix = document.createElement('button')
        fix.type = 'button'
        fix.className = 'check-fix'
        fix.textContent = t('checkFix')
        fix.addEventListener('click', () => jumpToFix(row.jump))
        li.append(fix)
      }
      list.append(li)
    }
    const count = Object.keys(errors).length
    $('check-summary').textContent = count ? t('checkFail', { count }) : t('checkPass')
    return errors
  }

  function renderActions() {
    const dirty = isDirty()
    const meta = $('draft-state')
    meta.className = `action-meta${dirty ? ' is-dirty' : ''}`
    const savedTime = state.savedAt
      ? new Date(state.savedAt).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit' })
      : ''
    meta.textContent = !state.writable
      ? t('readOnly')
      : (dirty ? t('dirty') : (savedTime ? `${t('clean')} · ${savedTime}` : t('clean')))
    $('save-btn').disabled = state.loading || state.saving || !state.writable || !dirty
    $('save-btn').textContent = t(state.saving ? 'saving' : 'save')
    $('discard-btn').disabled = state.loading || state.saving || (!dirty && !state.conflict)
  }

  function renderQr() {
    const panel = $('qr-panel')
    const qr = state.qr
    if (!qr || Date.now() >= qr.expiresAt) {
      state.qr = null
      panel.hidden = true
      $('qr-svg').replaceChildren()
      return
    }
    panel.hidden = false
    $('qr-svg').innerHTML = qr.svg
    $('qr-countdown').textContent = formatCountdown(qr.expiresAt - Date.now())
  }

  function startQrTimer() {
    if (state.qrTimer) clearInterval(state.qrTimer)
    state.qrTimer = setInterval(() => {
      if (!state.qr) {
        clearInterval(state.qrTimer)
        state.qrTimer = null
        return
      }
      if (Date.now() >= state.qr.expiresAt) {
        state.qr = null
        renderQr()
        clearInterval(state.qrTimer)
        state.qrTimer = null
        return
      }
      $('qr-countdown').textContent = formatCountdown(state.qr.expiresAt - Date.now())
    }, 500)
  }

  function hideQr() {
    state.qr = null
    if (state.qrTimer) {
      clearInterval(state.qrTimer)
      state.qrTimer = null
    }
    renderQr()
  }

  function node(tag, className, text) {
    const item = document.createElement(tag)
    if (className) item.className = className
    if (text !== undefined) item.textContent = text
    return item
  }

  function renderDevices() {
    const list = $('devices-list')
    const empty = $('devices-empty')
    const phones = Array.isArray(state.status.phones) ? state.status.phones : []
    list.replaceChildren()
    empty.hidden = phones.length > 0
    for (const phone of phones) {
      const id = String(phone.id || '')
      const domKey = id.replace(/[^A-Za-z0-9_-]/g, '_')
      const names = state.values.phoneNames && typeof state.values.phoneNames === 'object' ? state.values.phoneNames : {}
      const name = phone.name || names[id] || t('unnamedPhone')
      const allowAll = phone.allowAllDirectories === true
      const card = node('div', 'device-card')
      card.dataset.phoneId = id

      const head = node('div', 'device-head')
      const titleWrap = node('div', 'device-title-wrap')
      titleWrap.append(node('div', 'device-name', name))
      titleWrap.append(node('code', 'device-id', id))
      head.append(titleWrap, node('span', `badge ${phone.online === true ? 'badge--online' : 'badge--offline'}`, t(phone.online === true ? 'online' : 'offline')))
      card.append(head)

      const device = phone.device && typeof phone.device === 'object' ? phone.device : {}
      const meta = node('div', 'device-meta')
      const metaItems = [
        [t('phoneModel'), device.model],
        [t('osVersion'), device.osVersion],
        [t('appVersion'), device.appVersion],
      ].filter(([, value]) => typeof value === 'string' && value.trim())
      if (metaItems.length) {
        for (const [label, value] of metaItems) {
          const item = node('span', 'device-meta-item')
          const caption = node('span', '', `${label}: `)
          caption.append(node('strong', '', value))
          item.append(caption)
          meta.append(item)
        }
      } else {
        meta.append(node('span', 'device-meta-empty', t('deviceUnknown')))
      }
      card.append(meta)

      const times = node('div', 'device-times')
      const first = node('span', '', `${t('firstSeen')}: `)
      first.append(node('strong', '', formatTime(phone.firstSeen)))
      const last = node('span', '', `${t('lastSeen')}: `)
      last.append(node('strong', '', formatTime(phone.lastSeen)))
      times.append(first, last)
      card.append(times)

      const perm = node('div', 'device-permission')
      const copy = node('div', 'switch-copy')
      const labelId = `phone-all-${domKey}`
      const hintId = `phone-all-hint-${domKey}`
      const label = node('span', 'label', t('allowAllDirectories'))
      label.id = labelId
      const hint = node('p', 'hint', t('allowAllHint'))
      hint.id = hintId
      copy.append(label, hint)
      const toggle = node('button', 'switch')
      toggle.type = 'button'
      toggle.setAttribute('role', 'switch')
      toggle.setAttribute('aria-checked', allowAll ? 'true' : 'false')
      toggle.setAttribute('aria-labelledby', labelId)
      toggle.setAttribute('aria-describedby', hintId)
      toggle.disabled = state.phonesBusy || !state.writable
      toggle.append(node('span', 'switch-thumb'))
      toggle.addEventListener('click', () => { void updateDevice({ id, allowAllDirectories: !allowAll }) })
      perm.append(copy, toggle)
      card.append(perm)

      const actions = node('div', 'device-actions')
      const rename = node('button', 'btn btn--sm', t('rename'))
      rename.type = 'button'
      rename.disabled = state.phonesBusy || !state.writable
      rename.addEventListener('click', () => {
        state.editingPhoneId = state.editingPhoneId === id ? null : id
        state.confirmingUnbindId = null
        renderDevices()
        if (state.editingPhoneId === id) card.querySelector('.inline-form input')?.focus()
      })
      const unbind = node('button', 'btn btn--sm btn--danger-ghost', t('unbind'))
      unbind.type = 'button'
      unbind.disabled = state.phonesBusy || !state.writable
      unbind.addEventListener('click', () => {
        state.confirmingUnbindId = state.confirmingUnbindId === id ? null : id
        state.editingPhoneId = null
        renderDevices()
        if (state.confirmingUnbindId === id) card.querySelector('.inline-confirm .btn--danger')?.focus()
      })
      actions.append(rename, unbind)
      card.append(actions)

      if (state.editingPhoneId === id) {
        const form = node('form', 'inline-form')
        const inputLabel = node('label', '', t('renameLabel'))
        const inputId = `rename-input-${domKey}`
        inputLabel.htmlFor = inputId
        const input = node('input')
        input.id = inputId
        input.type = 'text'
        input.maxLength = 40
        input.value = name
        const row = node('div', 'btn-row')
        const save = node('button', 'btn btn--sm btn--primary', t('renameSave'))
        save.type = 'submit'
        const cancel = node('button', 'btn btn--sm', t('cancel'))
        cancel.type = 'button'
        cancel.addEventListener('click', () => { state.editingPhoneId = null; renderDevices() })
        row.append(save, cancel)
        form.append(inputLabel, input, row)
        form.addEventListener('submit', event => {
          event.preventDefault()
          const nextName = input.value.trim()
          if (!nextName) { input.focus(); return }
          void updateDevice({ id, name: nextName })
        })
        input.addEventListener('keydown', event => {
          if (event.key === 'Escape') { state.editingPhoneId = null; renderDevices() }
        })
        card.append(form)
      }

      if (state.confirmingUnbindId === id) {
        const confirm = node('div', 'inline-confirm')
        confirm.setAttribute('role', 'alertdialog')
        confirm.setAttribute('aria-label', t('unbindTitle'))
        confirm.append(node('p', '', t('unbindConfirm', { name })))
        const row = node('div', 'btn-row')
        const ok = node('button', 'btn btn--sm btn--danger', t('unbindOk'))
        ok.type = 'button'
        ok.addEventListener('click', () => { void updateDevice({ id, unbind: true }) })
        const cancel = node('button', 'btn btn--sm', t('cancel'))
        cancel.type = 'button'
        cancel.addEventListener('click', () => { state.confirmingUnbindId = null; renderDevices() })
        row.append(ok, cancel)
        confirm.append(row)
        card.append(confirm)
      }
      list.append(card)
    }
  }

  function renderAll() {
    renderStatus()
    renderSummary()
    renderFields()
    renderValidation()
    renderActions()
    renderQr()
    renderDevices()
    renderNotice()
  }

  /** 桥接在保存后异步重启；轮询让状态头与手机在线情况跟随真实状态。 */
  function startPolling() {
    let phoneSignature = ''
    setInterval(async () => {
      if (document.hidden || state.saving || state.loading) return
      try {
        const data = await api('/__dsh-pocket/config')
        state.status = data.status || state.status
        state.values = { ...state.values, ...(data.values || {}) }
        const nextSignature = JSON.stringify(state.status.phones || [])
        if (!isDirty()) {
          const nextBaseline = JSON.stringify(toPayload(asDraft(data.values || {})))
          if (nextBaseline !== state.baselineKey) {
            state.baselineKey = nextBaseline
            state.draft = asDraft(data.values)
            saveDraftStorage()
            renderAll()
            phoneSignature = nextSignature
            return
          }
        }
        renderStatus()
        renderSummary()
        if (nextSignature !== phoneSignature && !state.editingPhoneId && !state.confirmingUnbindId) {
          phoneSignature = nextSignature
          renderDevices()
        }
      } catch {}
    }, 5000)
  }

  function switchSection(name) {
    state.section = name
    for (const button of document.querySelectorAll('[data-nav]')) {
      const active = button.dataset.nav === name
      button.classList.toggle('is-active', active)
      if (active) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    }
    for (const section of document.querySelectorAll('[data-section]')) {
      section.hidden = section.dataset.section !== name
    }
  }

  function initialSection() {
    const query = new URLSearchParams(location.search).get('section')
    const hash = location.hash.replace(/^#/, '')
    for (const candidate of [query, hash]) {
      if (candidate === 'pair' || candidate === 'devices' || candidate === 'advanced' || candidate === 'guide') return candidate
    }
    return 'pair'
  }

  function jumpToFix(target) {
    if (target === 'advanced' || target === 'relayServerUrl' || target === 'targetPort' || target === 'magpieWebPort' || target === 'fileRoot') {
      switchSection(target === 'relayServerUrl' ? 'pair' : 'advanced')
    }
    const input = $(target)
    if (input) input.focus()
  }

  function focusFirstError(errors) {
    for (const name of ['relayServerUrl', 'code', 'fileRoot', 'targetPort', 'magpieWebPort']) {
      if (!errors[name]) continue
      jumpToFix(name === 'code' ? 'advanced' : name)
      return
    }
  }

  async function loadConfig({ preserveDraft = false } = {}) {
    const data = await api('/__dsh-pocket/config')
    state.values = data.values || {}
    state.status = data.status || {}
    state.writable = data.writable !== false
    const nextBaseline = JSON.stringify(toPayload(asDraft(state.values)))
    if (preserveDraft && isDirty()) {
      if (nextBaseline !== state.baselineKey) {
        state.conflict = true
        setNotice('warn', t('conflict'), true)
      }
    } else {
      state.draft = asDraft(state.values)
      state.conflict = false
      restoreDraftStorage()
    }
    state.baselineKey = nextBaseline
    state.loading = false
    renderAll()
  }

  async function saveConfig({ silent = false } = {}) {
    if (!state.writable) {
      setNotice('error', t('readOnly'))
      return false
    }
    const errors = renderValidation()
    if (Object.keys(errors).length > 0) {
      focusFirstError(errors)
      setNotice('error', t('checkFail', { count: Object.keys(errors).length }))
      return false
    }
    state.saving = true
    renderFields()
    renderActions()
    try {
      const fresh = await api('/__dsh-pocket/config')
      const freshBaseline = JSON.stringify(toPayload(asDraft(fresh.values || {})))
      if (freshBaseline !== state.baselineKey) {
        state.values = fresh.values || {}
        state.status = fresh.status || state.status
        if (isDirty()) {
          state.baselineKey = freshBaseline
          state.conflict = true
          setNotice('warn', t('conflict'), true)
          renderAll()
          return false
        }
        state.draft = asDraft(state.values)
        state.baselineKey = freshBaseline
      }
      const payload = toPayload(state.draft)
      await api('/__dsh-pocket/config', { method: 'POST', body: JSON.stringify({ values: payload }) })
      state.values = { ...state.values, ...payload }
      state.baselineKey = JSON.stringify(toPayload(asDraft(state.values)))
      state.conflict = false
      state.savedAt = Date.now()
      saveDraftStorage()
      await loadConfig({ preserveDraft: false })
      if (!silent) setNotice('success', t(payload.enabled ? 'savedEnabled' : 'savedDisabled'))
      return true
    } catch (error) {
      const conflictError = error.status === 409 || /conflict|changed|更新|冲突/i.test(error.message || '')
      if (conflictError) {
        state.conflict = true
        setNotice('warn', t('conflict'), true)
      } else {
        setNotice('error', `${t('saveError')} ${error.message || String(error)}`)
      }
      return false
    } finally {
      state.saving = false
      renderAll()
    }
  }

  async function requestQr() {
    const errors = renderValidation()
    if (Object.keys(errors).length > 0) {
      focusFirstError(errors)
      setNotice('error', t('checkFail', { count: Object.keys(errors).length }))
      return
    }
    try {
      const data = await api('/__dsh-pocket/qr', {
        method: 'POST',
        body: JSON.stringify({ values: toPayload(state.draft) }),
      })
      if (!data.svg) throw new Error('missing svg')
      state.qr = {
        svg: data.svg,
        expiresAt: Number(data.expiresAt) > Date.now() ? Number(data.expiresAt) : Date.now() + 120000,
      }
      renderQr()
      startQrTimer()
    } catch (error) {
      hideQr()
      setNotice('error', `${t('qrError')} ${error.message || String(error)}`)
    }
  }

  async function pairNow() {
    state.draft = {
      ...state.draft,
      enabled: true,
      code: state.draft.code.trim() ? state.draft.code.trim() : makePairingCode(),
    }
    saveDraftStorage()
    renderAll()
    const saved = await saveConfig({ silent: true })
    if (!saved) return
    await requestQr()
  }

  async function showQr() {
    if (isDirty()) {
      const saved = await saveConfig({ silent: true })
      if (!saved) return
    }
    await requestQr()
  }

  async function updateDevice(body) {
    state.phonesBusy = true
    renderDevices()
    try {
      const data = await api('/__dsh-pocket/devices', {
        method: 'POST',
        body: JSON.stringify(body),
      })
      state.status.phones = Array.isArray(data.phones) ? data.phones : []
      state.editingPhoneId = null
      state.confirmingUnbindId = null
      setNotice('success', t(body.unbind ? 'deviceUnbound' : 'deviceUpdated'))
    } catch (error) {
      setNotice('error', `${t('deviceError')} ${error.message || String(error)}`)
    } finally {
      state.phonesBusy = false
      renderAll()
    }
  }

  /** 从 DSH 页面内导航进来时沿历史返回；直接打开时回到 DSH 首页。 */
  function leaveConfigCenter() {
    if (window.history.length > 1) {
      window.history.back()
      return
    }
    window.location.assign('/')
  }

  function bindEvents() {
    for (const button of document.querySelectorAll('[data-nav]')) {
      button.addEventListener('click', () => switchSection(button.dataset.nav))
    }
    const backToDsh = $('back-to-dsh')
    if (window.top === window) {
      backToDsh.hidden = false
      backToDsh.addEventListener('click', () => leaveConfigCenter())
    }
    $('refresh-btn').addEventListener('click', () => {
      void loadConfig({ preserveDraft: true }).catch(error => setNotice('error', `${t('unavailable')} ${error.message || ''}`))
    })
    $('notice-discard').addEventListener('click', () => discardChanges())
    $('pair-now').addEventListener('click', () => { void pairNow() })
    $('qr-refresh').addEventListener('click', () => { void showQr() })
    $('qr-hide').addEventListener('click', () => hideQr())
    $('empty-go-pair').addEventListener('click', () => {
      switchSection('pair')
      if (state.status.enabled === true) void showQr()
      else if (state.draft.relayServerUrl.trim()) void pairNow()
      else $('relayServerUrl').focus()
    })
    $('guide-go-pair').addEventListener('click', () => switchSection('pair'))
    $('code-toggle').addEventListener('click', () => {
      state.showCode = !state.showCode
      renderFields()
    })
    $('code-regenerate').addEventListener('click', () => {
      state.draft.code = makePairingCode()
      hideQr()
      saveDraftStorage()
      renderAll()
    })

    const textFields = ['relayServerUrl', 'deviceName', 'fileRoot']
    for (const name of textFields) {
      $(name).addEventListener('input', event => {
        state.draft[name] = event.target.value
        hideQr()
        saveDraftStorage()
        renderValidation()
        renderActions()
        renderSummary()
      })
    }
    const numberFields = ['targetPort', 'magpieWebPort']
    for (const name of numberFields) {
      $(name).addEventListener('input', event => {
        state.draft[name] = event.target.value
        saveDraftStorage()
        renderValidation()
        renderActions()
      })
    }
    for (const name of ['relayOnly', 'magpieWebEnabled', 'magpieWebAutoStart', 'sidecarAutoUpdate']) {
      $(name).addEventListener('click', () => {
        state.draft[name] = state.draft[name] !== true
        hideQr()
        saveDraftStorage()
        renderAll()
      })
    }
    $('discard-btn').addEventListener('click', () => discardChanges())
    $('save-btn').addEventListener('click', () => { void saveConfig() })
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || state.section !== 'devices') return
      if (!state.editingPhoneId && !state.confirmingUnbindId) return
      state.editingPhoneId = null
      state.confirmingUnbindId = null
      renderDevices()
    })
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || window.top === window) return
      if (state.editingPhoneId || state.confirmingUnbindId) return
      window.parent.postMessage('dsh-pocket:close', location.origin)
    })
  }

  function discardChanges() {
    state.draft = asDraft(state.values)
    state.conflict = false
    hideQr()
    saveDraftStorage()
    setNotice(null, '')
    renderAll()
  }

  async function boot() {
    localize()
    bindEvents()
    renderFields()
    renderActions()
    setNotice('', t('loading'))
    try {
      await loadConfig({ preserveDraft: false })
      switchSection(initialSection())
      setNotice(null, '')
      startPolling()
    } catch {
      state.loading = false
      setNotice('error', t('unavailable'))
      renderAll()
    }
  }

  void boot()
})()
