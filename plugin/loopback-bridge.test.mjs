import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { once } from 'node:events'
import net from 'node:net'
import test from 'node:test'
import { startLoopbackBridge } from './loopback-bridge.js'

const TOKEN = crypto.randomBytes(32).toString('hex')

function maskedFrame(opcode, payload) {
  const length = payload.length
  let header
  if (length < 126) {
    header = Buffer.alloc(2)
    header[1] = 0x80 | length
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4)
    header[1] = 0x80 | 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[1] = 0x80 | 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  header[0] = 0x80 | opcode
  const mask = crypto.randomBytes(4)
  const data = Buffer.from(payload)
  for (let index = 0; index < data.length; index += 1) data[index] ^= mask[index % 4]
  return Buffer.concat([header, mask, data])
}

class TestClient {
  constructor(socket, head, onFrame) {
    this.socket = socket
    this.buffer = Buffer.alloc(0)
    this.queue = []
    this.waiters = []
    this.closed = false
    this.onFrame = onFrame
    socket.on('data', chunk => this.feed(chunk))
    socket.on('close', () => {
      this.closed = true
      for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('socket closed'))
    })
    this.feed(head)
  }

  feed(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    const consume = () => {
      while (this.buffer.length >= 2) {
        const first = this.buffer[0]
        const second = this.buffer[1]
        assert.equal(first & 0x80, 0x80, 'server FIN')
        assert.equal(second & 0x80, 0, 'server frames are not masked')
        let length = second & 0x7f
        let offset = 2
        if (length === 126) {
          if (this.buffer.length < 4) return
          length = this.buffer.readUInt16BE(2)
          offset = 4
        } else if (length === 127) {
          if (this.buffer.length < 10) return
          length = Number(this.buffer.readBigUInt64BE(2))
          offset = 10
        }
        if (this.buffer.length < offset + length) return
        const payload = Buffer.from(this.buffer.subarray(offset, offset + length))
        this.buffer = this.buffer.subarray(offset + length)
        const opcode = first & 0x0f
        const message = opcode === 0x8
          ? { type: 'close', code: payload.length >= 2 ? payload.readUInt16BE(0) : 1005 }
          : { type: opcode === 0x1 ? 'text' : opcode === 0x2 ? 'binary' : 'other', data: payload }
        this.onFrame?.(message)
        const waiter = this.waiters.shift()
        if (waiter) waiter.resolve(message)
        else this.queue.push(message)
        if (opcode === 0x8) return
      }
    }
    consume()
  }

  next(timeoutMs = 2000) {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift())
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(new Error('timed out waiting for a WebSocket frame'))
      }, timeoutMs)
      const waiter = {
        resolve: value => { clearTimeout(timer); resolve(value) },
        reject: error => { clearTimeout(timer); reject(error) },
      }
      this.waiters.push(waiter)
    })
  }

  send(opcode, payload) {
    this.socket.write(maskedFrame(opcode, payload))
  }

  sendText(text) {
    this.send(0x1, Buffer.from(text, 'utf8'))
  }

  sendBinary(data) {
    this.send(0x2, data)
  }

  async close(code = 1000) {
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(code, 0)
    this.send(0x8, payload)
    await once(this.socket, 'close')
  }
}

async function connect(port, { token = TOKEN, path = '/bridge', onFrame } = {}) {
  const socket = net.createConnection({ host: '127.0.0.1', port })
  await once(socket, 'connect')
  const key = crypto.randomBytes(16).toString('base64')
  const lines = [
    `GET ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${key}`,
    'Sec-WebSocket-Version: 13',
  ]
  if (token !== null) lines.push(`Authorization: Bearer ${token}`)
  socket.write(`${lines.join('\r\n')}\r\n\r\n`)
  let raw = Buffer.alloc(0)
  const response = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('handshake timed out')), 2000)
    const onData = chunk => {
      raw = Buffer.concat([raw, chunk])
      const end = raw.indexOf('\r\n\r\n')
      if (end < 0) return
      clearTimeout(timer)
      socket.off('data', onData)
      resolve({ header: raw.subarray(0, end).toString('latin1'), head: raw.subarray(end + 4) })
    }
    socket.on('data', onData)
  })
  const status = Number(response.header.split('\r\n')[0].split(' ')[1])
  if (status !== 101) {
    socket.destroy()
    return { status, client: null }
  }
  return { status, client: new TestClient(socket, response.head, onFrame) }
}

