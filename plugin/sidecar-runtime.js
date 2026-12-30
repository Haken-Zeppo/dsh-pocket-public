import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { startLoopbackBridge } from './loopback-bridge.js'
import { createBridgeSessionBroker } from './bridge-session.js'
import { reapStaleSidecars } from './orphan-sidecars.js'

const READY_TIMEOUT_MS = 20_000
const RESTART_MAX_MS = 30_000

export function defaultSidecarPath() {
  const directory = path.dirname(fileURLToPath(import.meta.url))
  const executable = process.platform === 'win32' ? 'dsh-pocket-sidecar.exe' : 'dsh-pocket-sidecar'
  return path.join(directory, 'bin', `${process.platform}-${process.arch}`, executable)
}

/**
 * 管理一个 DSH Pocket Relay sidecar 进程及其回环桥。
 *
 * 桥 token 只存在于本次调用的闭包、桥服务器与子进程的标准输入中；不写设置、不写日志。
 */
export function startSidecarRuntime(options) {
  const state = {
    endpointId: null,
    peerAddress: null,
    child: null,
    bridge: null,
    broker: null,
    stopping: false,
    started: false,
    everReady: false,
    port: null,
    ready: null,
    restartTimer: null,
    restartAttempts: 0,
  }
  const token = crypto.randomBytes(32).toString('hex')
  const broker = createBridgeSessionBroker({
    getTarget: options.getTarget,
    getFileRoot: options.getFileRoot,
    getAllowAllDirectories: options.getAllowAllDirectories,
    onPeerSeen: options.onPeerSeen,
    onPeerInfo: options.onPeerInfo,
    getHostInfo: async peerId => ({
      ...((await options.getHostInfo?.(peerId)) ?? {}),
      endpointId: state.endpointId,
    }),
    getLoginUrl: options.getLoginUrl,
    getMagpieLoginKey: options.getMagpieLoginKey,
    onNotificationAction: options.onNotificationAction,
    onSessionReady: options.onSessionReady,
    logger: options.logger,
  })
  state.broker = broker
  const bridge = startLoopbackBridge({
    token,
    maxConnections: 32,
    onConnection: conn => broker.accept(conn),
    logger: options.logger,
  })
  state.bridge = bridge

  function resolveExecutable() {
    return options.sidecarPath || defaultSidecarPath()
  }

  function scheduleRestart(reason) {
    if (state.stopping || state.restartTimer || !state.everReady) return
    const attempt = state.restartAttempts
    state.restartAttempts += 1
    const delay = Math.min(RESTART_MAX_MS, 1000 * (2 ** Math.min(attempt, 5)))
    options.logger?.warn?.(
      'DSH Pocket Relay sidecar stopped (%s); retrying in %d ms',
      reason,
      delay,
    )
    state.restartTimer = setTimeout(() => {
      state.restartTimer = null
      if (state.stopping) return
      options.logger?.info?.('DSH Pocket Relay sidecar restarting')
      launch().then(() => {
        options.logger?.info?.('DSH Pocket Relay sidecar restarted')
      }).catch(error => {
        if (!state.stopping) scheduleRestart(error?.message || 'restart failed')
      })
    }, delay)
  }

  async function launch() {
    const executable = resolveExecutable()
    if (!fs.existsSync(executable)) {
      throw new Error(`DSH Pocket Relay sidecar not found: ${executable}`)
    }
    const child = spawn(executable, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    state.child = child
    const readiness = new Promise((resolve, reject) => {
      state.ready = { resolve, reject, settled: false, child }
    })
    const settle = (ok, value) => {
      const current = state.ready
      if (!current || current.child !== child || current.settled) return
      current.settled = true
      if (ok) current.resolve(value)
      else current.reject(value)
    }
    const timer = setTimeout(() => {
      if (!state.ready || state.ready.child !== child || state.ready.settled) return
      const error = new Error('DSH Pocket Relay sidecar did not become ready in time')
      settle(false, error)
      try { child.kill() } catch { /* 已退出 */ }
    }, READY_TIMEOUT_MS)

    child.on('error', error => {
      settle(false, new Error(`DSH Pocket Relay sidecar failed to start: ${error.message}`))
      if (!state.stopping) scheduleRestart(error.message)
    })
    child.on('exit', (code, signal) => {
      if (state.child === child) state.child = null
      broker.closeAll()
      const detail = signal ? `signal ${signal}` : `code ${code}`
      settle(false, new Error(`DSH Pocket Relay sidecar exited (${detail})`))
      const current = state.ready
      if (current?.child === child) state.ready = null
      if (!state.stopping) scheduleRestart(detail)
    })
    const stdout = createInterface({ input: child.stdout })
    stdout.on('line', line => {
      let event
      try {
        event = JSON.parse(line)
      } catch {
        options.logger?.info?.('DSH Pocket Relay sidecar: %s', line)
        return
      }
      if (event?.type === 'ready' && typeof event.endpoint_id === 'string') {
        clearTimeout(timer)
        state.endpointId = event.endpoint_id
        state.peerAddress = event.peer_address ?? null
        state.everReady = true
        state.restartAttempts = 0
        settle(true, { endpointId: state.endpointId, peerAddress: state.peerAddress })
      }
    })
    const stderr = createInterface({ input: child.stderr })
    stderr.on('line', line => {
      if (line.trim()) options.logger?.warn?.('DSH Pocket Relay sidecar: %s', line)
    })
    // 保留 stdin 打开：子进程把 stdin EOF 当作父进程退出，据此自行结束，避免成为孤儿。
    child.stdin.on('error', () => { /* 子进程已退出时写入会触发 EPIPE */ })
    child.stdin.write(`${JSON.stringify({
      bridge_url: `ws://127.0.0.1:${state.port}/bridge`,
      bridge_token: token,
      pairing_code: options.pairingCode,
      state_path: options.statePath,
      server_url: options.serverUrl,
      relay_only: options.relayOnly !== false,
      trusted_peers_path: options.trustedPeersPath || `${options.statePath}.trusted.json`,
    })}\n`)
    return await readiness
  }

  async function close() {
    state.stopping = true
    if (state.restartTimer) {
      clearTimeout(state.restartTimer)
      state.restartTimer = null
    }
    if (state.ready && !state.ready.settled) {
      const pending = state.ready
      pending.settled = true
      pending.reject(new Error('DSH Pocket Relay sidecar stopped'))
    }
    broker.closeAll()
    const child = state.child
    state.child = null
    if (child && child.exitCode === null) {
      child.kill()
    }
    await bridge.close().catch(() => {})
  }

  async function start() {
    if (state.started) throw new Error('DSH Pocket Relay sidecar already started')
    state.started = true
    try {
      state.port = await bridge.listen()
      await reapStaleSidecars({ executablePath: resolveExecutable(), ownPid: process.pid, logger: options.logger }).catch(() => 0)
      return await launch()
    } catch (error) {
      await close()
      throw error
    }
  }

  return {
    start,
    close,
    broadcastText: payload => broker.broadcastText(payload),
    broadcastHostInfo: build => broker.broadcastHostInfo(build),
    disconnectPeer: peerId => broker.closePeer(peerId),
    getPeerIds: () => broker.getPeerIds(),
    get sessionCount() { return broker.sessionCount },
    get endpointId() { return state.endpointId },
    get peerAddress() { return state.peerAddress },
    get port() { return bridge.port },
  }
}
