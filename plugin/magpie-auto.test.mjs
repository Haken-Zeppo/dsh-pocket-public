import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { candidatePorts, createMagpieAuto, magpieKeyFile } from './magpie-auto.js'

function makeAuto(overrides = {}) {
  const state = {
    running: new Map(),
    freePorts: new Set(),
    spawned: [],
    binary: '/mock/magpie',
    storedKey: '',
  }
  const options = {
    env: overrides.env ?? {},
    probeWeb: async port => state.running.has(port),
    probeKey: async (port, key) => state.running.get(port) === key,
    portFree: async port => !state.running.has(port),
    spawn: (bin, args, opts) => {
      state.spawned.push({ bin, args, env: opts.env })
      const match = /:(\d+)$/.exec(args[args.indexOf('--addr') + 1])
      const port = Number(match[1])
      state.running.set(port, opts.env.MAGPIE_WEB_KEY)
      return { unref() {} }
    },
    findBinary: () => state.binary,
    readStoredKey: () => state.storedKey,
    writeStoredKey: key => { state.storedKey = key },
    pollIntervalMs: 1,
    cacheTtlMs: 1000,
    ...overrides,
  }
  return { auto: createMagpieAuto(options), state }
}

test('key file path honors MAGPIE_WEB_KEY_FILE and DSH_HOME', () => {
  assert.equal(magpieKeyFile({ MAGPIE_WEB_KEY_FILE: '/tmp/custom-key' }), path.resolve('/tmp/custom-key'))
  assert.equal(magpieKeyFile({ DSH_HOME: '/tmp/dsh-home' }), path.join('/tmp/dsh-home', 'magpie-web-key'))
  assert.ok(magpieKeyFile({}).endsWith(path.join('.dsh', 'magpie-web-key')))
})

test('candidate ports put preferred port first and include nearby ports once', () => {
  const ports = candidatePorts(3450, { MAGPIE_WEB_PORT: '3451' })
  assert.equal(ports[0], 3450)
  assert.ok(ports.includes(3451))
  assert.ok(ports.includes(3430))
  assert.equal(new Set(ports).size, ports.length)
  assert.ok(ports.length < 40)
})

test('finds a Magpie Web running on a non-default port and reports it available without spawning', async () => {
  const { auto, state } = makeAuto()
  state.storedKey = 'stored-key-1234567890'
  state.running.set(3430, 'other-key-1234567890')
  state.running.set(3433, 'stored-key-1234567890')

  const status = await auto.status(3430)
  assert.equal(status.available, true)
  assert.equal(status.port, 3433)
  assert.equal(state.spawned.length, 0)

  const found = await auto.ensure(3430)
  assert.equal(found.port, 3433)
  assert.equal(found.key, 'stored-key-1234567890')
  assert.equal(state.spawned.length, 0)
})

test('uses MAGPIE_WEB_KEY from environment when running instance was started with it', async () => {
  const { auto, state } = makeAuto({ env: { MAGPIE_WEB_KEY: 'env-key-123456789012' } })
  state.storedKey = 'other-stored-key-12345'
  state.running.set(3431, 'env-key-123456789012')
  state.running.set(3430, 'foreign-key-12345678')
  const found = await auto.ensure(3430)
  assert.equal(found.port, 3431)
  assert.equal(found.key, 'env-key-123456789012')
})

test('adopts an instance matching the key file read from MAGPIE_WEB_KEY_FILE', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-auto-key-'))
  try {
    const file = path.join(dir, 'my-key')
    fs.writeFileSync(file, 'disk-key-123456789012\n')
    const { auto, state } = makeAuto({ env: { MAGPIE_WEB_KEY_FILE: file }, readStoredKey: undefined })
    state.running.set(3434, 'disk-key-123456789012')
    const found = await auto.ensure(3430)
    assert.equal(found.port, 3434)
    assert.equal(found.key, 'disk-key-123456789012')
    assert.equal(state.spawned.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('launches its own Magpie Web on a free port when running instance key cannot be matched', async () => {
  const { auto, state } = makeAuto()
  state.storedKey = 'our-key-123456789012'
  state.running.set(3430, 'desktop-random-key-1234')

  const found = await auto.ensure(3430)
  assert.equal(found.port, 3431)
  assert.equal(found.key, 'our-key-123456789012')
  assert.equal(state.spawned.length, 1)
  assert.deepEqual(state.spawned[0].args, ['web', '--addr', '127.0.0.1:3431', '--no-open'])
  assert.equal(state.spawned[0].env.MAGPIE_WEB_KEY, 'our-key-123456789012')

  const again = await auto.ensure(3430)
  assert.equal(again.port, 3431)
  assert.equal(state.spawned.length, 1, 'cached instance is reused')
})

test('status reports available without launching when autoStart is enabled and binary exists', async () => {
  const { auto, state } = makeAuto()
  const status = await auto.status(3430, { force: true })
  assert.deepEqual(status, { available: true, port: 3430 })
  assert.equal(state.spawned.length, 0)
})

test('status reports unavailable when nothing is running and autoStart is off or binary missing', async () => {
  const noStart = makeAuto({ autoStart: false })
  assert.deepEqual(await noStart.auto.status(3430), { available: false, port: 3430 })

  const noBin = makeAuto()
  noBin.state.binary = null
  assert.deepEqual(await noBin.auto.status(3430), { available: false, port: 3430 })
})

test('concurrent ensure calls share a single launch', async () => {
  const { auto, state } = makeAuto()
  state.storedKey = 'shared-key-1234567890'
  const results = await Promise.all([auto.ensure(3430), auto.ensure(3430), auto.ensure(3430)])
  assert.equal(state.spawned.length, 1)
  for (const item of results) assert.equal(item.port, results[0].port)
})
