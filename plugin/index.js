import os from 'node:os'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { defaultSidecarPath, startSidecarRuntime } from './sidecar-runtime.js'
import { createDiagLog, createFileLogger } from './diag-log.js'
import { createPocketNotifier } from './pocket-notifier.js'
import { createPocketPushClient } from './pocket-push.js'
import { createMagpieAuto } from './magpie-auto.js'
import { workspaceRoots } from './bridge-session.js'
import { createQrSvg } from './qrcode.js'
import { updateSidecarIfAvailable } from './sidecar-update.js'
import { updatePluginIfAvailable } from './plugin-update.js'
import { recordPluginLaunch } from './usage-report.js'

export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  relayServerUrl: z.string().default('').volatile(),
  relayOnly: z.boolean().default(false).volatile(),
  sidecarPath: z.string().default('').volatile(),
  autoUpdate: z.boolean().default(true).volatile(),
  sidecarAutoUpdate: z.boolean().optional().volatile(),
  statePath: z.string().default('').volatile(),
  endpointId: z.string().default('').volatile(),
  pushGatewayUrl: z.string().default('').volatile(),
  pushGatewayToken: z.string().default('').volatile(),
  pushGatewayEndpointId: z.string().default('').volatile(),
  code: z.string().default('').volatile(),
  deviceName: z.string().default('').volatile(),
  targetHost: z.string().default('127.0.0.1').volatile(),
  targetPort: z.number().step(1).min(1).max(65535).default(57917).volatile(),
  magpieWebEnabled: z.boolean().default(true).volatile(),
  magpieWebPort: z.number().step(1).min(1).max(65535).default(3430).volatile(),
  magpieWebAutoStart: z.boolean().default(true).volatile(),
  fileRoot: z.string().default('').volatile(),
  allowAllDirectoriesPhones: z.array(z.string()).default([]).volatile(),
  phoneNames: z.dict(z.string()).default({}).volatile(),
})

const PHONE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const QR_TTL_MS = 120_000
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))

let pluginVersionCache = ''
function pluginVersion() {
  if (pluginVersionCache) return pluginVersionCache
  try {
    pluginVersionCache = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8')).version || '0.0.0'
  } catch {
    pluginVersionCache = '0.0.0'
  }
  return pluginVersionCache
}
const UI_ASSETS = [
  ['/__dsh-pocket/ui', 'config-ui.html', 'text/html; charset=utf-8'],
  ['/__dsh-pocket/ui/styles.css', 'config-ui.css', 'text/css; charset=utf-8'],
  ['/__dsh-pocket/ui/app.js', 'config-ui.js', 'application/javascript; charset=utf-8'],
]

/** 没有显式配置文件根目录时，默认使用当前 DSH 工作区。 */
function currentWorkspaceRoot(ctx) {
  try {
    const workingDirectory = ctx.get?.('workingDirectory')
    const agents = ctx.get?.('agents')
    const list = typeof agents?.list === 'function' ? agents.list() : []
    let best = null
    for (const agent of Array.isArray(list) ? list : []) {
      try {
        const cwd = workingDirectory?.get?.(agent.session)
        if (typeof cwd !== 'string' || !cwd) continue
        const running = agent?.phase?.kind === 'running'
        const created = Number(agent?.session?.header?.createdAt) || 0
        if (!best || (running && !best.running) || (running === best.running && created > best.created)) {
          best = { cwd, running, created }
        }
      } catch {
        // 跳过尚未初始化的 Agent。
      }
    }
    if (best) return best.cwd
    if (typeof workingDirectory?.defaultDirectory === 'string' && workingDirectory.defaultDirectory) {
      return workingDirectory.defaultDirectory
    }
  } catch {
    // 服务尚未就绪时退回进程工作目录。
  }
  try {
    return process.cwd()
  } catch {
    return os.homedir()
  }
}

