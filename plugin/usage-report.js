import crypto from 'node:crypto'
import fs from 'node:fs'

export const USAGE_ENDPOINT = 'https://admin.hakeno.xyz/api/v1/ingest/events'
const INGEST_TOKEN = 'ffe2fa985440f00f98011288cdf38be477d101508e146662e428a9c3b59b597f'

export function deviceHashFor(installId) {
  return crypto.createHash('sha256').update('dsh-pocket-device:' + installId).digest('hex')
}

/** 首次调用时生成并持久化随机 install_id；之后沿用同一标识。 */
function installIdAt(statePath) {
  const file = statePath + '.install-id'
  try {
    const existing = fs.readFileSync(file, 'utf8').trim()
    if (existing) return existing
  } catch {
    // 还没有 install-id，下面生成
  }
  const id = crypto.randomUUID()
  try {
    fs.mkdirSync(requireDir(statePath), { recursive: true })
    fs.writeFileSync(file, id, { mode: 0o600 })
  } catch {
    // 写失败也不影响内存中的本次上报
  }
  return id
}

function requireDir(filePath) {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return index >= 0 ? filePath.slice(0, index) : '.'
}

/** 插件启动时上报 app_launch；fire-and-forget，网络失败不影响插件。 */
export async function recordPluginLaunch({
  statePath,
  version,
  platform = process.platform,
  nowMs = Date.now(),
  fetchImpl = fetch,
}) {
  try {
    const installId = installIdAt(statePath)
    const payload = {
      device: deviceHashFor(installId),
      app: { platform, version, channel: 'stable' },
      events: [{ type: 'app_launch', ts: Math.floor(nowMs / 1000) }],
    }
    const response = await fetchImpl(USAGE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + INGEST_TOKEN },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    })
    if (typeof response?.body?.cancel === 'function') await response.body.cancel().catch(() => {})
    return response?.ok === true
  } catch {
    return false
  }
}
