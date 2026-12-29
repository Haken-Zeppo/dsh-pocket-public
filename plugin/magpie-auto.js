import { spawn as spawnChild } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_PORT = 3430
const DEFAULT_PROBE_TIMEOUT_MS = 800
const DEFAULT_START_TIMEOUT_MS = 20000
const DEFAULT_CACHE_TTL_MS = 4000
const PORT_SPAN = 10
const KEY_RE = /^[A-Za-z0-9._~-]{16,}$/

/** Magpie Web 登录 key 的落盘位置：与移动端插件约定一致，可用环境变量覆盖。 */
export function magpieKeyFile(env = process.env) {
  const explicit = typeof env.MAGPIE_WEB_KEY_FILE === 'string' ? env.MAGPIE_WEB_KEY_FILE.trim() : ''
  if (explicit) return path.resolve(explicit)
  const dshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() ? env.DSH_HOME.trim() : path.join(os.homedir(), '.dsh')
  return path.join(dshHome, 'magpie-web-key')
}

function cleanKey(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return KEY_RE.test(text) ? text : ''
}

export function readStoredKey(env = process.env) {
  try {
    return cleanKey(fs.readFileSync(magpieKeyFile(env), 'utf8'))
  } catch {
    return ''
  }
}

export function writeStoredKey(key, env = process.env) {
  const file = magpieKeyFile(env)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, key, { mode: 0o600 })
  try { fs.chmodSync(file, 0o600) } catch { /* 部分平台不支持 POSIX 权限 */ }
}

/**
 * 候选端口顺序：手动配置的首选端口 → 环境变量 MAGPIE_WEB_PORT → 默认 3430，各自向外扩 10 个端口。
 * 别人电脑上 3430 被占用时网页版会顺延，只探首选端口会漏掉。
 */
export function candidatePorts(preferredPort, env = process.env) {
  const bases = []
  for (const value of [Number(preferredPort), Number(env.MAGPIE_WEB_PORT), DEFAULT_PORT]) {
    if (Number.isInteger(value) && value >= 1 && value <= 65535 && !bases.includes(value)) bases.push(value)
  }
  if (bases.length === 0) bases.push(DEFAULT_PORT)
  const ports = []
  for (const base of bases) {
    for (let offset = 0; offset < PORT_SPAN; offset += 1) {
      const port = base + offset
      if (port <= 65535 && !ports.includes(port)) ports.push(port)
    }
  }
  return ports
}

