import crypto from 'node:crypto'
import http from 'node:http'
import { TextDecoder } from 'node:util'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_MESSAGE_BYTES = 1024 * 1024
const MAX_CONNECTIONS_DEFAULT = 32
const HEARTBEAT_INTERVAL_MS = 30_000
const IDLE_TIMEOUT_MS = 5 * 60_000
const utf8 = new TextDecoder('utf-8', { fatal: true })

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64')
}

function encodeServerFrame(opcode, payload = Buffer.alloc(0)) {
  const length = payload.length
  let header
  if (length < 126) {
    header = Buffer.alloc(2)
    header[1] = length
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4)
    header[1] = 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  header[0] = 0x80 | opcode
  return Buffer.concat([header, payload])
}

function hasValidToken(header, token) {
  const actual = Buffer.from(typeof header === 'string' ? header : '', 'utf8')
  const expected = Buffer.from(`Bearer ${token}`, 'utf8')
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
}

function rejectUpgrade(socket, status, reason) {
  if (!socket.writable) {
    socket.destroy()
    return
  }
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n`,
  )
}

/**
 * 设备端 DSH Pocket Relay sidecar 的仅回环桥接服务器。
 *
 * 每个经过 token 校验的 WebSocket 连接对应一台手机的一条 DSH 逻辑会话。
 * 回调收到独立连接对象；桥本身不共享应用流或文件任务状态。
 */
export function startLoopbackBridge({
  token,
  onConnection,
  maxConnections = MAX_CONNECTIONS_DEFAULT,
  logger,
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
  idleTimeoutMs = IDLE_TIMEOUT_MS,
}) {
  if (typeof token !== 'string' || token.length < 32) throw new Error('桥接 token 至少需要 32 个字符')
  if (typeof onConnection !== 'function') throw new Error('缺少桥接连接处理函数')
  const connections = new Set()
  let listening = false

  const server = http.createServer((request, response) => {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    response.end('DSH Pocket Relay bridge')
  })

  server.on('upgrade', (request, socket, head) => {
    let requestUrl
    try {
      requestUrl = new URL(request.url, 'http://127.0.0.1')
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request')
      return
    }
    if (requestUrl.pathname !== '/bridge' || !hasValidToken(request.headers.authorization, token)) {
      rejectUpgrade(socket, 401, 'Unauthorized')
      return
    }
    const key = request.headers['sec-websocket-key']
    if (
      request.method !== 'GET' ||
      request.headers.upgrade?.toLowerCase() !== 'websocket' ||
      request.headers['sec-websocket-version'] !== '13' ||
      typeof key !== 'string' ||
      Buffer.from(key, 'base64').length !== 16
    ) {
      rejectUpgrade(socket, 400, 'Bad Request')
      return
    }
    if (connections.size >= maxConnections) {
      logger?.warn?.('DSH Pocket Relay loopback bridge full: %d/%d connections', connections.size, maxConnections)
      rejectUpgrade(socket, 503, 'Too Many Clients')
      return
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n` +
        'Cache-Control: no-store\r\n\r\n',
    )
    socket.setNoDelay(true)

    const conn = createConnection(socket, {
      heartbeatIntervalMs,
      idleTimeoutMs,
      onIdleClose: () => {
        logger?.warn?.(
          'DSH Pocket Relay loopback bridge closed idle session (%d/%d remaining)',
          connections.size,
          maxConnections,
        )
      },
    })
    const peer = requestUrl.searchParams.get('peer')
    if (peer && /^[A-Za-z0-9_-]{1,128}$/.test(peer)) conn.peerId = peer
    connections.add(conn)
    try {
      onConnection(conn)
    } catch {
      connections.delete(conn)
      conn.close(1011)
      return
    }
    const closeHandler = conn.onClose
    conn.onClose = () => {
      connections.delete(conn)
      closeHandler?.()
    }
    if (head.length > 0) conn.feed(head)
  })

  async function listen() {
    if (listening) throw new Error('桥接服务器已经启动')
    await new Promise((resolve, reject) => {
      const onError = error => {
        server.off('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen({ host: '127.0.0.1', port: 0 })
    })
    listening = true
    return server.address().port
  }

  async function close() {
    for (const conn of [...connections]) conn.close(1001)
    connections.clear()
    if (!listening) return
    listening = false
    await new Promise(resolve => server.close(() => resolve()))
  }

  return {
    listen,
    close,
    get host() { return '127.0.0.1' },
    get port() { return listening ? server.address().port : null },
  }
}

function createConnection(socket, { heartbeatIntervalMs, idleTimeoutMs, onIdleClose }) {
  let closed = false
  let notified = false
  let lastActivityAt = Date.now()
  let heartbeatTimer = null
  let buffer = Buffer.alloc(0)
  let fragments = []
  let fragmentOpcode = 0
  let fragmentBytes = 0

  const conn = {
    get open() { return !closed },
    get bufferedAmount() { return socket.writableLength },
    sendText(text) {
      if (!closed && socket.writable) socket.write(encodeServerFrame(0x1, Buffer.from(text, 'utf8')))
    },
    sendBinary(data) {
      if (!closed && socket.writable) socket.write(encodeServerFrame(0x2, data))
    },
    close(code = 1000) {
      if (closed) return
      const payload = Buffer.alloc(2)
      payload.writeUInt16BE(code, 0)
      socket.write(encodeServerFrame(0x8, payload))
      closed = true
      socket.end()
    },
    feed(chunk) {
      buffer = Buffer.concat([buffer, chunk])
      consume()
    },
  }

  function fail(code = 1002) {
    conn.close(code)
  }

  function dispatch(opcode, payload) {
    if (opcode === 0x1) {
      let text
      try {
        text = utf8.decode(payload)
      } catch {
        fail(1007)
        return
      }
      conn.onText?.(text)
    } else if (opcode === 0x2) {
      conn.onBinary?.(payload)
    }
  }

  function consume() {
    while (!closed) {
      if (buffer.length < 2) return
      const fin = (buffer[0] & 0x80) !== 0
      const reserved = buffer[0] & 0x70
      const opcode = buffer[0] & 0x0f
      const masked = (buffer[1] & 0x80) !== 0
      let length = buffer[1] & 0x7f
      let offset = 2
      if (reserved !== 0 || !masked) {
        fail(1002)
        return
      }
      const isControl = (opcode & 0x8) !== 0
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        const huge = buffer.readBigUInt64BE(2)
        if (huge > BigInt(MAX_MESSAGE_BYTES)) {
          fail(1009)
          return
        }
        length = Number(huge)
        offset = 10
      }
      if (isControl && (!fin || length > 125)) {
        fail(1002)
        return
      }
      if (length > MAX_MESSAGE_BYTES || fragmentBytes + length > MAX_MESSAGE_BYTES) {
        fail(1009)
        return
      }
      if (buffer.length < offset + 4) return
      const mask = buffer.subarray(offset, offset + 4)
      offset += 4
      if (buffer.length < offset + length) return
      const payload = Buffer.from(buffer.subarray(offset, offset + length))
      for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4]
      buffer = buffer.subarray(offset + length)

      if (opcode === 0x8) {
        conn.close(1000)
        return
      }
      if (opcode === 0x9) {
        if (socket.writable) socket.write(encodeServerFrame(0xa, payload))
        continue
      }
      if (opcode === 0xa) continue
      if (opcode === 0x0) {
        if (fragmentOpcode === 0) {
          fail(1002)
          return
        }
        fragments.push(payload)
        fragmentBytes += payload.length
        if (fin) {
          const combined = Buffer.concat(fragments)
          const kind = fragmentOpcode
          fragments = []
          fragmentOpcode = 0
          fragmentBytes = 0
          dispatch(kind, combined)
        }
        continue
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (fragmentOpcode !== 0) {
          fail(1002)
          return
        }
        if (!fin) {
          fragmentOpcode = opcode
          fragments = [payload]
          fragmentBytes = payload.length
          continue
        }
        dispatch(opcode, payload)
        continue
      }
      fail(1002)
      return
    }
  }

  socket.on('data', chunk => {
    lastActivityAt = Date.now()
    conn.feed(chunk)
  })
  socket.on('error', finish)
  socket.on('close', finish)
  function finish() {
    if (notified) return
    notified = true
    closed = true
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    conn.onClose?.()
  }

  if (heartbeatIntervalMs > 0) {
    heartbeatTimer = setInterval(() => {
      if (closed) return
      if (Date.now() - lastActivityAt >= idleTimeoutMs) {
        conn.close(1001)
        finish()
        onIdleClose?.()
        return
      }
      if (socket.writable) socket.write(encodeServerFrame(0x9, Buffer.alloc(0)))
    }, heartbeatIntervalMs)
    heartbeatTimer.unref?.()
  }

  return conn
}
