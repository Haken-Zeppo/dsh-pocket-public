import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

export const DEFAULT_MANIFEST_URL = 'https://admin.hakeno.xyz/api/v1/manifest.json?channel=stable'
export const MANIFEST_PUBLIC_KEY_HEX = '6effe8b8ab68f8e057fd92ab05cbb0d678fb0dcd5f6c810ad21c49f2c58d3654'
export const CHECK_INTERVAL_MS = 60_000
const REQUEST_TIMEOUT_MS = 4_000

const SIGNING_DOMAIN = 'dsh-pocket-manifest-v1\n'
const SIGNATURE_PREFIX = 'ed25519:'
const SUPPORTED_SCHEMA_VERSION = 1

function canonicalJson(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
  }
  return 'null'
}

function projectArtifact(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out = {
    id: value.id,
    platform: value.platform,
    arch: value.arch,
    kind: value.kind,
    size: value.size,
    url: value.url,
    sha256: value.sha256,
  }
  if (typeof value.fallbackUrl === 'string') out.fallbackUrl = value.fallbackUrl
  if (typeof value.version === 'string') out.version = value.version
  if (value.delta && typeof value.delta === 'object' && !Array.isArray(value.delta)) {
    const d = value.delta
    out.delta = { baseVersion: d.baseVersion, size: d.size, url: d.url, sha256: d.sha256 }
  }
  return out
}

/** 投影出与 Rust Manifest 结构相同的字段集合，供规范化 JSON 使用。 */
export function projectManifest(root) {
  if (!root || typeof root !== 'object' || Array.isArray(root)) return null
  if (typeof root.schemaVersion !== 'number' || typeof root.version !== 'string' || typeof root.channel !== 'string') return null
  if (typeof root.publishedAt !== 'string' || typeof root.mandatory !== 'boolean' || typeof root.rolloutPercent !== 'number') return null
  if (typeof root.releaseNotes !== 'string' || !Array.isArray(root.artifacts)) return null
  const out = {
    schemaVersion: root.schemaVersion,
    version: root.version,
    channel: root.channel,
    publishedAt: root.publishedAt,
    mandatory: root.mandatory,
    rolloutPercent: root.rolloutPercent,
    releaseNotes: root.releaseNotes,
    artifacts: [],
  }
  if (typeof root.minSupportedVersion === 'string') out.minSupportedVersion = root.minSupportedVersion
  if (typeof root.minSupportedRelayVersion === 'string') out.minSupportedRelayVersion = root.minSupportedRelayVersion
  for (const item of root.artifacts) {
    const projected = projectArtifact(item)
    if (!projected) return null
    out.artifacts.push(projected)
  }
  return out
}

/** 校验 `ed25519:<base64>` 签名；签名输入是域前缀 + 规范化 JSON。 */
export function verifyManifestText(text, publicKeyHex = MANIFEST_PUBLIC_KEY_HEX) {
  let root
  try {
    root = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'manifest 不是 JSON' }
  }
  if (!root || typeof root.signature !== 'string' || !root.signature.startsWith(SIGNATURE_PREFIX)) {
    return { ok: false, reason: 'manifest 缺少 ed25519 签名' }
  }
  const projected = projectManifest(root)
  if (!projected) return { ok: false, reason: 'manifest 字段缺失或类型错误' }
  if (projected.schemaVersion !== SUPPORTED_SCHEMA_VERSION) return { ok: false, reason: '不支持的 manifest schemaVersion' }
  let signature
  try {
    signature = Buffer.from(root.signature.slice(SIGNATURE_PREFIX.length), 'base64')
  } catch {
    return { ok: false, reason: '签名不是合法 base64' }
  }
  if (signature.length !== 64) return { ok: false, reason: '签名长度不是 64 字节' }
  try {
    const rawKey = Buffer.from(publicKeyHex, 'hex')
    if (rawKey.length !== 32) return { ok: false, reason: '内置公钥格式错误' }
    const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawKey])
    const key = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' })
    const input = Buffer.from(SIGNING_DOMAIN + canonicalJson(projected), 'utf8')
    if (!crypto.verify(null, input, key, signature)) return { ok: false, reason: '签名校验失败' }
  } catch (error) {
    return { ok: false, reason: '签名校验异常：' + (error?.message || String(error)) }
  }
  return { ok: true, manifest: root }
}

