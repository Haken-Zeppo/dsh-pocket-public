import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  applyStagedSidecar,
  applyBsdiffPatch,
  checkSidecarUpdate,
  compareVersions,
  downloadSidecarArtifact,
  loadManifestCache,
  rememberManifest,
  selectSidecarArtifact,
  verifyManifestText,
} from './sidecar-update.js'

const manifestText = fs.readFileSync(
  new URL('../android/app/src/test/resources/update-manifest-v0.2.0.json', import.meta.url),
  'utf8',
)

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pocket-sidecar-update-'))
}

test('live manifest fixture passes Ed25519 verification', () => {
  const result = verifyManifestText(manifestText)
  assert.equal(result.ok, true)
  assert.equal(result.manifest.version, '0.2.0')

  const tampered = manifestText.replace('"version":"0.2.0"', '"version":"0.2.1"')
  assert.notEqual(tampered, manifestText)
  assert.equal(verifyManifestText(tampered).ok, false)
})

test('selects the sidecar artifact for the current platform and arch', () => {
  const manifest = verifyManifestText(manifestText).manifest
  const win = selectSidecarArtifact(manifest, { platform: 'win32', arch: 'x64' })
  assert.ok(win)
  assert.match(win.url, /dsh-pocket-sidecar-windows-x86_64\.exe$/)
  const linuxArm = selectSidecarArtifact(manifest, { platform: 'linux', arch: 'arm64' })
  assert.ok(linuxArm)
  assert.match(linuxArm.url, /dsh-pocket-sidecar-linux-aarch64$/)
})

test('compares semantic version segments numerically', () => {
  assert.equal(compareVersions('0.2.0', 'v0.2.0'), 0)
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1)
  assert.equal(compareVersions('0.2.0', '0.2.1'), -1)
})

test('manifest cache verifies on read and drops tampered entries', () => {
  const dir = tmpdir()
  const file = path.join(dir, 'cache.json')
  assert.equal(rememberManifest(file, manifestText, 1000), true)
  const loaded = loadManifestCache(file)
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].checkedAt, 1000)
  assert.equal(loaded[0].manifest.version, '0.2.0')

  fs.writeFileSync(file, JSON.stringify({
    schema: 1,
    entries: [{ checkedAt: 1, text: manifestText.replace('0.2.0', '0.2.1') }],
  }))
  assert.equal(loadManifestCache(file).length, 0)
})

test('check reuses cached manifest within sixty seconds', async () => {
  const file = path.join(tmpdir(), 'cache.json')
  rememberManifest(file, manifestText, 100_000)
  let fetches = 0
  const result = await checkSidecarUpdate({
    currentVersion: '0.1.0', platform: 'win32', arch: 'x64', cacheFile: file, nowMs: 159_999,
    fetchImpl: async () => { fetches += 1; throw new Error('should not fetch') },
  })
  assert.equal(result.status, 'available')
  assert.equal(result.fromCache, true)
  assert.equal(result.version, '0.2.0')
  assert.equal(fetches, 0)
})

test('check fetches after sixty seconds and refreshes the cache', async () => {
  const file = path.join(tmpdir(), 'cache.json')
  rememberManifest(file, manifestText, 100_000)
  let fetches = 0
  const result = await checkSidecarUpdate({
    currentVersion: '0.1.0', platform: 'win32', arch: 'x64', cacheFile: file, nowMs: 160_000,
    fetchImpl: async () => { fetches += 1; return new Response(manifestText, { status: 200 }) },
  })
  assert.equal(result.status, 'available')
  assert.equal(result.fromCache, false)
  assert.equal(fetches, 1)
  assert.equal(loadManifestCache(file)[0].checkedAt, 160_000)
})

test('network failure and invalid fresh manifest fall back to cached manifest', async () => {
  const file = path.join(tmpdir(), 'cache.json')
  rememberManifest(file, manifestText, 1000)

  const failed = await checkSidecarUpdate({
    currentVersion: '0.1.0', platform: 'win32', arch: 'x64', cacheFile: file, nowMs: 100_000,
    fetchImpl: async () => { throw new Error('offline') },
  })
  assert.equal(failed.status, 'available')
  assert.equal(failed.fromCache, true)

  const tampered = manifestText.replace('"version":"0.2.0"', '"version":"0.2.1"')
  const invalid = await checkSidecarUpdate({
    currentVersion: '0.1.0', platform: 'win32', arch: 'x64', cacheFile: file, nowMs: 100_000,
    fetchImpl: async () => new Response(tampered, { status: 200 }),
  })
  assert.equal(invalid.status, 'available')
  assert.equal(invalid.fromCache, true)
})

test('check without cache reports failure on network error', async () => {
  const result = await checkSidecarUpdate({
    currentVersion: '0.1.0', platform: 'win32', arch: 'x64',
    cacheFile: path.join(tmpdir(), 'cache.json'), nowMs: 100_000,
    fetchImpl: async () => { throw new Error('offline') },
  })
  assert.equal(result.status, 'failed')
})

test('downloads, verifies and swaps the sidecar binary', async () => {
  const dir = tmpdir()
  const target = path.join(dir, 'dsh-pocket-sidecar.exe')
  fs.writeFileSync(target, 'old-sidecar')
  const payload = Buffer.from('new-sidecar-binary')
  const artifact = {
    url: 'https://example.invalid/dsh-pocket-sidecar.exe',
    sha256: crypto.createHash('sha256').update(payload).digest('hex'),
    size: payload.length,
  }
  const download = await downloadSidecarArtifact({
    artifact,
    targetPath: target,
    fetchImpl: async () => new Response(payload, { status: 200 }),
  })
  assert.equal(download.ok, true)
  assert.equal(fs.readFileSync(download.stagedPath, 'utf8'), 'new-sidecar-binary')

  const applied = applyStagedSidecar(target, download.stagedPath)
  assert.equal(applied.ok, true)
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-sidecar-binary')
  assert.equal(fs.readFileSync(target + '.bak', 'utf8'), 'old-sidecar')

  const bad = await downloadSidecarArtifact({
    artifact: { ...artifact, sha256: '0'.repeat(64) },
    targetPath: target,
    fetchImpl: async () => new Response(payload, { status: 200 }),
  })
  assert.equal(bad.ok, false)
})

test('applies a bsdiff4 patch produced by make-deltas.py', () => {
  const patch = Buffer.from(
    'RFNIQkRJRjEMAAAAAAAAABwAAAAAAAAAFAUAAAAAAAB4nBNhZcAKAAJrABp4nGNgAIH/P4UZsINRmVGZUZlRmZEkAwAD5mYneJwDAAAAAAE=',
    'base64',
  )
  const old = Buffer.from('hello old sidecar payload-'.repeat(50))
  const output = applyBsdiffPatch(old, patch)
  assert.equal(output.toString(), 'hello new sidecar payload-'.repeat(50))
})