/** 校验插件配置的必填字段。 */
function readConfig(config, fallbackFileRoot = os.homedir()) {
  const relayServerUrl = String(config.relayServerUrl ?? '').trim()
  const relayOnly = config.relayOnly === true
  const sidecarInput = String(config.sidecarPath ?? '').trim()
  const sidecarPath = sidecarInput ? path.resolve(sidecarInput) : ''
  const stateInput = String(config.statePath ?? '').trim()
  const statePath = stateInput
    ? path.resolve(stateInput)
    : path.join(os.homedir(), '.dsh-pocket', 'endpoint.secret')
  const code = String(config.code ?? '').trim()
  const targetHost = String(config.targetHost ?? '127.0.0.1').trim()
  const targetPort = Number(config.targetPort ?? 57917)
  const magpieWebEnabled = config.magpieWebEnabled !== false
  const magpieWebPort = Number(config.magpieWebPort ?? 3430)
  const magpieWebAutoStart = config.magpieWebAutoStart !== false
  const deviceName = String(config.deviceName ?? '').trim().slice(0, 40)
  const fileRootInput = String(config.fileRoot ?? '').trim()

  if (fileRootInput && !path.isAbsolute(fileRootInput)) throw new Error('fileRoot 必须是绝对路径')
  const fileRoot = fileRootInput ? path.normalize(fileRootInput) : path.normalize(fallbackFileRoot)

  let server
  try {
    server = new URL(relayServerUrl)
  } catch {
    throw new Error('relayServerUrl 必须是 http:// 或 https:// 地址')
  }
  if (!['http:', 'https:'].includes(server.protocol)) {
    throw new Error('relayServerUrl 必须是 http:// 或 https:// 地址')
  }
  if (!code) throw new Error('code 不能为空')
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(code)) {
    throw new Error('code 需要 6 到 128 个字母、数字、下划线或连字符')
  }
  if (!targetHost) throw new Error('targetHost 不能为空')
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new Error('targetPort 必须在 1 到 65535 之间')
  }
  if (!Number.isInteger(magpieWebPort) || magpieWebPort < 1 || magpieWebPort > 65535) {
    throw new Error('magpieWebPort 必须在 1 到 65535 之间')
  }

  return {
    code,
    targetHost,
    targetPort,
    magpieWebEnabled,
    magpieWebPort,
    magpieWebAutoStart,
    deviceName,
    fileRoot,
    relayServerUrl,
    relayOnly,
    sidecarPath,
    autoUpdate: config.autoUpdate !== undefined ? config.autoUpdate !== false : config.sidecarAutoUpdate !== false,
    statePath,
  }
}

/** 读取 Config 中 volatile 引用的当前值。 */
function snapshotConfig(config = {}) {
  const read = (name, fallback) => {
    const value = config[name]
    if (value && typeof value.get === 'function') {
      const current = value.get()
      return current === undefined ? fallback : current
    }
    return value === undefined ? fallback : value
  }

  return {
    enabled: read('enabled', false),
    relayServerUrl: read('relayServerUrl', ''),
    relayOnly: read('relayOnly', false),
    sidecarPath: read('sidecarPath', ''),
    autoUpdate: read('autoUpdate', read('sidecarAutoUpdate', true)) !== false,
    statePath: read('statePath', ''),
    code: read('code', ''),
    targetHost: read('targetHost', '127.0.0.1'),
    targetPort: read('targetPort', 57917),
    magpieWebEnabled: read('magpieWebEnabled', true),
    magpieWebPort: read('magpieWebPort', 3430),
    magpieWebAutoStart: read('magpieWebAutoStart', true),
    deviceName: read('deviceName', ''),
    fileRoot: read('fileRoot', ''),
    pushGatewayUrl: read('pushGatewayUrl', ''),
    pushGatewayToken: read('pushGatewayToken', ''),
    pushGatewayEndpointId: read('pushGatewayEndpointId', ''),
    allowAllDirectoriesPhones: read('allowAllDirectoriesPhones', []),
    phoneNames: read('phoneNames', {}),
  }
}

function normalizePhoneIdList(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const ids = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!PHONE_ID_PATTERN.test(id) || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function normalizePhoneNames(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const names = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!PHONE_ID_PATTERN.test(key) || typeof raw !== 'string') continue
    const name = raw.trim().slice(0, 40)
    if (name) names[key] = name
  }
  return names
}

function validPhoneId(value) {
  return typeof value === 'string' && PHONE_ID_PATTERN.test(value)
}

function sameValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function phoneRegistryPath(statePath) {
  return `${statePath}.phones.json`
}

function trustedPeersPath(statePath) {
  return `${statePath}.trusted.json`
}

function parsePhoneRegistry(raw) {
  if (!Array.isArray(raw)) return []
  const entries = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !validPhoneId(item.id)) continue
    entries.push({
      id: item.id,
      name: typeof item.name === 'string' ? item.name.slice(0, 40) : '',
      allowAllDirectories: item.allowAllDirectories === true,
      firstSeen: typeof item.firstSeen === 'string' ? item.firstSeen : '',
      lastSeen: typeof item.lastSeen === 'string' ? item.lastSeen : '',
      device: normalizePhoneDevice(item.device),
    })
  }
  return entries
}

function normalizePhoneDevice(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const device = {}
  for (const key of ['model', 'osVersion', 'appVersion']) {
    const value = raw[key]
    if (typeof value !== 'string') continue
    const trimmed = value.trim().slice(0, 80)
    if (trimmed) device[key] = trimmed
  }
  return device
}

/** 扫码配对链接：与设置页本地生成的格式保持一致，exp 为毫秒时间戳。 */
function buildBindLink(values, expiresAt) {
  const params = new URLSearchParams()
  params.set('v', '2')
  params.set('endpoint', String(values.endpointId || '').trim())
  params.set('server', String(values.relayServerUrl || '').trim().replace(/\/+$/, ''))
  params.set('relayOnly', values.relayOnly === false ? '0' : '1')
  params.set('code', String(values.code || '').trim())
  const name = String(values.deviceName || '').trim()
  if (name) params.set('name', name)
  params.set('exp', String(expiresAt))
  return `dshpocket://bind?${params.toString()}`
}