/** 无 key 探测：Magpie Web 在换 cookie 前回 302/303 或未带 key 的 401。 */
export function probeWeb(port, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let done = false
    let raw = ''
    const finish = ok => {
      if (done) return
      done = true
      try { socket.destroy() } catch { /* 已断开 */ }
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.on('error', () => finish(false))
    socket.on('close', () => finish(false))
    socket.on('connect', () => {
      socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\nUser-Agent: dsh-pocket-bridge\r\n\r\n`)
    })
    socket.on('data', chunk => {
      raw += chunk.toString('latin1')
      if (raw.length > 2048) raw = raw.slice(0, 2048)
      const match = raw.match(/^HTTP\/1\.[01] (\d{3})/)
      if (!match) return
      const code = Number(match[1])
      finish(code === 302 || code === 303 || code === 401)
    })
  })
}

/** 带 key 探测：回 3xx 说明这把 key 被该端口上的 Magpie Web 接受。 */
export function probeKey(port, key, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
  return new Promise(resolve => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: `/?k=${encodeURIComponent(key)}`,
      method: 'GET',
      timeout: timeoutMs,
    }, res => {
      const code = res.statusCode
      res.resume()
      finish(typeof code === 'number' && code >= 300 && code < 400)
    })
    function finish(ok) {
      req.destroy()
      resolve(ok)
    }
    req.on('timeout', () => finish(false))
    req.on('error', () => finish(false))
    req.end()
  })
}

export function portFree(port) {
  return new Promise(resolve => {
    const server = net.createServer()
    let done = false
    const finish = free => {
      if (done) return
      done = true
      try { server.close() } catch { /* 已关闭 */ }
      resolve(free)
    }
    server.once('error', () => finish(false))
    server.once('listening', () => finish(true))
    server.listen(port, '127.0.0.1')
    server.unref?.()
  })
}

export function findMagpieBinary(env = process.env) {
  const explicit = typeof env.MAGPIE_BIN === 'string' ? env.MAGPIE_BIN.trim() : ''
  const home = os.homedir()
  const names = process.platform === 'win32' ? ['magpie.exe', 'magpie'] : ['magpie']
  const candidates = []
  if (explicit) candidates.push(explicit)
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    for (const name of names) candidates.push(path.join(dir, name))
  }
  if (!explicit) {
    if (process.platform === 'darwin') {
      candidates.push('/Applications/Magpie.app/Contents/MacOS/magpie')
      candidates.push(path.join(home, 'Applications', 'Magpie.app', 'Contents', 'MacOS', 'magpie'))
      candidates.push('/opt/homebrew/bin/magpie', '/usr/local/bin/magpie')
    } else if (process.platform === 'win32') {
      if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'Programs', 'magpie', 'magpie.exe'))
      for (const key of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']) {
        if (env[key]) candidates.push(path.join(env[key], 'magpie', 'magpie.exe'))
      }
      candidates.push(path.join(home, 'go', 'bin', 'magpie.exe'))
    } else {
      candidates.push(path.join(home, '.local', 'bin', 'magpie'), '/usr/local/bin/magpie', '/usr/bin/magpie', '/opt/magpie/magpie')
      candidates.push(path.join(home, 'go', 'bin', 'magpie'))
    }
  }
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) return file
    } catch { /* 路径不存在 */ }
  }
  return null
}

/**
 * Magpie Web 自动定位：先认领「正在跑且 key 对得上」的实例，认不到再按需起一个自己的实例。
 *
 * 探测（`status`）只问端口、不拉起进程，用来如实上报按钮可用状态；真正取 key（`ensure`）
 * 由手机点击触发，必要时才启动 Magpie Web，避免电脑端在无人使用时多出后台进程。
 */
export function createMagpieAuto(options = {}) {
  const env = options.env ?? process.env
  const probe = options.probeWeb ?? probeWeb
  const checkKey = options.probeKey ?? probeKey
  const isFree = options.portFree ?? portFree
  const spawnImpl = options.spawn ?? spawnChild
  const findBinary = options.findBinary ?? (() => findMagpieBinary(env))
  const readKey = options.readStoredKey ?? (() => readStoredKey(env))
  const writeKey = options.writeStoredKey ?? (key => writeStoredKey(key, env))
  const autoStart = options.autoStart !== false
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS
  const pollIntervalMs = options.pollIntervalMs ?? 250
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const now = options.now ?? (() => Date.now())

  let generatedKey = ''
  let cache = null
  let inflight = null
  let statusInflight = null
  let starting = null

  function stableKey() {
    const fromEnv = cleanKey(env.MAGPIE_WEB_KEY)
    if (fromEnv) return fromEnv
    const stored = cleanKey(readKey())
    if (stored) return stored
    if (generatedKey) return generatedKey
    generatedKey = crypto.randomBytes(16).toString('hex')
    try { writeKey(generatedKey) } catch { /* 写不进去时本次进程内仍记得 */ }
    return generatedKey
  }

  function candidateKeys() {
    const keys = []
    for (const key of [cleanKey(env.MAGPIE_WEB_KEY), cleanKey(readKey()), stableKey()]) {
      if (key && !keys.includes(key)) keys.push(key)
    }
    return keys
  }

  async function findRunningPorts(preferredPort) {
    const candidates = candidatePorts(preferredPort, env)
    const results = await Promise.all(candidates.map(async port => ((await probe(port, probeTimeoutMs)) ? port : null)))
    return results.filter(port => port !== null)
  }

  /** 在正在监听的端口里找一个接受我们 key 的实例；没有则返回 null。 */
  async function adoptRunning(runningPorts, preferredPort) {
    const ordered = [...runningPorts].sort((a, b) => {
      const score = port => (port === preferredPort ? 0 : port < preferredPort ? port - preferredPort : 65535 + port)
      return score(a) - score(b)
    })
    const keys = candidateKeys()
    const pairs = []
    for (const port of ordered) {
      for (const key of keys) pairs.push({ port, key })
    }
    const verdicts = await Promise.all(pairs.map(async pair => ((await checkKey(pair.port, pair.key, probeTimeoutMs)) ? pair : null)))
    return verdicts.find(Boolean) ?? null
  }

  async function launchOwned(preferredPort) {
    if (starting) return starting
    const key = stableKey()
    starting = (async () => {
      const port = await pickFreePort(preferredPort)
      if (port === null) return null
      const binary = findBinary()
      if (!binary) return null
      try {
        const child = spawnImpl(binary, ['web', '--addr', `127.0.0.1:${port}`, '--no-open'], {
          env: { ...env, MAGPIE_WEB_KEY: key },
          detached: true,
          stdio: 'ignore',
        })
        child?.unref?.()
      } catch {
        return null
      }
      const deadline = now() + startTimeoutMs
      for (;;) {
        if (await probe(port, probeTimeoutMs) && await checkKey(port, key, probeTimeoutMs)) return { port, key }
        if (now() >= deadline) return null
        await new Promise(resolve => setTimeout(resolve, pollIntervalMs))
      }
    })().finally(() => { starting = null })
    return starting
  }

  async function pickFreePort(preferredPort) {
    const base = Number.isInteger(preferredPort) && preferredPort >= 1 && preferredPort <= 65535 ? preferredPort : DEFAULT_PORT
    for (let offset = 0; offset < PORT_SPAN; offset += 1) {
      const port = base + offset
      if (port <= 65535 && await isFree(port)) return port
    }
    return null
  }

  /**
   * 只探测不拉起：`available` 表示手机现在能打开 Magpie Web（已有可认领实例，或允许自动拉起且本机找得到 magpie）。
   */
  async function status(preferredPort, { force = false } = {}) {
    if (!force && cache && now() - cache.at < cacheTtlMs) {
      return { available: cache.available, port: cache.port }
    }
    if (!force && statusInflight) return statusInflight
    statusInflight = (async () => {
      const running = await findRunningPorts(preferredPort)
      const adopted = running.length > 0 ? await adoptRunning(running, preferredPort) : null
      const canLaunch = autoStart && Boolean(findBinary())
      const result = {
        available: Boolean(adopted) || canLaunch,
        port: adopted ? adopted.port : (running[0] ?? preferredPort),
      }
      cache = { ...result, at: now() }
      return { available: result.available, port: result.port }
    })().finally(() => { statusInflight = null })
    return statusInflight
  }

  /** 取可用实例与 key：优先复用缓存，其次认领，最后按需拉起。 */
  async function ensure(preferredPort) {
    if (inflight) return inflight
    inflight = (async () => {
      if (cache && cache.key && now() - cache.at < cacheTtlMs && await checkKey(cache.port, cache.key, probeTimeoutMs)) {
        return { port: cache.port, key: cache.key }
      }
      const running = await findRunningPorts(preferredPort)
      const adopted = running.length > 0 ? await adoptRunning(running, preferredPort) : null
      if (adopted) {
        cache = { ...adopted, available: true, at: now() }
        return adopted
      }
      if (!autoStart || !findBinary()) return null
      const launched = await launchOwned(preferredPort)
      if (!launched) return null
      cache = { ...launched, available: true, at: now() }
      return launched
    })().finally(() => { inflight = null })
    return inflight
  }

  function invalidate() {
    cache = null
  }

  return { status, ensure, invalidate }
}
