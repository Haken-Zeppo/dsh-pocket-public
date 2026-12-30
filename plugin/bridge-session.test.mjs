import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { createBridgeSessionBroker } from './bridge-session.js'

const TYPE_OPEN = 1
const TYPE_OPEN_ACK = 2
const TYPE_DATA = 3
const TYPE_CLOSE = 4
const TYPE_ERROR = 5
const FILE_CHUNK_MAGIC = 0xF7

function delay(ms = 5) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function encodeFrame(streamId, type, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(6)
  header[0] = 1
  header.writeUInt32BE(streamId, 1)
  header[5] = type
  return Buffer.concat([header, payload])
}

function decodeFrame(data) {
  const rawType = data.readUInt8(5)
  const compressed = (rawType & 0x80) !== 0
  let payload = data.subarray(6)
  if (compressed) payload = zlib.gunzipSync(payload)
  return {
    streamId: data.readUInt32BE(1),
    type: rawType & 0x7f,
    payload,
    compressed,
  }
}

function fakeConnection() {
  return {
    open: true,
    texts: [],
    binaries: [],
    sendText(text) { this.texts.push(text) },
    sendBinary(data) { this.binaries.push(Buffer.from(data)) },
    close() {
      if (!this.open) return
      this.open = false
      this.onClose?.()
    },
  }
}

async function takeJson(conn, predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (let index = 0; index < conn.texts.length; index += 1) {
      const value = JSON.parse(conn.texts[index])
      if (!predicate(value)) continue
      conn.texts.splice(index, 1)
      return value
    }
    await delay()
  }
  throw new Error(`timed out waiting for JSON message; queued=${conn.texts.join(' | ')}`)
}

async function takeFrame(conn, predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (let index = 0; index < conn.binaries.length; index += 1) {
      const data = conn.binaries[index]
      if (data[0] !== 1) continue
      const frame = decodeFrame(data)
      if (!predicate(frame)) continue
      conn.binaries.splice(index, 1)
      return frame
    }
    await delay()
  }
  throw new Error('timed out waiting for a DSH frame')
}

function encodeFileChunk(id, offset, data) {
  const header = Buffer.from(JSON.stringify({ id, offset }), 'utf8')
  const packet = Buffer.alloc(5 + header.length + data.length)
  packet[0] = FILE_CHUNK_MAGIC
  packet.writeUInt32BE(header.length, 1)
  header.copy(packet, 5)
  data.copy(packet, 5 + header.length)
  return packet
}

function decodeFileChunk(data) {
  const headerLength = data.readUInt32BE(1)
  const header = JSON.parse(data.subarray(5, 5 + headerLength).toString('utf8'))
  return { id: header.id, offset: header.offset, payload: data.subarray(5 + headerLength) }
}

async function receiveDownload(conn, id) {
  const chunks = []
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    for (let index = 0; index < conn.binaries.length; index += 1) {
      const data = conn.binaries[index]
      if (data[0] !== FILE_CHUNK_MAGIC) continue
      const chunk = decodeFileChunk(data)
      if (chunk.id !== id) continue
      chunks.push(chunk)
      conn.binaries.splice(index, 1)
      index -= 1
    }
    const doneIndex = conn.texts.findIndex(text => {
      const value = JSON.parse(text)
      return value.type === 'file-transfer-done' && value.id === id
    })
    if (doneIndex >= 0) {
      conn.texts.splice(doneIndex, 1)
      chunks.sort((left, right) => left.offset - right.offset)
      return Buffer.concat(chunks.map(chunk => chunk.payload))
    }
    await delay()
  }
  throw new Error('timed out waiting for file download completion')
}