/** 诊断日志与 sidecar 身份文件放在同一目录，方便连状态一起取回。 */
function bridgeDiagPath(statePath) {
  try {
    return path.join(path.dirname(statePath), 'pocket-bridge.log')
  } catch {
    return path.join(os.homedir(), '.dsh-pocket', 'pocket-bridge.log')
  }
}

/** Host 端插件：启动 DSH Pocket Relay sidecar，并通过回环桥把手机连接转发到 DSH Web GUI。 */
export function apply(ctx, config = {}) {
  let settings = null
  let stopped = true
  let generation = 0
  let lastConfigKey = ''
  let sidecarRuntime = null
  let pocketNotifier = null
  let pocketPushClient = null
  let phoneRegistry = []
  let phoneRegistryFile = ''
  let hostInfoRefresh = null

  /** 设置页与端点身份持久化都需要 Loader 条目；条目未挂在 fiber 上时按插件名查找。 */
  function currentEntry() {
    const entry = ctx.fiber?.entry
    if (entry) return entry
    const editor = ctx.get?.('configEditor')
    return editor && typeof editor.entries === 'function'
      ? editor.entries().find(item => item.options?.name === '@haken0302/dsh-pocket-bridge')
      : undefined
  }

  /** 用 configEditor 的 HMR 安全写入更新插件配置；update 返回同一对象表示无需改动。 */
  async function editConfig(update) {
    const entry = currentEntry()
    const editor = ctx.get?.('configEditor')
    if (!entry || !editor || typeof editor.edit !== 'function') return false
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await editor.edit(entry, current => update(current))
        return true
      } catch (error) {
        const message = String(error?.message || error)
        if (attempt < 5 && message.includes('HMR transactions cannot be nested')) {
          await new Promise(resolve => setTimeout(resolve, 100 * 2 ** Math.min(attempt, 4)))
          continue
        }
        ctx.logger.warn('DSH Pocket Relay configuration could not be saved: %s', message)
        return false
      }
    }
    return false
  }

  async function persistEndpointId(endpointId) {
    await editConfig(current => (
      current.endpointId === endpointId ? current : { ...current, endpointId }
    ))
  }

  /** 启动可能发生在 HMR 事务内；退出该上下文并等事务结束后再写入配置，避免嵌套事务被拒。 */
  function scheduleInNormalContext(task) {
    const hmr = ctx.get?.('hmr')
    if (hmr?.executing?.getStore?.()) {
      hmr.executing.exit(() => { setTimeout(task, 0) })
      return
    }
    setTimeout(task, 0)
  }

  function scheduleEndpointPersistence(endpointId) {
    scheduleInNormalContext(() => { void persistEndpointId(endpointId) })
  }

  function readVolatile(name, fallback) {
    const value = config[name]
    if (value && typeof value.get === 'function') {
      const current = value.get()
      return current === undefined ? fallback : current
    }
    return value === undefined ? fallback : value
  }

  function phoneSettings() {
    return {
      allowAllDirectoriesPhones: normalizePhoneIdList(readVolatile('allowAllDirectoriesPhones', [])),
      phoneNames: normalizePhoneNames(readVolatile('phoneNames', {})),
    }
  }

  function currentStatePath() {
    const raw = String(readVolatile('statePath', '') || '').trim()
    return raw ? path.resolve(raw) : path.join(os.homedir(), '.dsh-pocket', 'endpoint.secret')
  }

  async function savePhoneRegistry() {
    if (!phoneRegistryFile) return
    try {
      await fsp.writeFile(phoneRegistryFile, JSON.stringify(phoneRegistry, null, 2), 'utf8')
    } catch (error) {
      ctx.logger.warn('DSH Pocket Relay phone registry could not be saved: %s', error?.message || String(error))
    }
  }

  /** 手机注册表与当前配置里的权限和名称保持同步。 */
  function syncRegistryWithConfig() {
    const { allowAllDirectoriesPhones, phoneNames } = phoneSettings()
    const ids = new Set([...phoneRegistry.map(entry => entry.id), ...allowAllDirectoriesPhones, ...Object.keys(phoneNames)])
    const next = []
    for (const id of ids) {
      const entry = phoneRegistry.find(item => item.id === id)
      next.push({
        id,
        name: phoneNames[id] || entry?.name || '',
        allowAllDirectories: allowAllDirectoriesPhones.includes(id),
        firstSeen: entry?.firstSeen || '',
        lastSeen: entry?.lastSeen || '',
        device: entry?.device || {},
      })
    }
    phoneRegistry = next
  }

  async function ensurePhoneRegistryLoaded() {
    const target = phoneRegistryPath(currentStatePath())
    if (phoneRegistryFile === target) return
    phoneRegistryFile = target
    phoneRegistry = []
    try {
      phoneRegistry = parsePhoneRegistry(JSON.parse(await fsp.readFile(target, 'utf8')))
    } catch {
      phoneRegistry = []
    }
    syncRegistryWithConfig()
  }

  /** 把配置里的手机权限与名称落到注册表，供状态接口展示。 */
  function applyPhoneSettingsToRegistry(next) {
    const list = normalizePhoneIdList(next.allowAllDirectoriesPhones)
    const names = normalizePhoneNames(next.phoneNames)
    const byId = new Map(phoneRegistry.map(entry => [entry.id, entry]))
    for (const id of new Set([...list, ...Object.keys(names)])) {
      const entry = byId.get(id)
      if (entry) {
        entry.allowAllDirectories = list.includes(id)
        if (names[id]) entry.name = names[id]
      } else {
        byId.set(id, { id, name: names[id] || '', allowAllDirectories: list.includes(id), firstSeen: '', lastSeen: '', device: {} })
      }
    }
    for (const entry of byId.values()) entry.allowAllDirectories = list.includes(entry.id)
    phoneRegistry = [...byId.values()]
  }

  function phoneStatus() {
    const online = new Set(sidecarRuntime?.getPeerIds?.() ?? [])
    const { allowAllDirectoriesPhones, phoneNames } = phoneSettings()
    return phoneRegistry.map(entry => ({
      id: entry.id,
      name: phoneNames[entry.id] || entry.name || '',
      allowAllDirectories: allowAllDirectoriesPhones.includes(entry.id),
      online: online.has(entry.id),
      firstSeen: entry.firstSeen || '',
      lastSeen: entry.lastSeen || '',
      device: entry.device || {},
    }))
  }

  /** 已鉴权手机每次连上时更新注册表；跨会话保留首次与最近连接时间。 */
  function recordPeerSeen(peerId, device) {
    if (!validPhoneId(peerId)) return
    const now = new Date().toISOString()
    const { allowAllDirectoriesPhones, phoneNames } = phoneSettings()
    const reported = normalizePhoneDevice(device)
    let entry = phoneRegistry.find(item => item.id === peerId)
    if (entry) {
      entry.lastSeen = now
      if (phoneNames[peerId]) entry.name = phoneNames[peerId]
      entry.allowAllDirectories = allowAllDirectoriesPhones.includes(peerId)
      if (Object.keys(reported).length) entry.device = { ...(entry.device || {}), ...reported }
    } else {
      entry = {
        id: peerId,
        name: phoneNames[peerId] || '',
        allowAllDirectories: allowAllDirectoriesPhones.includes(peerId),
        firstSeen: now,
        lastSeen: now,
        device: reported,
      }
      phoneRegistry.push(entry)
    }
    void savePhoneRegistry()
    scheduleInNormalContext(() => { void persistPhoneConfigFromRegistry() })
  }

  /** 注册表里的权限与名称若领先于配置，写回配置（仅在有差异时）。 */
  async function persistPhoneConfigFromRegistry() {
    await editConfig(current => {
      const list = normalizePhoneIdList(current.allowAllDirectoriesPhones)
      const names = normalizePhoneNames(current.phoneNames)
      let changed = false
      for (const entry of phoneRegistry) {
        if (entry.allowAllDirectories && !list.includes(entry.id)) {
          list.push(entry.id)
          changed = true
        }
        if (entry.name && names[entry.id] !== entry.name) {
          names[entry.id] = entry.name
          changed = true
        }
      }
      return changed ? { ...current, allowAllDirectoriesPhones: list, phoneNames: names } : current
    })
  }

  function pushGatewayEndpointId() {
    const configured = String(readVolatile('pushGatewayEndpointId', '') || '').trim()
    if (configured) return configured
    const saved = String(readVolatile('endpointId', '') || '').trim()
    if (saved) return saved
    return sidecarRuntime?.endpointId || ''
  }

  /** 本地隧道逐连接广播；notify-alert 额外上报 Push Gateway，上报失败不影响本地。 */
  function sendNotification(envelope) {
    const delivered = sidecarRuntime?.broadcastText?.(envelope) ?? 0
    if (envelope?.type !== 'notify-alert' || !pocketPushClient) return delivered
    let pushed
    try {
      pushed = Promise.resolve(pocketPushClient.send(envelope)).catch(error => {
        ctx.logger.warn('DSH Pocket push gateway send failed: %s', error?.message || String(error))
        return false
      })
    } catch (error) {
      ctx.logger.warn('DSH Pocket push gateway send failed: %s', error?.message || String(error))
      return delivered
    }
    // 没有本地在线会话时，Push Gateway 接受入队也算“已送达”，让审批继续等待手机回执。
    return delivered > 0 ? delivered : pushed.then(ok => (ok ? 1 : 0))
  }

  /** 当前桥接 Magpie 使用的端口；由自动发现更新，手机点开后立即对齐。 */
  let magpieActivePort = 3430
  let magpieTimer = null
  let magpiePushBusy = false
  let lastBroadcastMagpie = null

  /** 读取当前 DSH Host 的令牌登录链接；令牌只通过已加密的隧道发给已配对手机。 */
  function tokenLoginUrl() {
    const webApp = ctx.get?.('webApp')
    if (!webApp || typeof webApp.getAdvertisedUrl !== 'function') return null
    const entries = []
    try {
      ctx.emit('webserver/entry-url', webApp.getAdvertisedUrl(), entries)
    } catch (error) {
      ctx.logger.warn('DSH mobile bridge could not read login URL: %s', error?.message || String(error))
      return null
    }
    for (const entry of entries) {
      try {
        const url = new URL(entry.url)
        if (url.searchParams.getAll('token').length === 1 && url.searchParams.get('token')) return entry.url
      } catch {
        // Ignore malformed entries from other plugins.
      }
    }
    return null
  }

  /** 从 DSH WebApp 的公开地址读取当前监听端口，重启换端口后也能立即跟随。 */
  function advertisedWebPort() {
    try {
      const webApp = ctx.get?.('webApp')
      if (!webApp || typeof webApp.getAdvertisedUrl !== 'function') return null
      const url = new URL(webApp.getAdvertisedUrl())
      const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80)
      return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
    } catch {
      return null
    }
  }

  function localDeviceName() {
    const configured = String(settings?.deviceName ?? '').trim()
    if (configured) return configured
    try {
      return os.hostname() || '我的 DSH 设备'
    } catch {
      return '我的 DSH 设备'
    }
  }

  /**
   * 配置中心与扫码配对页的本地接口。
   *
   * 设置面板的独立页面拿不到插件页的 form 属性，两处入口都走这组路由，行为一致。
   */
  function installConfigRoutes() {
    const web = ctx.get?.('webServer')
    if (!web || typeof web.register !== 'function') return () => {}
    const disposers = []
    const register = options => {
      const dispose = web.register(options)
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    }
    const disposeAll = () => {
      for (const dispose of disposers.splice(0)) {
        try { dispose() } catch { /* 路由已随插件上下文销毁 */ }
      }
    }
    const reply = (res, status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      })
      res.end(body)
    }
    const readBody = async req => {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 64 * 1024) throw new Error('请求体过大')
        chunks.push(chunk)
      }
      if (chunks.length === 0) return {}
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求体必须是 JSON 对象')
      return value
    }

    for (const [assetPath, fileName, contentType] of UI_ASSETS) {
      register({
        kind: 'exact',
        path: assetPath,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            reply(res, 405, { error: 'method not allowed' })
            return
          }
          try {
            const body = await fsp.readFile(path.join(PLUGIN_DIR, fileName))
            res.writeHead(200, {
              'content-type': contentType,
              'cache-control': 'no-store',
              'content-length': body.length,
            })
            res.end(req.method === 'HEAD' ? undefined : body)
          } catch {
            reply(res, 404, { error: 'file not found' })
          }
        },
      })
    }

    const editor = ctx.get?.('configEditor')
    const entry = currentEntry()
    if (!editor || !entry) return disposeAll

    async function removeTrustedPeer(id) {
      const file = trustedPeersPath(currentStatePath())
      try {
        const parsed = JSON.parse(await fsp.readFile(file, 'utf8'))
        if (!Array.isArray(parsed)) return
        const next = parsed.filter(item => item !== id)
        if (next.length === parsed.length) return
        await fsp.writeFile(file, JSON.stringify(next), 'utf8')
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          ctx.logger.warn('DSH Pocket Relay trusted peers could not be updated: %s', error?.message || String(error))
        }
      }
    }

    function configStatus() {
      return {
        enabled: Boolean(settings && !stopped),
        endpointId: sidecarRuntime?.endpointId || String(readVolatile('endpointId', '') || '').trim(),
        activeSessions: sidecarRuntime?.sessionCount ?? 0,
        phones: phoneStatus(),
      }
    }

    async function deviceUpdate(body) {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      if (!validPhoneId(id)) throw new Error('手机编号不合法')
      await ensurePhoneRegistryLoaded()
      const unbind = body.unbind === true
      if (!unbind) {
        if (Object.hasOwn(body, 'allowAllDirectories') && typeof body.allowAllDirectories !== 'boolean') {
          throw new Error('allowAllDirectories 必须是布尔值')
        }
        if (Object.hasOwn(body, 'name') && typeof body.name !== 'string') {
          throw new Error('name 必须是字符串')
        }
      }
      let nextList = null
      let nextNames = null
      await editConfig(current => {
        const list = normalizePhoneIdList(current.allowAllDirectoriesPhones)
        const names = normalizePhoneNames(current.phoneNames)
        let changed = false
        if (unbind) {
          const index = list.indexOf(id)
          if (index >= 0) { list.splice(index, 1); changed = true }
          if (Object.hasOwn(names, id)) { delete names[id]; changed = true }
        } else {
          if (body.allowAllDirectories === true && !list.includes(id)) { list.push(id); changed = true }
          if (body.allowAllDirectories === false && list.includes(id)) {
            list.splice(list.indexOf(id), 1)
            changed = true
          }
          if (Object.hasOwn(body, 'name')) {
            const name = body.name.trim().slice(0, 40)
            if (name ? names[id] !== name : Object.hasOwn(names, id)) {
              if (name) names[id] = name
              else delete names[id]
              changed = true
            }
          }
        }
        nextList = list
        nextNames = names
        return changed ? { ...current, allowAllDirectoriesPhones: list, phoneNames: names } : current
      })
      if (unbind) {
        await removeTrustedPeer(id)
        phoneRegistry = phoneRegistry.filter(item => item.id !== id)
        sidecarRuntime?.disconnectPeer?.(id)
      } else if (nextList && nextNames) {
        applyPhoneSettingsToRegistry({ allowAllDirectoriesPhones: nextList, phoneNames: nextNames })
      }
      void savePhoneRegistry()
      hostInfoRefresh?.()
      return phoneStatus()
    }

    register({
      kind: 'exact',
      path: '/__dsh-pocket/config',
      auth: 'required',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            await ensurePhoneRegistryLoaded()
            syncRegistryWithConfig()
            const configuration = typeof editor.configuration === 'function' ? editor.configuration() : []
            const row = configuration.find(item => item.entry === entry)
            const values = row
              ? { ...(row.inherited || {}), ...(row.override || {}) }
              : snapshotConfig(config)
            reply(res, 200, { values, writable: true, status: configStatus() })
            return
          }
          if (req.method === 'POST') {
            const body = await readBody(req)
            const values = body.values
            if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('values 必须是对象')
            const cleaned = { ...values }
            if (Object.hasOwn(values, 'allowAllDirectoriesPhones')) {
              if (!Array.isArray(values.allowAllDirectoriesPhones)) throw new Error('allowAllDirectoriesPhones 必须是字符串数组')
              cleaned.allowAllDirectoriesPhones = normalizePhoneIdList(values.allowAllDirectoriesPhones)
            }
            if (Object.hasOwn(values, 'phoneNames')) {
              if (!values.phoneNames || typeof values.phoneNames !== 'object' || Array.isArray(values.phoneNames)) {
                throw new Error('phoneNames 必须是对象')
              }
              cleaned.phoneNames = normalizePhoneNames(values.phoneNames)
            }
            await editor.edit(entry, current => ({ ...current, ...cleaned }))
            await ensurePhoneRegistryLoaded()
            const before = phoneSettings()
            applyPhoneSettingsToRegistry({
              allowAllDirectoriesPhones: cleaned.allowAllDirectoriesPhones ?? before.allowAllDirectoriesPhones,
              phoneNames: cleaned.phoneNames ?? before.phoneNames,
            })
            void savePhoneRegistry()
            hostInfoRefresh?.()
            reply(res, 200, { ok: true })
            return
          }
          reply(res, 405, { error: 'method not allowed' })
        } catch (error) {
          reply(res, 400, { error: error?.message || String(error) })
        }
      },
    })

    register({
      kind: 'exact',
      path: '/__dsh-pocket/qr',
      auth: 'required',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            reply(res, 405, { error: 'method not allowed' })
            return
          }
          const body = await readBody(req)
          const values = body.values && typeof body.values === 'object' && !Array.isArray(body.values) ? body.values : {}
          const relayServerUrl = String(values.relayServerUrl ?? '').trim()
          let relay
          try {
            relay = new URL(relayServerUrl)
          } catch {
            throw new Error('relayServerUrl 必须是 http:// 或 https:// 地址')
          }
          if (!['http:', 'https:'].includes(relay.protocol)) {
            throw new Error('relayServerUrl 必须是 http:// 或 https:// 地址')
          }
          const code = String(values.code ?? '').trim()
          if (!/^[A-Za-z0-9_-]{6,128}$/.test(code)) {
            throw new Error('code 需要 6 到 128 个字母、数字、下划线或连字符')
          }
          const endpointId = String(values.endpointId ?? sidecarRuntime?.endpointId ?? readVolatile('endpointId', '') ?? '').trim()
          const expiresAt = Date.now() + QR_TTL_MS
          const link = buildBindLink({
            relayServerUrl,
            relayOnly: values.relayOnly,
            code,
            deviceName: String(values.deviceName ?? '').trim().slice(0, 40),
            endpointId,
          }, expiresAt)
          reply(res, 200, { svg: createQrSvg(link), link, expiresAt })
        } catch (error) {
          reply(res, 400, { error: error?.message || String(error) })
        }
      },
    })

    register({
      kind: 'exact',
      path: '/__dsh-pocket/devices',
      auth: 'required',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') {
            reply(res, 405, { error: 'method not allowed' })
            return
          }
          const body = await readBody(req)
          const phones = await deviceUpdate(body)
          reply(res, 200, { ok: true, phones })
        } catch (error) {
          reply(res, 400, { error: error?.message || String(error) })
        }
      },
    })

    return disposeAll
  }

  /** 权限与名称类配置不触发 sidecar 重启。 */
  function restartConfigSnapshot() {
    const snapshot = snapshotConfig(config)
    delete snapshot.allowAllDirectoriesPhones
    delete snapshot.phoneNames
    return snapshot
  }

  async function start() {
    const current = snapshotConfig(config)
    lastConfigKey = JSON.stringify(restartConfigSnapshot())
    try {
      if (!current.enabled) {
        ctx.logger.warn('DSH mobile bridge is disabled')
        return
      }
      settings = readConfig(current, currentWorkspaceRoot(ctx))
    } catch (error) {
      ctx.logger.warn('DSH mobile bridge config invalid: %s', error?.message || String(error))
      return
    }
    await ensurePhoneRegistryLoaded()
    const diag = createDiagLog({ filePath: bridgeDiagPath(settings.statePath) })
    const log = createFileLogger({ baseLogger: ctx.logger, diag })
    log.info(
      'bridge start relay=%s relayOnly=%s sidecar=%s log=%s',
      settings.relayServerUrl,
      settings.relayOnly,
      settings.sidecarPath || '(bundled)',
      diag.filePath,
    )
    void recordPluginLaunch({ statePath: settings.statePath, version: pluginVersion() })
    stopped = false
    generation += 1
    const runId = generation
    const magpie = createMagpieAuto({ autoStart: settings.magpieWebAutoStart })
    magpieActivePort = settings.magpieWebPort
    lastBroadcastMagpie = null

    async function buildHostInfo(peerId) {
      const webPort = advertisedWebPort()
      const directAddresses = Array.isArray(sidecarRuntime?.peerAddress?.direct_addrs)
        ? sidecarRuntime.peerAddress.direct_addrs
        : []
      const base = {
        name: localDeviceName(),
        fileRoot: settings.fileRoot,
        directAddresses,
        ...(webPort ? { webPort } : {}),
      }
      let info
      if (!settings.magpieWebEnabled) {
        info = { ...base, magpieWebAvailable: false, magpieWebPort: settings.magpieWebPort }
      } else {
        const st = await magpie.status(settings.magpieWebPort).catch(() => ({ available: false, port: magpieActivePort }))
        magpieActivePort = st.port
        info = { ...base, magpieWebAvailable: st.available, magpieWebPort: st.port }
      }
      if (typeof peerId === 'string') {
        info.allowAllDirectories = normalizePhoneIdList(readVolatile('allowAllDirectoriesPhones', [])).includes(peerId)
        info.fileRoots = await workspaceRoots()
      }
      return info
    }
    hostInfoRefresh = () => sidecarRuntime?.broadcastHostInfo?.(peerId => buildHostInfo(peerId))

    /** 主动把 Magpie 可用状态发给已连手机；状态没变时按参数决定是否跳过。 */
    async function pushHostInfo(onlyIfChanged) {
      if (stopped || generation !== runId || !sidecarRuntime || magpiePushBusy) return
      magpiePushBusy = true
      try {
        const info = await buildHostInfo()
        const next = { available: info.magpieWebAvailable, port: info.magpieWebPort }
        const prev = lastBroadcastMagpie
        lastBroadcastMagpie = next
        if (onlyIfChanged && prev && prev.available === next.available && prev.port === next.port) return
        sidecarRuntime.broadcastText({ type: 'host-info', ...info })
      } catch (error) {
        log.warn('DSH Pocket Magpie host info update failed: %s', error?.message || String(error))
      } finally {
        magpiePushBusy = false
      }
    }

    if (!settings.sidecarPath && settings.autoUpdate !== false) {
      try {
        const update = await updateSidecarIfAvailable({
          currentVersion: pluginVersion(),
          platform: process.platform,
          arch: process.arch,
          cacheFile: path.join(path.dirname(settings.statePath), 'sidecar-update-cache.json'),
          targetPath: defaultSidecarPath(),
        })
        if (update.updated) log.info('DSH Pocket sidecar updated to %s', update.version)
        else if (update.status === 'failed') log.warn('DSH Pocket sidecar update check failed: %s', update.reason || 'unknown')
      } catch (error) {
        log.warn('DSH Pocket sidecar update failed: %s', error?.message || String(error))
      }
    }

    const runtime = startSidecarRuntime({
      sidecarPath: settings.sidecarPath || undefined,
      serverUrl: settings.relayServerUrl,
      relayOnly: settings.relayOnly,
      pairingCode: settings.code,
      statePath: settings.statePath,
      getTarget: (service = 'dsh') => {
        if (service === 'magpie') {
          if (!settings.magpieWebEnabled) return null
          return { host: '127.0.0.1', port: magpieActivePort }
        }
        return {
          host: settings.targetHost,
          port: advertisedWebPort() ?? settings.targetPort,
        }
      },
      getMagpieLoginKey: async () => {
        if (!settings.magpieWebEnabled) return null
        const found = await magpie.ensure(settings.magpieWebPort).catch(() => null)
        if (!found) return null
        magpieActivePort = found.port
        void pushHostInfo(false)
        return found.key
      },
      getFileRoot: () => settings.fileRoot,
      getAllowAllDirectories: peerId => normalizePhoneIdList(readVolatile('allowAllDirectoriesPhones', [])).includes(peerId),
      onPeerSeen: peerId => recordPeerSeen(peerId),
      onPeerInfo: (peerId, device) => recordPeerSeen(peerId, device),
      getHostInfo: async peerId => {
        const info = await buildHostInfo(peerId)
        lastBroadcastMagpie = { available: info.magpieWebAvailable, port: info.magpieWebPort }
        return info
      },
      getLoginUrl: tokenLoginUrl,
      onNotificationAction: message => pocketNotifier?.handleAction?.(message),
      onSessionReady: () => {
        try {
          const pending = pocketNotifier?.republishState?.()
          if (pending && typeof pending.then === 'function') {
            pending.catch(error => ctx.logger.warn('DSH Pocket notification state republish failed: %s', error?.message || String(error)))
          }
        } catch (error) {
          ctx.logger.warn('DSH Pocket notification state republish failed: %s', error?.message || String(error))
        }
      },
      logger: log,
    })
    sidecarRuntime = runtime
    magpieTimer = setInterval(() => { void pushHostInfo(true) }, 15000)
    magpieTimer.unref?.()
    try {
      const ready = await runtime.start()
      if (stopped || generation !== runId) {
        await runtime.close()
        if (sidecarRuntime === runtime) sidecarRuntime = null
        return
      }
      log.info('DSH Pocket Relay endpoint ready: %s', ready.endpointId)
      scheduleEndpointPersistence(ready.endpointId)
      if (settings.autoUpdate !== false) {
        void updatePluginIfAvailable({
          pluginManager: ctx.get?.('pluginManager'),
          name: '@haken0302/dsh-pocket-bridge',
          currentVersion: pluginVersion(),
          stateFile: path.join(path.dirname(settings.statePath), 'plugin-update-state.json'),
        }).then(result => {
          if (result.status === 'updated') log.info('DSH Pocket plugin updated to %s', result.version)
          else if (result.status === 'failed') log.warn('DSH Pocket plugin update failed: %s', result.reason || 'unknown')
        }).catch(error => {
          log.warn('DSH Pocket plugin update failed: %s', error?.message || String(error))
        })
      }
    } catch (error) {
      if (!stopped && generation === runId) {
        log.warn('DSH Pocket Relay transport unavailable: %s', error?.message || String(error))
      }
      await runtime.close().catch(() => {})
      if (sidecarRuntime === runtime) sidecarRuntime = null
    }
  }

  function stop() {
    stopped = true
    generation += 1
    if (magpieTimer) {
      clearInterval(magpieTimer)
      magpieTimer = null
    }
    if (sidecarRuntime) {
      const runtime = sidecarRuntime
      sidecarRuntime = null
      void runtime.close()
    }
  }

  function reload() {
    if (JSON.stringify(restartConfigSnapshot()) === lastConfigKey) {
      syncRegistryWithConfig()
      return
    }
    stop()
    start()
  }

  ctx.effect(() => {
    pocketPushClient = createPocketPushClient({
      getConfig: () => ({
        gatewayUrl: String(readVolatile('pushGatewayUrl', '') || ''),
        gatewayToken: String(readVolatile('pushGatewayToken', '') || ''),
        endpointId: pushGatewayEndpointId(),
      }),
      logger: ctx.logger,
    })
    pocketNotifier = createPocketNotifier({
      ctx,
      send: envelope => sendNotification(envelope),
      logger: ctx.logger,
    })
    start()
    const disposeConfigRoute = installConfigRoutes()
    const dispose = ctx.on('loader/volatile-update', reload)
    return () => {
      if (typeof dispose === 'function') dispose()
      try { disposeConfigRoute?.() } catch { /* 路由已随插件上下文销毁 */ }
      pocketNotifier?.dispose()
      pocketNotifier = null
      pocketPushClient = null
      stop()
    }
  })
}

// 设置页依赖 webServer 的配置路由和 configEditor 的读写，等两项服务就绪后再激活插件。
export const inject = ['webServer', 'configEditor']
