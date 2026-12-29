import assert from 'node:assert/strict'
import test from 'node:test'
import { createPocketPushClient } from './pocket-push.js'

const ALERT = {
  type: 'notify-alert',
  v: 1,
  id: 'evt_push_1',
  category: 'completion',
  severity: 'normal',
  sessionId: 'session_push',
  titleKey: 'session.completed',
  args: {},
  ttlMs: 60000,
  dedupeKey: 'completion:session_push:1',
}

function fakeFetch(handler) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return handler(url, init)
  }
  return { calls, fetchImpl }
}

function collectingLogger() {
  const warnings = []
  return { warnings, logger: { warn: (...args) => warnings.push(args) } }
}

test('missing push gateway config is a no-op and does not call fetch', async () => {
  const { calls, fetchImpl } = fakeFetch(() => ({ ok: true, status: 200 }))
  for (const config of [
    undefined,
    {},
    { gatewayUrl: '', gatewayToken: 'token', endpointId: 'endpoint' },
    { gatewayUrl: 'https://gateway.example', gatewayToken: '', endpointId: 'endpoint' },
    { gatewayUrl: 'https://gateway.example', gatewayToken: 'token', endpointId: '' },
  ]) {
    const client = createPocketPushClient({ getConfig: () => config, fetchImpl })
    assert.equal(await client.send(ALERT), false)
  }
  assert.equal(calls.length, 0)
})

test('successful send posts one gateway event with endpoint token and envelope body', async () => {
  const { calls, fetchImpl } = fakeFetch(() => ({ ok: true, status: 200 }))
  const client = createPocketPushClient({
    getConfig: () => ({ gatewayUrl: 'https://gateway.example/', gatewayToken: 'gateway-token-test', endpointId: 'endpoint-1' }),
    fetchImpl,
  })
  assert.equal(await client.send(ALERT), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://gateway.example/api/v1/push/event')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    endpoint_id: 'endpoint-1',
    gateway_token: 'gateway-token-test',
    event: ALERT,
  })
})

test('push gateway failures and timeouts only warn and never throw', async () => {
  const { logger, warnings } = collectingLogger()
  const throwing = createPocketPushClient({
    getConfig: () => ({ gatewayUrl: 'https://gateway.example', gatewayToken: 't', endpointId: 'e' }),
    fetchImpl: async () => { throw new Error('network down') },
    logger,
  })
  assert.equal(await throwing.send(ALERT), false)
  assert.ok(warnings.length >= 1)

  const rejecting = createPocketPushClient({
    getConfig: () => ({ gatewayUrl: 'https://gateway.example', gatewayToken: 't', endpointId: 'e' }),
    fetchImpl: async () => ({ ok: false, status: 503 }),
    logger,
  })
  assert.equal(await rejecting.send(ALERT), false)
  assert.ok(warnings.length >= 2)

  const hanging = createPocketPushClient({
    getConfig: () => ({ gatewayUrl: 'https://gateway.example', gatewayToken: 't', endpointId: 'e' }),
    fetchImpl: () => new Promise(() => {}),
    logger,
    timeoutMs: 20,
  })
  assert.equal(await hanging.send(ALERT), false)
  assert.ok(warnings.length >= 3)

  const badConfig = createPocketPushClient({
    getConfig: () => { throw new Error('config unavailable') },
    fetchImpl: async () => ({ ok: true, status: 200 }),
    logger,
  })
  assert.equal(await badConfig.send(ALERT), false)
  assert.ok(warnings.length >= 4)
})

test('notify-live and notify-cancel are never sent to the push gateway', async () => {
  const { calls, fetchImpl } = fakeFetch(() => ({ ok: true, status: 200 }))
  const client = createPocketPushClient({
    getConfig: () => ({ gatewayUrl: 'https://gateway.example', gatewayToken: 't', endpointId: 'e' }),
    fetchImpl,
  })
  assert.equal(await client.send({ type: 'notify-live', v: 1, liveId: 'live_session_s' }), false)
  assert.equal(await client.send({ type: 'notify-cancel', v: 1, liveId: 'live_session_s', reason: 'idle' }), false)
  assert.equal(await client.send({ type: 'other' }), false)
  assert.equal(calls.length, 0)
  assert.equal(await client.send(ALERT), true)
  assert.equal(calls.length, 1)
})

test('getConfig is read on every send so dynamic gateway settings apply immediately', async () => {
  let config = { gatewayUrl: 'https://one.example', gatewayToken: 't1', endpointId: 'e1' }
  const { calls, fetchImpl } = fakeFetch(() => ({ ok: true, status: 200 }))
  const client = createPocketPushClient({ getConfig: () => config, fetchImpl })
  await client.send(ALERT)
  config = { gatewayUrl: 'https://two.example', gatewayToken: 't2', endpointId: 'e2' }
  await client.send(ALERT)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://one.example/api/v1/push/event')
  assert.equal(calls[1].url, 'https://two.example/api/v1/push/event')
  assert.equal(JSON.parse(calls[1].init.body).endpoint_id, 'e2')
})