async function fixture(options = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-pocket-bridge-session-'))
  const targets = new Set()
  let targetNumber = 0
  const target = net.createServer(socket => {
    targetNumber += 1
    targets.add(socket)
    socket.on('close', () => targets.delete(socket))
    socket.on('error', () => {})
    socket.write(`IDENT:${targetNumber}`)
    socket.on('data', data => socket.write(data))
  })
  await new Promise(resolve => target.listen({ host: '127.0.0.1', port: 0 }, resolve))
  const targetPort = target.address().port
  const broker = createBridgeSessionBroker({
    getTarget: options.getTarget ?? (() => ({ host: '127.0.0.1', port: targetPort })),
    getFileRoot: () => root,
    getAllowAllDirectories: options.getAllowAllDirectories,
    onPeerSeen: options.onPeerSeen,
    onPeerInfo: options.onPeerInfo,
    getHostInfo: options.getHostInfo ?? (() => ({ name: 'Test PC', webPort: targetPort, fileRoot: root, endpointId: 'test-endpoint' })),
    getLoginUrl: () => 'http://127.0.0.1/login?token=secret-login-token',
    getMagpieLoginKey: options.getMagpieLoginKey ?? (() => null),
    onNotificationAction: options.onNotificationAction,
  })
  async function cleanup() {
    broker.closeAll()
    for (const socket of targets) socket.destroy()
    await new Promise(resolve => target.close(resolve))
    await fsp.rm(root, { recursive: true, force: true })
  }
  return { root, broker, cleanup, targetPort }
}

test('host info omits legacy routes and streams stay isolated across phones', async () => {
  const { broker, cleanup } = await fixture()
  try {
    const first = fakeConnection()
    const second = fakeConnection()
    broker.accept(first)
    broker.accept(second)
    const firstInfo = await takeJson(first, value => value.type === 'host-info')
    const secondInfo = await takeJson(second, value => value.type === 'host-info')
    assert.equal(firstInfo.name, 'Test PC')
    for (const info of [firstInfo, secondInfo]) {
      assert.ok(info.webPort > 0)
      assert.equal(info.endpointId, 'test-endpoint')
      for (const legacy of ['directPort', 'lanAddresses', 'publicAddress', 'udpCandidates', 'udpNat', 'udpStun']) {
        assert.equal(Object.hasOwn(info, legacy), false, `${legacy} must not be advertised by the new route`)
      }
    }
    for (const conn of [first, second]) {
      const login = await takeJson(conn, value => value.type === 'login-url')
      assert.match(login.url, /^http:\/\/127\.0\.0\.1\/login\?/)
    }

    first.onBinary(encodeFrame(1, TYPE_OPEN))
    second.onBinary(encodeFrame(1, TYPE_OPEN))
    const firstAck = await takeFrame(first, frame => frame.type === TYPE_OPEN_ACK && frame.streamId === 1)
    const secondAck = await takeFrame(second, frame => frame.type === TYPE_OPEN_ACK && frame.streamId === 1)
    assert.equal(firstAck.streamId, secondAck.streamId)
    const firstGreeting = await takeFrame(first, frame => frame.type === TYPE_DATA)
    const secondGreeting = await takeFrame(second, frame => frame.type === TYPE_DATA)
    assert.notEqual(firstGreeting.payload.toString(), secondGreeting.payload.toString())
    assert.match(firstGreeting.payload.toString(), /^IDENT:\d+$/)
    assert.match(secondGreeting.payload.toString(), /^IDENT:\d+$/)

    first.onBinary(encodeFrame(1, TYPE_DATA, Buffer.from('only-first')))
    assert.equal((await takeFrame(first, frame => frame.type === TYPE_DATA)).payload.toString(), 'only-first')
    second.onBinary(encodeFrame(1, TYPE_DATA, Buffer.from('only-second')))
    assert.equal((await takeFrame(second, frame => frame.type === TYPE_DATA)).payload.toString(), 'only-second')
    await delay(30)
    assert.equal(first.binaries.length, 0)
    assert.equal(second.binaries.length, 0)

    first.close()
    second.onBinary(encodeFrame(1, TYPE_DATA, Buffer.from('still-second')))
    assert.equal((await takeFrame(second, frame => frame.type === TYPE_DATA)).payload.toString(), 'still-second')
    let closeSeen = null
    try {
      await takeFrame(second, frame => frame.type === TYPE_CLOSE, 100)
    } catch {
      closeSeen = false
    }
    assert.equal(closeSeen, false)
  } finally {
    await cleanup()
  }
})