/** semver 数字段比较：0.10.0 > 0.9.9，缺省段视为 0。 */
export function compareVersions(left, right) {
  const segments = value => String(value).trim().replace(/^v/i, '').split('-')[0].split('+')[0]
    .split('.').map(part => Number.parseInt(part, 10) || 0)
  const a = segments(left)
  const b = segments(right)
  for (let i = 0; i < Math.max(a.length, b.length, 3); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

const PLATFORM_NAMES = { win32: 'windows', linux: 'linux', darwin: 'macos' }
const ARCH_NAMES = { x64: 'x86_64', arm64: 'aarch64' }

/** 从 manifest 里挑当前平台、架构的 sidecar 资产（按 URL 文件名里的 sidecar 区分 relay 二进）。 */
export function selectSidecarArtifact(manifest, { platform = process.platform, arch = process.arch } = {}) {
  const targetPlatform = PLATFORM_NAMES[platform] || platform
  const targetArch = ARCH_NAMES[arch] || arch
  const candidates = Array.isArray(manifest?.artifacts) ? manifest.artifacts : []
  const match = candidates.find(a => {
    if (a.kind !== 'binary' || a.platform !== targetPlatform || a.arch !== targetArch) return false
    let name = ''
    try { name = path.posix.basename(new URL(a.url).pathname) } catch { name = String(a.url || '') }
    return name.includes('sidecar')
  })
  return match || null
}

/** 读取缓存；每条缓存都重新验签，坏条目直接丢弃。最多两份，最新的在前。 */
export function loadManifestCache(cacheFile, publicKeyHex = MANIFEST_PUBLIC_KEY_HEX) {
  let root
  try { root = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) } catch { return [] }
  const entries = Array.isArray(root?.entries) ? root.entries : []
  const result = []
  const seen = new Set()
  for (const item of entries) {
    if (!item || typeof item.text !== 'string' || typeof item.checkedAt !== 'number' || seen.has(item.text)) continue
    const verified = verifyManifestText(item.text, publicKeyHex)
    if (!verified.ok) continue
    seen.add(item.text)
    result.push({ text: item.text, checkedAt: item.checkedAt, manifest: verified.manifest })
    if (result.length === 2) break
  }
  return result
}

/** 把刚验签通过的 manifest 记为最新一份，旧的最多再留一份。 */
export function rememberManifest(cacheFile, text, nowMs, publicKeyHex = MANIFEST_PUBLIC_KEY_HEX) {
  const verified = verifyManifestText(text, publicKeyHex)
  if (!verified.ok) return false
  const kept = loadManifestCache(cacheFile, publicKeyHex).filter(entry => entry.text !== text).slice(0, 1)
  const entries = [{ text, checkedAt: nowMs }, ...kept.map(entry => ({ text: entry.text, checkedAt: entry.checkedAt }))]
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
    fs.writeFileSync(cacheFile, JSON.stringify({ schema: 1, entries }), 'utf8')
    return true
  } catch {
    return false
  }
}

function describeUpdate(manifest, currentVersion, fromCache, selector) {
  const artifact = selectSidecarArtifact(manifest, selector)
  if (!artifact) return { status: 'failed', reason: '该版本没有适配当前设备的 sidecar 安装包', fromCache }
  // 产物自带版本优先；没有时回退到 manifest 顶层 version（旧 manifest）。
  const targetVersion = artifact.version || manifest.version
  if (compareVersions(targetVersion, currentVersion) <= 0) {
    return { status: 'upToDate', version: currentVersion, fromCache }
  }
  return { status: 'available', version: targetVersion, manifest, artifact, fromCache }
}

/**
 * 检查 sidecar 更新：60 秒内复用上次成功结果；拉回来的 manifest 验签失败或网络错误时
 * 用本地缓存兜底（fromCache 标记来源）。
 */
