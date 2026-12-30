import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  PLUGIN_UPDATE_INTERVAL_MS,
  pickPluginUpdate,
  shouldCheckPluginUpdate,
  updatePluginIfAvailable,
} from './plugin-update.js'

async function tempStateFile(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-pocket-plugin-update-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return path.join(dir, 'plugin-update-state.json')
}

test('pickPluginUpdate returns the newest compatible release', () => {
  const versions = [
    { version: '0.2.6', prerelease: true },
    { version: '0.2.5', incompatible: { name: 'x', version: '1', runtimeVersion: '1', requirements: {} } },
    { version: '0.2.4' },
    { version: '0.3.0' },
  ]
  assert.equal(pickPluginUpdate(versions, '0.2.4').version, '0.3.0')
  assert.equal(pickPluginUpdate([{ version: '0.2.4' }], '0.2.4'), null)
  assert.equal(pickPluginUpdate(null, '0.2.4'), null)
})

test('shouldCheckPluginUpdate honors the cooldown', () => {
  const now = 1_000_000_000
  assert.equal(shouldCheckPluginUpdate({}, now), true)
  assert.equal(shouldCheckPluginUpdate({ lastCheckedAt: now - 1000 }, now), false)
  assert.equal(shouldCheckPluginUpdate({ lastCheckedAt: now - PLUGIN_UPDATE_INTERVAL_MS }, now), true)
})

test('updatePluginIfAvailable installs the newest registry version', async t => {
  const stateFile = await tempStateFile(t)
  const calls = []
  const pluginManager = {
    async listBundles() { return [{ name: '@haken0302/dsh-pocket-bridge', installed: true, official: false, source: '@haken0302/dsh-pocket-bridge@0.2.4' }] },
    async listVersions() {
      return { status: 'listed', installed: '0.2.4', versions: [{ version: '0.2.5' }, { version: '0.2.4' }] }
    },
    async updateBundle(name, version) {
      calls.push({ name, version })
      return { from: '0.2.4', to: version, step: 'install', result: { application: 'applied' } }
    },
  }
  const result = await updatePluginIfAvailable({
    pluginManager,
    name: '@haken0302/dsh-pocket-bridge',
    currentVersion: '0.2.4',
    stateFile,
  })
  assert.equal(result.status, 'updated')
  assert.equal(result.version, '0.2.5')
  assert.deepEqual(calls, [{ name: '@haken0302/dsh-pocket-bridge', version: '0.2.5' }])

  const throttled = await updatePluginIfAvailable({
    pluginManager,
    name: '@haken0302/dsh-pocket-bridge',
    currentVersion: '0.2.4',
    stateFile,
    nowMs: Date.now() + 1000,
  })
  assert.equal(throttled.status, 'throttled')
  assert.equal(calls.length, 1)
})

test('updatePluginIfAvailable skips local and git bundles', async t => {
  const stateFile = await tempStateFile(t)
  const pluginManager = {
    async listBundles() { return [{ name: 'p', installed: true, official: false, source: 'git+https://example.com/p.git#0123456789abcdef0123456789abcdef01234567' }] },
    async listVersions() { return { status: 'refused', problem: 'not-updatable', reason: 'git' } },
    async updateBundle() { throw new Error('should not be called') },
  }
  const result = await updatePluginIfAvailable({
    pluginManager,
    name: 'p',
    currentVersion: '0.2.4',
    stateFile,
  })
  assert.equal(result.status, 'not-updatable')
})

test('updatePluginIfAvailable treats a failed application as failure', async t => {
  const stateFile = await tempStateFile(t)
  const pluginManager = {
    async listBundles() { return [{ name: 'p', installed: true, official: false, source: 'p@0.2.4' }] },
    async listVersions() { return { status: 'listed', installed: '0.2.4', versions: [{ version: '0.2.5' }] } },
    async updateBundle() {
      return {
        from: '0.2.4',
        to: '0.2.5',
        step: 'install',
        result: { application: 'failed', error: { code: 'operation-error', diagnostic: 'load failed' } },
      }
    },
  }
  const result = await updatePluginIfAvailable({
    pluginManager,
    name: 'p',
    currentVersion: '0.2.4',
    stateFile,
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.version, '0.2.5')
  assert.equal(result.reason, 'load failed')
})

test('updatePluginIfAvailable reports unavailable without a manager', async t => {
  const stateFile = await tempStateFile(t)
  const result = await updatePluginIfAvailable({
    pluginManager: null,
    name: 'p',
    currentVersion: '0.2.4',
    stateFile,
  })
  assert.equal(result.status, 'unavailable')
})