test('same stream and file ids on two phones use separate streams and file tasks', async () => {
  const { root, broker, cleanup } = await fixture()
  try {
    await fsp.writeFile(path.join(root, 'a.txt'), 'AAA')
    await fsp.writeFile(path.join(root, 'b.txt'), 'BBB-two')
    const first = fakeConnection()
    const second = fakeConnection()
    broker.accept(first)
    broker.accept(second)
    await takeJson(first, value => value.type === 'host-info')
    await takeJson(first, value => value.type === 'login-url')
    await takeJson(second, value => value.type === 'host-info')
    await takeJson(second, value => value.type === 'login-url')

    first.onText(JSON.stringify({ type: 'file-upload-start', id: 1, name: 'from-a.txt', path: '', size: 3 }))
    second.onText(JSON.stringify({ type: 'file-upload-start', id: 1, name: 'from-b.txt', path: '', size: 3 }))
    await takeJson(first, value => value.type === 'file-upload-ready' && value.id === 1)
    await takeJson(second, value => value.type === 'file-upload-ready' && value.id === 1)
    first.onBinary(encodeFileChunk(1, 0, Buffer.from('ONE')))
    second.onBinary(encodeFileChunk(1, 0, Buffer.from('TWO')))
    await delay(40)
    first.onText(JSON.stringify({ type: 'file-upload-end', id: 1 }))
    second.onText(JSON.stringify({ type: 'file-upload-end', id: 1 }))
    await takeJson(first, value => value.type === 'file-transfer-done' && value.id === 1)
    await takeJson(second, value => value.type === 'file-transfer-done' && value.id === 1)
    assert.equal(await fsp.readFile(path.join(root, 'from-a.txt'), 'utf8'), 'ONE')
    assert.equal(await fsp.readFile(path.join(root, 'from-b.txt'), 'utf8'), 'TWO')

    first.onText(JSON.stringify({ type: 'file-download-start', id: 1, path: 'a.txt' }))
    second.onText(JSON.stringify({ type: 'file-download-start', id: 1, path: 'b.txt' }))
    const firstInfo = await takeJson(first, value => value.type === 'file-transfer-info' && value.id === 1)
    const secondInfo = await takeJson(second, value => value.type === 'file-transfer-info' && value.id === 1)
    assert.equal(firstInfo.size, 3)
    assert.equal(secondInfo.size, 7)
    assert.equal((await receiveDownload(first, 1)).toString(), 'AAA')
    assert.equal((await receiveDownload(second, 1)).toString(), 'BBB-two')

    first.onText(JSON.stringify({ type: 'file-list', id: 1, path: '..' }))
    const denied = await takeJson(first, value => value.type === 'file-list-result' && value.id === 1)
    assert.deepEqual(denied.entries, [])
    assert.equal(typeof denied.error, 'string')
    assert.ok(denied.error.length > 0)
  } finally {
    await cleanup()
  }
})

