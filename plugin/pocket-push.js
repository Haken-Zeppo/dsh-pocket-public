const PUSH_EVENT_PATH = '/api/v1/push/event'
const DEFAULT_PUSH_TIMEOUT_MS = 5_000

/**
 * 通过 Push Gateway 上报 opaque 通知 envelope 的客户端。
 *
 * 配置不完整或 envelope 不是 notify-alert 时不发送；网络异常、非 2xx 响应和超时
 * 只写 warn 日志，不抛错，调用方的本地隧道分发不受影响。
 */
export function createPocketPushClient(options = {}) {
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => null
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch
  const logger = options.logger
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_PUSH_TIMEOUT_MS

  function readConfig() {
    let config
    try {
      config = getConfig()
    } catch (error) {
      logger?.warn?.('DSH Pocket push gateway config unavailable: %s', error?.message || String(error))
      return null
    }
    if (!config || typeof config !== 'object') return null
    const gatewayUrl = typeof config.gatewayUrl === 'string' ? config.gatewayUrl.trim() : ''
    const gatewayToken = typeof config.gatewayToken === 'string' ? config.gatewayToken.trim() : ''
    const endpointId = typeof config.endpointId === 'string' ? config.endpointId.trim() : ''
    if (!gatewayUrl || !gatewayToken || !endpointId) return null
    return { gatewayUrl, gatewayToken, endpointId }
  }

  async function send(envelope) {
    if (!envelope || typeof envelope !== 'object' || envelope.type !== 'notify-alert') return false
    const config = readConfig()
    if (!config) return false
    if (typeof fetchImpl !== 'function') {
      logger?.warn?.('DSH Pocket push gateway is unavailable: fetch is not supported')
      return false
    }

    const url = `${config.gatewayUrl.replace(/\/+$/, '')}${PUSH_EVENT_PATH}`
    const body = JSON.stringify({
      endpoint_id: config.endpointId,
      gateway_token: config.gatewayToken,
      event: envelope,
    })
    let timer
    try {
      const controller = new AbortController()
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error('push gateway request timed out'))
        }, timeoutMs)
      })
      const response = await Promise.race([
        fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: controller.signal,
        }),
        timeout,
      ])
      if (response && response.ok === false) {
        logger?.warn?.('DSH Pocket push gateway rejected event: %s', response.status ?? 'unknown')
        return false
      }
      return true
    } catch (error) {
      logger?.warn?.('DSH Pocket push gateway send failed: %s', error?.message || String(error))
      return false
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  return { send }
}