export async function checkSidecarUpdate({
  currentVersion,
  platform = process.platform,
  arch = process.arch,
  cacheFile,
  nowMs = Date.now(),
  manifestUrl = DEFAULT_MANIFEST_URL,
  publicKeyHex = MANIFEST_PUBLIC_KEY_HEX,
  fetchImpl = fetch,
}) {
  const cached = loadManifestCache(cacheFile, publicKeyHex)
  const newest = cached[0]
  if (newest && nowMs >= newest.checkedAt && nowMs - newest.checkedAt < CHECK_INTERVAL_MS) {
    return describeUpdate(newest.manifest, currentVersion, true, { platform, arch })
  }
  try {
    const response = await fetchImpl(manifestUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`服务器返回 HTTP ${response.status}`)
    const text = await response.text()
    const verified = verifyManifestText(text, publicKeyHex)
    if (verified.ok) {
      rememberManifest(cacheFile, text, nowMs, publicKeyHex)
      return describeUpdate(verified.manifest, currentVersion, false, { platform, arch })
    }
    if (newest) return describeUpdate(newest.manifest, currentVersion, true, { platform, arch })
    return { status: 'failed', reason: verified.reason, fromCache: false }
  } catch (error) {
    if (newest) return describeUpdate(newest.manifest, currentVersion, true, { platform, arch })
    return { status: 'failed', reason: error?.message || String(error), fromCache: false }
  }
}

/** 下载 sidecar 资产到目标旁边，验长度与 SHA-256；不通过时试 fallbackUrl。 */
export async function downloadSidecarArtifact({
  artifact,
  targetPath,
  fetchImpl = fetch,
}) {
  const staged = targetPath + '.update'
  const urls = [artifact.url, artifact.fallbackUrl].filter(Boolean)
  for (const url of urls) {
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/octet-stream' },
        signal: AbortSignal.timeout(120_000),
      })
      if (!response.ok) continue
      const buffer = Buffer.from(await response.arrayBuffer())
      if (Number.isFinite(artifact.size) && artifact.size > 0 && buffer.length !== artifact.size) continue
      const digest = crypto.createHash('sha256').update(buffer).digest('hex')
      if (digest !== String(artifact.sha256).toLowerCase()) continue
      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
      fs.writeFileSync(staged, buffer)
      return { ok: true, stagedPath: staged }
    } catch {
      // 换下一个下载地址
    }
  }
  try { fs.rmSync(staged, { force: true }) } catch { /* 忽略 */ }
  return { ok: false, reason: 'sidecar 下载失败或校验不通过' }
}

/** 用已校验的 staged 文件替换目标；失败时恢复旧的备份。 */
export function applyStagedSidecar(targetPath, stagedPath) {
  const backup = targetPath + '.bak'
  let movedOld = false
  try {
    if (fs.existsSync(targetPath)) {
      try { fs.rmSync(backup, { force: true }) } catch { /* 忽略 */ }
      fs.renameSync(targetPath, backup)
      movedOld = true
    }
    fs.renameSync(stagedPath, targetPath)
    return { ok: true }
  } catch (error) {
    if (movedOld) {
      try { fs.renameSync(backup, targetPath) } catch { /* 尽力恢复 */ }
    }
    return { ok: false, reason: error?.message || String(error) }
  }
}

function readBsdiffInt(buffer, offset) {
  let value = buffer[offset + 7] & 0x7f
  for (let i = 6; i >= 0; i--) value = value * 256 + buffer[offset + i]
  return buffer[offset + 7] & 0x80 ? -value : value
}