test('allow-all phone lists and downloads absolute paths outside the configured file root', async () => {
  const { root, broker, cleanup } = await fixture({
    getAllowAllDirectories: peerId => peerId === 'allowed-phone',
  })
  const outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-pocket-outside-'))
  try {
    await fsp.writeFile(path.join(outside, 'outside.txt'), 'OUTSIDE')
    const allowed = fakeConnection()
    allowed.peerId = 'allowed-phone'
    const restricted = fakeConnection()
    restricted.peerId = 'restricted-phone'
    broker.accept(allowed)
    broker.accept(restricted)
    const allowedInfo = await takeJson(allowed, value => value.type === 'host-info')
    const restrictedInfo = await takeJson(restricted, value => value.type === 'host-info')
    assert.equal(allowedInfo.allowAllDirectories, true)
    assert.equal(restrictedInfo.allowAllDirectories, false)

    allowed.onText(JSON.stringify({ type: 'file-list', id: 7, path: outside }))
    const listed = await takeJson(allowed, value => value.type === 'file-list-result' && value.id === 7)
    assert.equal(listed.allowAll, true)
    assert.equal(listed.error, undefined)
    assert.ok(listed.entries.some(entry => entry.name === 'outside.txt' && entry.path === path.join(outside, 'outside.txt')))

    allowed.onText(JSON.stringify({ type: 'file-download-start', id: 8, path: path.join(outside, 'outside.txt') }))
    await takeJson(allowed, value => value.type === 'file-transfer-info' && value.id === 8)
    assert.equal((await receiveDownload(allowed, 8)).toString(), 'OUTSIDE')

    restricted.onText(JSON.stringify({ type: 'file-list', id: 9, path: outside }))
    const denied = await takeJson(restricted, value => value.type === 'file-list-result' && value.id === 9)
    assert.deepEqual(denied.entries, [])
    assert.equal(typeof denied.error, 'string')

    restricted.onText(JSON.stringify({ type: 'file-download-start', id: 10, path: path.join(outside, 'outside.txt') }))
    const deniedDownload = await takeJson(restricted, value => value.type === 'file-transfer-error' && value.id === 10)
    assert.ok(deniedDownload.message.length > 0)

    const seen = []
    broker.closeAll()
    assert.equal(seen.length, 0)
    assert.ok(root.length > 0)
  } finally {
    await fsp.rm(outside, { recursive: true, force: true })
    await cleanup()
  }
})

test('reports the authenticated peer id and disconnects one phone without touching others', async () => {
  const seen = []
  const { broker, cleanup } = await fixture({ onPeerSeen: peerId => seen.push(peerId) })
  try {
    const first = fakeConnection()
    const second = fakeConnection()
    first.peerId = 'phone-a'
    second.peerId = 'phone-b'
    broker.accept(first)
    broker.accept(second)
    assert.deepEqual(seen.sort(), ['phone-a', 'phone-b'])
    assert.deepEqual(broker.getPeerIds().sort(), ['phone-a', 'phone-b'])
    assert.equal(broker.closePeer('phone-a'), 1)
    assert.equal(first.open, false)
    assert.equal(second.open, true)
    assert.deepEqual(broker.getPeerIds(), ['phone-b'])
  } finally {
    await cleanup()
  }
})

test('broadcasts text control messages to every authenticated session', async () => {
  const { broker, cleanup } = await fixture()
  try {
    const first = fakeConnection()
    const second = fakeConnection()
    broker.accept(first)
    broker.accept(second)
    await takeJson(first, value => value.type === 'host-info')
    await takeJson(first, value => value.type === 'login-url')
    await takeJson(second, value => value.type === 'host-info')
    await takeJson(second, value => value.type === 'login-url')

    const alert = { type: 'notify-alert', id: 'evt_1', titleKey: 'session.failed' }
    assert.equal(broker.broadcastText(alert), 2)
    assert.deepEqual(await takeJson(first, value => value.type === 'notify-alert'), alert)
    assert.deepEqual(await takeJson(second, value => value.type === 'notify-alert'), alert)

    first.close()
    assert.equal(broker.broadcastText({ type: 'notify-alert', id: 'evt_2' }), 1)
    assert.equal((await takeJson(second, value => value.type === 'notify-alert')).id, 'evt_2')

    broker.closeAll()
    assert.equal(broker.broadcastText({ type: 'notify-alert', id: 'evt_3' }), 0)
  } finally {
    await cleanup()
  }
})