test('rejects missing or wrong bearer tokens without creating a session', async () => {
  let calls = 0
  const bridge = startLoopbackBridge({ token: TOKEN, onConnection: () => { calls += 1 } })
  const port = await bridge.listen()
  assert.equal(bridge.host, '127.0.0.1')
  try {
    for (const token of [null, 'wrong-token', `${TOKEN}-suffix`]) {
      const { status, client } = await connect(port, { token })
      assert.equal(status, 401)
      assert.equal(client, null)
    }
    const badPath = await connect(port, { path: '/tunnel' })
    assert.equal(badPath.status, 401)
    assert.equal(calls, 0)
    const { status, client } = await connect(port)
    assert.equal(status, 101)
    client.socket.destroy()
  } finally {
    await bridge.close()
  }
})

test('forwards text, binary, multi-length payloads and ping across one connection', async () => {
  const bridge = startLoopbackBridge({
    token: TOKEN,
    onConnection(conn) {
      conn.onText = text => conn.sendText(`echo:${text}`)
      conn.onBinary = data => conn.sendBinary(Buffer.concat([Buffer.from('ack:'), data]))
    },
  })
  const port = await bridge.listen()
  try {
    const { status, client } = await connect(port)
    assert.equal(status, 101)
    client.sendText('你好，DSH Pocket Relay')
    assert.deepEqual(await client.next(), { type: 'text', data: Buffer.from('echo:你好，DSH Pocket Relay') })
    for (const size of [0, 1, 125, 126, 65535, 70000]) {
      const payload = crypto.randomBytes(size)
      client.sendBinary(payload)
      const reply = await client.next()
      assert.equal(reply.type, 'binary')
      assert.deepEqual(reply.data, Buffer.concat([Buffer.from('ack:'), payload]))
    }
    client.send(0x9, Buffer.from('ping'))
    const pong = await client.next()
    assert.equal(pong.type, 'other')
    assert.deepEqual(pong.data, Buffer.from('ping'))
    await client.close()
  } finally {
    await bridge.close()
  }
})

test('keeps concurrent phone connections and their state independent', async () => {
  const bridge = startLoopbackBridge({
    token: TOKEN,
    onConnection(conn) {
      conn.peerNumber = nextPeer++
      conn.onText = text => conn.sendText(`${conn.peerNumber}:${text}`)
      conn.onBinary = data => conn.sendBinary(Buffer.concat([Buffer.from([conn.peerNumber]), data]))
      conn.onClose = () => { closed += 1 }
    },
  })
  let nextPeer = 1
  let closed = 0
  const port = await bridge.listen()
  try {
    const first = (await connect(port)).client
    const second = (await connect(port)).client
    first.sendText('alpha')
    second.sendText('beta')
    assert.equal((await first.next()).data.toString(), '1:alpha')
    assert.equal((await second.next()).data.toString(), '2:beta')
    first.sendBinary(Buffer.from([0xaa]))
    second.sendBinary(Buffer.from([0xbb]))
    assert.deepEqual((await first.next()).data, Buffer.from([1, 0xaa]))
    assert.deepEqual((await second.next()).data, Buffer.from([2, 0xbb]))
    await first.close()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(closed, 1)
    second.sendText('still-here')
    assert.equal((await second.next()).data.toString(), '2:still-here')
    await second.close()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(closed, 2)
  } finally {
    await bridge.close()
  }
})

test('reclaims connections that stop answering heartbeat pings', async () => {
  let closed = 0
  const warnings = []
  const bridge = startLoopbackBridge({
    token: TOKEN,
    heartbeatIntervalMs: 40,
    idleTimeoutMs: 120,
    logger: { warn: (...args) => warnings.push(args) },
    onConnection(conn) {
      conn.onClose = () => { closed += 1 }
    },
  })
  const port = await bridge.listen()
  try {
    const stale = (await connect(port)).client
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(closed, 1)
    assert.equal(stale.closed, true)
    assert.ok(warnings.some(args => args[0]?.includes('closed idle session')))
    const fresh = (await connect(port)).client
    assert.equal(fresh.closed, false)
    await fresh.close()
  } finally {
    await bridge.close()
  }
})

test('keeps heartbeat-responsive connections alive while idle', async () => {
  let closed = 0
  let client
  const bridge = startLoopbackBridge({
    token: TOKEN,
    heartbeatIntervalMs: 40,
    idleTimeoutMs: 160,
    onConnection(conn) {
      conn.onText = text => conn.sendText(`echo:${text}`)
      conn.onClose = () => { closed += 1 }
    },
  })
  const port = await bridge.listen()
  try {
    const connected = await connect(port, {
      onFrame: message => {
        if (message.type === 'other' && client) client.send(0xa, message.data)
      },
    })
    client = connected.client
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.equal(closed, 0)
    client.sendText('still-alive')
    let reply
    do {
      reply = await client.next()
    } while (reply.type !== 'text')
    assert.equal(reply.data.toString(), 'echo:still-alive')
    await client.close()
  } finally {
    await bridge.close()
  }
})