/** 应用 DSHBDIF1 补丁（zlib 压缩的 bsdiff4 三块）；也接受未压缩的 BSDIFF40。 */
export function applyBsdiffPatch(oldBuffer, patchBuffer) {
  const magic = patchBuffer.length >= 32 ? patchBuffer.toString('ascii', 0, 8) : ''
  if (magic !== 'DSHBDIF1' && magic !== 'BSDIFF40') throw new Error('不是 DSHBDIF1 补丁')
  const ctrlLength = readBsdiffInt(patchBuffer, 8)
  const diffLength = readBsdiffInt(patchBuffer, 16)
  const newSize = readBsdiffInt(patchBuffer, 24)
  if (ctrlLength < 0 || diffLength < 0 || newSize < 0) throw new Error('bsdiff 头部不合法')
  let control = patchBuffer.subarray(32, 32 + ctrlLength)
  let diffBlock = patchBuffer.subarray(32 + ctrlLength, 32 + ctrlLength + diffLength)
  let extraBlock = patchBuffer.subarray(32 + ctrlLength + diffLength)
  if (magic === 'DSHBDIF1') {
    control = zlib.inflateSync(control)
    diffBlock = zlib.inflateSync(diffBlock)
    extraBlock = zlib.inflateSync(extraBlock)
  }
  let ctrlPos = 0
  let diffPos = 0
  let extraPos = 0
  let oldPos = 0
  let newPos = 0
  const output = Buffer.alloc(newSize)
  while (newPos < newSize) {
    if (ctrlPos + 24 > control.length) throw new Error('bsdiff 控制块截断')
    const addLength = readBsdiffInt(control, ctrlPos)
    const copyLength = readBsdiffInt(control, ctrlPos + 8)
    const seek = readBsdiffInt(control, ctrlPos + 16)
    ctrlPos += 24
    for (let i = 0; i < addLength; i++) {
      const oldByte = oldPos + i >= 0 && oldPos + i < oldBuffer.length ? oldBuffer[oldPos + i] : 0
      output[newPos + i] = (oldByte + diffBlock[diffPos + i]) & 0xff
    }
    newPos += addLength
    oldPos += addLength
    diffPos += addLength
    for (let i = 0; i < copyLength; i++) output[newPos + i] = extraBlock[extraPos + i]
    newPos += copyLength
    extraPos += copyLength
    oldPos += seek
  }
  return output
}

async function fetchAndVerify(url, expectedSize, expectedSha256, fetchImpl) {
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/octet-stream' },
      signal: AbortSignal.timeout(120_000),
    })
    if (!response.ok) return null
    const buffer = Buffer.from(await response.arrayBuffer())
    if (Number.isFinite(expectedSize) && expectedSize > 0 && buffer.length !== expectedSize) return null
    const digest = crypto.createHash('sha256').update(buffer).digest('hex')
    if (digest !== String(expectedSha256).toLowerCase()) return null
    return buffer
  } catch {
    return null
  }
}

/** 一步到位：检查 → 下载校验 → 替换。只会在有可用新版本且全部校验通过时动目标文件。 */
export async function updateSidecarIfAvailable(options) {
  const result = await checkSidecarUpdate(options)
  if (result.status !== 'available') return { ...result, updated: false }
  const stagedPath = options.targetPath + '.update'
  const delta = result.artifact.delta
  if (delta && delta.baseVersion === options.currentVersion) {
    const patchBuffer = await fetchAndVerify(delta.url, delta.size, delta.sha256, options.fetchImpl || fetch)
    if (patchBuffer) {
      try {
        const oldBuffer = fs.readFileSync(options.targetPath)
        const patched = applyBsdiffPatch(oldBuffer, patchBuffer)
        const digest = crypto.createHash('sha256').update(patched).digest('hex')
        if (patched.length === result.artifact.size && digest === String(result.artifact.sha256).toLowerCase()) {
          fs.writeFileSync(stagedPath, patched)
          const applied = applyStagedSidecar(options.targetPath, stagedPath)
          if (applied.ok) return { ...result, updated: true, usedDelta: true }
        }
      } catch {
        // 差分失败回退全量下载
      }
    }
  }
  const download = await downloadSidecarArtifact({
    artifact: result.artifact,
    targetPath: options.targetPath,
    fetchImpl: options.fetchImpl || fetch,
  })
  if (!download.ok) return { ...result, updated: false, reason: download.reason }
  const applied = applyStagedSidecar(options.targetPath, download.stagedPath)
  if (!applied.ok) return { ...result, updated: false, reason: applied.reason }
  return { ...result, updated: true }
}