test('TYPE_OPEN service payload selects the allowlisted target', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-pocket-service-'))
  const greetings = new Map()
  const startTarget = async name => {
    const server = net.createServer(socket => {
      socket.write(name)
      socket.on('data', data => socket.write(data))
    })
    await new Promise(resolve => server.listen({ host: '127.0.0.1', port: 0 }, resolve))
    greetings.set(name, server.address().port)
    return server
  }
  const dsh = await startTarget('DSH')
  const magpie = await startTarget('MAGPIE')
  const sockets = new Set()
  const track = server => {
    const original = server.listeners('connection')[0]
    server.removeAllListeners('connection')
    server.on('connection', socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => {})
      original(socket)
    })
  }
  track(dsh)
  track(magpie)
  const broker = createBridgeSessionBroker({
    getTarget: service => ({
      host: '127.0.0.1',
      port: greetings.get(service === 'magpie' ? 'MAGPIE' : 'DSH'),
    }),
    getFileRoot: () => root,
    getHostInfo: () => ({ name: 'Test PC', fileRoot: root, endpointId: 'test-endpoint' }),
    getLoginUrl: () => null,
    getMagpieLoginKey: () => null,
  })
  const conn = fakeConnection()
  broker.accept(conn)
  await takeJson(conn, value => value.type === 'host-info')

  conn.onBinary(encodeFrame(7, TYPE_OPEN, Buffer.from([1, 0, 0])))
  await takeFrame(conn, frame => frame.type === TYPE_OPEN_ACK && frame.streamId === 7)
  assert.match((await takeFrame(conn, frame => frame.type === TYPE_DATA && frame.streamId === 7)).payload.toString(), /^MAGPIE/)

  conn.onBinary(encodeFrame(8, TYPE_OPEN))
  await takeFrame(conn, frame => frame.type === TYPE_OPEN_ACK && frame.streamId === 8)
  assert.match((await takeFrame(conn, frame => frame.type === TYPE_DATA && frame.streamId === 8)).payload.toString(), /^DSH/)

  conn.onBinary(encodeFrame(9, TYPE_OPEN, Buffer.from([9, 0, 0])))
  const error = await takeFrame(conn, frame => frame.type === TYPE_ERROR && frame.streamId === 9)
  assert.match(error.payload.toString(), /unknown target service/)
  await takeFrame(conn, frame => frame.type === TYPE_CLOSE && frame.streamId === 9)

  broker.closeAll()
  for (const socket of sockets) socket.destroy()
  await new Promise(resolve => dsh.close(resolve))
  await new Promise(resolve => magpie.close(resolve))
  await fsp.rm(root, { recursive: true, force: true })
})

test('request-magpie-login returns the key and keeps it out of host info', async () => {
  const { broker, cleanup } = await fixture({
    getMagpieLoginKey: async () => 'test-magpie-web-key-1234567890',
  })
  try {
    const conn = fakeConnection()
    broker.accept(conn)
    const info = await takeJson(conn, value => value.type === 'host-info')
    assert.equal(JSON.stringify(info).includes('test-magpie-web-key'), false)

    conn.onText(JSON.stringify({ type: 'request-magpie-login', requestId: 'req-1' }))
    const login = await takeJson(conn, value => value.type === 'magpie-login' && value.requestId === 'req-1')
    assert.equal(login.key, 'test-magpie-web-key-1234567890')
  } finally {
    await cleanup()
  }
})

test('request-magpie-login reports a fixed error when no key is available', async () => {
  const { broker, cleanup } = await fixture()
  try {
    const conn = fakeConnection()
    broker.accept(conn)
    await takeJson(conn, value => value.type === 'host-info')
    conn.onText(JSON.stringify({ type: 'request-magpie-login', requestId: 'req-2' }))
    const error = await takeJson(conn, value => value.type === 'magpie-login-error' && value.requestId === 'req-2')
    assert.equal(error.message, '无法获取 Magpie Web key')
  } finally {
    await cleanup()
  }
})

