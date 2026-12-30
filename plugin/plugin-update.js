import fs from 'node:fs'
import path from 'node:path'
import { compareVersions } from './sidecar-update.js'

/** 两次插件本体检查之间的最小间隔，避免反复安装同一个失败版本。 */
export const PLUGIN_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000

/** 从版本列表里挑第一个可用的正式版更新；列表按新到旧返回。 */
export function pickPluginUpdate(versions, currentVersion) {
  const candidates = (Array.isArray(versions) ? versions : [])
    .filter(item => item && typeof item.version === 'string' && !item.prerelease && !item.incompatible)
    .sort((left, right) => compareVersions(right.version, left.version))
  return candidates.find(item => compareVersions(item.version, currentVersion) > 0) || null
}

export function readPluginUpdateState(stateFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function writePluginUpdateState(stateFile, state) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8')
}

export function shouldCheckPluginUpdate(state, nowMs, intervalMs = PLUGIN_UPDATE_INTERVAL_MS) {
  const last = Number(state?.lastCheckedAt)
  return !Number.isFinite(last) || last <= 0 || nowMs - last >= intervalMs
}

/**
 * 检查并更新插件本体。只处理通过 registry 安装的 bundle；本地路径或 Git 安装不自动替换。
 * 调用方负责处理返回状态，本函数不抛异常。
 */
export async function updatePluginIfAvailable({
  pluginManager,
  name,
  currentVersion,
  stateFile,
  nowMs = Date.now(),
  intervalMs = PLUGIN_UPDATE_INTERVAL_MS,
}) {
  if (!pluginManager
    || typeof pluginManager.listBundles !== 'function'
    || typeof pluginManager.listVersions !== 'function'
    || typeof pluginManager.updateBundle !== 'function') {
    return { status: 'unavailable' }
  }
  const state = readPluginUpdateState(stateFile)
  if (!shouldCheckPluginUpdate(state, nowMs, intervalMs)) {
    return { status: 'throttled', lastCheckedAt: state.lastCheckedAt }
  }
  try {
    writePluginUpdateState(stateFile, { ...state, lastCheckedAt: nowMs })
  } catch {
    // 状态文件写不进去不阻止本次检查
  }
  let bundles
  try {
    bundles = await pluginManager.listBundles({ names: [name] })
  } catch (error) {
    return { status: 'failed', reason: error?.message || String(error) }
  }
  const bundle = Array.isArray(bundles) ? bundles.find(item => item && item.name === name) : undefined
  if (!bundle || bundle.installed !== true || bundle.official === true || typeof bundle.source !== 'string' || bundle.readOnlyReason) {
    return { status: 'not-updatable', source: bundle?.source }
  }
  let list
  try {
    list = await pluginManager.listVersions(name)
  } catch (error) {
    return { status: 'failed', reason: error?.message || String(error) }
  }
  if (!list || list.status !== 'listed') {
    return {
      status: list?.problem === 'not-updatable' ? 'not-updatable' : 'check-failed',
      reason: list?.reason || '版本列表不可用',
    }
  }
  const target = pickPluginUpdate(list.versions, currentVersion)
  if (!target) return { status: 'up-to-date', installed: currentVersion }
  try {
    const result = await pluginManager.updateBundle(name, target.version)
    const application = result?.result?.application
    if (application !== 'applied' && application !== 'restart-required') {
      return {
        status: 'failed',
        version: target.version,
        reason: result?.result?.error?.diagnostic || application || '安装未生效',
        result,
      }
    }
    return { status: 'updated', from: currentVersion, version: target.version, restartRequired: application === 'restart-required', result }
  } catch (error) {
    return { status: 'failed', version: target.version, reason: error?.message || String(error) }
  }
}
