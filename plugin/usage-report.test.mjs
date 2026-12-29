import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { deviceHashFor, recordPluginLaunch, USAGE_ENDPOINT } from './usage-report.js'

test('device hash is a stable sha256 of the install id', () => {
  assert.equal(deviceHashFor('abc').length, 64)
  assert.equal(deviceHashFor('abc'), deviceHashFor('abc'))
  assert.notEqual(deviceHashFor('abc'), deviceHashFor('abd'))
})

test('records app_launch through the ingest endpoint and persists install id', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-usage-'))
  const statePath = path.join(dir, 'endpoint.secret')
  let seen = null
  const fetchImpl = async (url, options) => {
    seen = { url, options }
    return new Response('{"accepted":1}', { status: 200 })
  }
  const ok = await recordPluginLaunch({ statePath, version: '0.2.0', platform: 'win32', nowMs: 1_700_000_000_000, fetchImpl })
  assert.equal(ok, true)
  assert.equal(seen.url, USAGE_ENDPOINT)
  const body = JSON.parse(seen.options.body)
  assert.equal(body.app.version, '0.2.0')
  assert.equal(body.app.platform, 'win32')
  assert.deepEqual(body.events, [{ type: 'app_launch', ts: 1_700_000_000 }])
  assert.equal(body.device.length, 64)
  assert.equal(fs.readFileSync(statePath + '.install-id', 'utf8').length > 0, true)

  const second = await recordPluginLaunch({ statePath, version: '0.2.0', fetchImpl })
  assert.equal(second, true)
})