test('notify-action is handled and its result goes back to the same connection', async () => {
  const seen = []
  const { broker, cleanup } = await fixture({
    onNotificationAction: data => {
      seen.push(data)
      return {
        type: 'notify-action-result',
        v: 1,
        eventId: data.eventId,
        accepted: true,
        outcome: 'allowed-once',
      }
    },
  })
  try {
    const first = fakeConnection()
    const second = fakeConnection()
    broker.accept(first)
    broker.accept(second)
    for (const conn of [first, second]) {
      await takeJson(conn, value => value.type === 'host-info')
      await takeJson(conn, value => value.type === 'login-url')
    }

    first.onText(JSON.stringify({
      type: 'notify-action',
      v: 1,
      eventId: 'evt_1',
      sessionId: 'session_abc',
      action: 'approve',
    }))
    const result = await takeJson(first, value => value.type === 'notify-action-result')
    assert.deepEqual(result, {
      type: 'notify-action-result',
      v: 1,
      eventId: 'evt_1',
      accepted: true,
      outcome: 'allowed-once',
    })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].eventId, 'evt_1')

    await delay(20)
    assert.equal(second.texts.some(text => JSON.parse(text).type === 'notify-action-result'), false)
  } finally {
    await cleanup()
  }
})

test('notify-action without a handler returns an accepted false result', async () => {
  const { broker, cleanup } = await fixture()
  try {
    const conn = fakeConnection()
    broker.accept(conn)
    await takeJson(conn, value => value.type === 'host-info')
    conn.onText(JSON.stringify({
      type: 'notify-action',
      v: 1,
      eventId: 'evt_missing',
      sessionId: 'session_abc',
      action: 'approve',
    }))
    const result = await takeJson(conn, value => value.type === 'notify-action-result')
    assert.equal(result.type, 'notify-action-result')
    assert.equal(result.v, 1)
    assert.equal(result.eventId, 'evt_missing')
    assert.equal(result.accepted, false)
    assert.equal(Object.hasOwn(result, 'outcome'), false)
  } finally {
    await cleanup()
  }
})
test('async getHostInfo is awaited so host-info carries the discovered Magpie port', async () => {
  const { broker, cleanup } = await fixture({
    getHostInfo: async () => {
      await delay(20)
      return { name: 'Test PC', magpieWebAvailable: true, magpieWebPort: 3456 }
    },
  })
  try {
    const conn = fakeConnection()
    broker.accept(conn)
    const info = await takeJson(conn, value => value.type === 'host-info')
    assert.equal(info.magpieWebAvailable, true)
    assert.equal(info.magpieWebPort, 3456)
  } finally {
    await cleanup()
  }
})

test('capability negotiation enables gzip on data frames', async () => {
  const { broker, cleanup } = await fixture()
  try {
    const conn = fakeConnection()
    broker.accept(conn)
    conn.onText(JSON.stringify({ type: 'pocket-capability', v: 1, compress: true }))
    const ack = await takeJson(conn, value => value.type === 'pocket-capability-ack')
    assert.equal(ack.compress, true)
    conn.onBinary(encodeFrame(3, TYPE_OPEN))
    await takeFrame(conn, frame => frame.type === TYPE_OPEN_ACK)
    const payload = Buffer.from('x'.repeat(2048))
    conn.onBinary(encodeFrame(3, TYPE_DATA, payload))
    const frame = await takeFrame(conn, candidate =>
      candidate.type === TYPE_DATA && candidate.streamId === 3 && candidate.compressed,
    )
    assert.deepEqual(frame.payload, payload)
  } finally {
    await cleanup()
  }
})

test('capability message reports phone device info to the host', async () => {
  const reported = []
  const { broker, cleanup } = await fixture({
    onPeerInfo: (peerId, device) => reported.push({ peerId, device }),
  })
  try {
    const conn = fakeConnection()
    conn.peerId = 'phone-model'
    broker.accept(conn)
    conn.onText(JSON.stringify({
      type: 'pocket-capability',
      v: 1,
      compress: true,
      device: { model: 'Xiaomi 14 Pro', osVersion: 'Android 14 (API 34)', appVersion: '0.2.3' },
    }))
    await takeJson(conn, value => value.type === 'pocket-capability-ack')
    assert.equal(reported.length, 1)
    assert.equal(reported[0].peerId, 'phone-model')
    assert.deepEqual(reported[0].device, {
      model: 'Xiaomi 14 Pro',
      osVersion: 'Android 14 (API 34)',
      appVersion: '0.2.3',
    })
  } finally {
    await cleanup()
  }
})
