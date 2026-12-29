import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CANCEL_TYPE,
  createPocketNotifier,
  DEFAULT_LIVE_TTL_MS,
  DEFAULT_TTL_MS,
  DISMISS_TYPE,
  LIVE_TYPE,
  TITLE_KEYS,
} from './pocket-notifier.js'

const EXPECTED_KEYS = [
  'type',
  'v',
  'id',
  'category',
  'severity',
  'sessionId',
  'titleKey',
  'args',
  'ttlMs',
  'dedupeKey',
].sort()

const EXPECTED_KEYS_WITH_ACTIONS = [...EXPECTED_KEYS, 'actions'].sort()
const ALLOWED_ENVELOPE_KEYS = new Set([
  ...EXPECTED_KEYS,
  'actions',
  'sessionTitle',
  'question',
  'detail',
  'questionId',
  'options',
])

const EXPECTED_LIVE_KEYS = [
  'type',
  'v',
  'liveId',
  'category',
  'sessionId',
  'titleKey',
  'state',
  'progress',
  'args',
  'ttlMs',
  'dedupeKey',
].sort()

const EXPECTED_CANCEL_KEYS = ['type', 'v', 'liveId', 'reason'].sort()

function fakeContext() {
  const handlers = new Map()
  return {
    handlers,
    get() { return undefined },
    on(name, handler) {
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
      return () => {
        const index = list.indexOf(handler)
        if (index >= 0) list.splice(index, 1)
      }
    },
  }
}

function emit(ctx, name, ...args) {
  const list = ctx.handlers.get(name) ?? []
  return list.map(handler => handler(...args))
}

async function emitOne(ctx, name, ...args) {
  const list = ctx.handlers.get(name) ?? []
  assert.equal(list.length, 1, `${name} must have exactly one listener`)
  return await list[0](...args)
}

async function emitAll(ctx, name, ...args) {
  await Promise.all(emit(ctx, name, ...args))
}

function tick() {
  return new Promise(resolve => setImmediate(resolve))
}

function sequenceIds(prefix = 'evt') {
  let sequence = 0
  return () => `${prefix}_${++sequence}`
}

function alertsOf(sent, category) {
  return sent.filter(envelope => envelope.type === 'notify-alert' && (!category || envelope.category === category))
}

function livesOf(sent) {
  return sent.filter(envelope => envelope.type === LIVE_TYPE)
}

function cancelsOf(sent) {
  return sent.filter(envelope => envelope.type === CANCEL_TYPE)
}

function attachSessionState(ctx, read) {
  const calls = []
  ctx.get = name => {
    if (name !== 'sessionController') return undefined
    return {
      state: async (request, signal) => {
        calls.push({ request, signal })
        return read(request, signal)
      },
    }
  }
  return calls
}

function assertEnvelope(envelope, withActions = false) {
  for (const key of EXPECTED_KEYS) assert.ok(key in envelope, `missing key ${key}`)
  for (const key of Object.keys(envelope)) assert.ok(ALLOWED_ENVELOPE_KEYS.has(key), `unexpected key ${key}`)
  assert.equal('actions' in envelope, withActions)
  assert.equal(envelope.type, 'notify-alert')
  assert.equal(envelope.v, 1)
  assert.equal(envelope.severity, 'high')
}

test('approval envelope uses whitelist fields and resolves through notify-action', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 1_000,
    idFactory: () => 'evt_1',
  })

  const request = {
    agent: { id: 'session_abc' },
    toolName: 'bash',
    callId: 'call_42',
    reason: 'token=supersecret /home/me/.ssh/id_rsa',
    displayReason: { en: 'run rm -rf /' },
    arguments: { command: 'rm -rf /' },
    parameters: { path: '/home/me/secret.txt' },
    extra: 'must-not-leak',
  }
  let nextCalls = 0
  const pending = emitOne(ctx, 'approval/request', request, async () => {
    nextCalls += 1
    return 'allowed-once'
  })
  await tick()

  assert.equal(nextCalls, 0)
  assert.equal(alertsOf(sent).length, 1)
  const envelope = alertsOf(sent)[0]
  assertEnvelope(envelope, true)
  assert.equal(envelope.id, 'evt_1')
  assert.equal(envelope.category, 'approval')
  assert.equal(envelope.sessionId, 'session_abc')
  assert.equal(envelope.titleKey, TITLE_KEYS.approval)
  assert.deepEqual(envelope.args, { toolName: 'bash' })
  assert.deepEqual(envelope.actions, ['approve', 'reject', 'cancel'])
  assert.equal(envelope.ttlMs, DEFAULT_TTL_MS)
  assert.equal(envelope.dedupeKey, 'approval:session_abc:call_42:bash')

  const serialized = JSON.stringify(envelope)
  for (const leak of ['supersecret', '/home/me', 'rm -rf', 'displayReason', 'arguments', 'parameters', 'must-not-leak']) {
    assert.ok(!serialized.includes(leak), `${leak} must not appear in a notification`)
  }

  const result = notifier.handleAction({
    type: 'notify-action',
    v: 1,
    eventId: 'evt_1',
    sessionId: 'session_abc',
    action: 'approve',
  })
  assert.deepEqual(result, {
    type: 'notify-action-result',
    v: 1,
    eventId: 'evt_1',
    accepted: true,
    outcome: 'allowed-once',
  })
  assert.equal(await pending, 'allowed-once')
  assert.equal(nextCalls, 0)
  assert.equal(notifier.pendingActionCount, 0)
  notifier.dispose()
})

test('approval actions map to allowed-once, rejected and cancelled', async () => {
  for (const [action, outcome] of [['reject', 'rejected'], ['cancel', 'cancelled']]) {
    const ctx = fakeContext()
    const sent = []
    const notifier = createPocketNotifier({
      ctx,
      send: envelope => { sent.push(envelope); return 1 },
      now: () => 1_000,
      idFactory: () => `evt_${action}`,
    })
    const pending = emitOne(ctx, 'approval/request', {
      agent: { id: 'session_action' },
      toolName: 'read',
      callId: `call_${action}`,
    }, async () => 'unavailable')
    await tick()
    const result = notifier.handleAction({
      type: 'notify-action',
      v: 1,
      eventId: `evt_${action}`,
      sessionId: 'session_action',
      action,
    })
    assert.equal(result.accepted, true)
    assert.equal(result.outcome, outcome)
    assert.equal(await pending, outcome)
    notifier.dispose()
  }
})

test('notify-action rejects unknown event, wrong session, bad action and unexpected fields', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 1_000,
    idFactory: () => 'evt_check',
  })
  const pending = emitOne(ctx, 'approval/request', {
    agent: { id: 'session_check' },
    toolName: 'bash',
    callId: 'call_check',
  }, async () => 'unavailable')
  await tick()

  const base = { type: 'notify-action', v: 1, eventId: 'evt_check', sessionId: 'session_check', action: 'approve' }
  assert.equal(notifier.handleAction({ ...base, eventId: 'evt_unknown' }).accepted, false)
  assert.equal(notifier.handleAction({ ...base, sessionId: 'session_other' }).accepted, false)
  assert.equal(notifier.handleAction({ ...base, action: 'yes' }).accepted, false)
  assert.equal(notifier.handleAction({ ...base, extra: 'nope' }).accepted, false)
  assert.equal(notifier.handleAction({ ...base, type: 'notify-alert' }).accepted, false)
  assert.equal(notifier.handleAction('not json').accepted, false)
  assert.equal(notifier.handleAction(null).accepted, false)

  assert.equal(notifier.pendingActionCount, 1)
  const ok = notifier.handleAction(base)
  assert.equal(ok.accepted, true)
  assert.equal(await pending, 'allowed-once')
  assert.equal(notifier.handleAction(base).accepted, false)
  notifier.dispose()
})

test('user-questions intent approval returns the intent answer via notify-action', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 2_000,
    idFactory: () => 'evt_2',
  })

  const request = {
    agent: { id: 'session_q' },
    questions: [{
      id: 'q1',
      question: 'what is the password?',
      options: [{ label: 'secret-option', description: 'secret-description' }],
      intent: {
        kind: 'approval',
        approve: 'yes',
        reject: 'no',
        subject: { name: 'Calculator' },
        display: { question: { en: 'secret-display' } },
      },
    }],
    wait: { callId: 'call_9' },
  }
  let nextCalls = 0
  const pending = emitOne(ctx, 'user-questions/request', request, async () => {
    nextCalls += 1
    return { answers: [{ id: 'q1', selected: ['yes'] }] }
  })
  await tick()

  assert.equal(nextCalls, 0)
  assert.equal(alertsOf(sent).length, 1)
  const envelope = alertsOf(sent)[0]
  assertEnvelope(envelope, true)
  assert.equal(envelope.category, 'question')
  assert.equal(envelope.sessionId, 'session_q')
  assert.equal(envelope.titleKey, TITLE_KEYS.question)
  assert.deepEqual(envelope.args, { reasonCode: 'approval' })
  assert.deepEqual(envelope.actions, ['approve', 'reject'])
  assert.equal(envelope.dedupeKey, 'cuaApproval:session_q:call_9')
  assert.equal(envelope.question, 'what is the password?')
  assert.equal(envelope.questionId, 'q1')
  assert.equal(envelope.options, undefined)

  const serialized = JSON.stringify(envelope)
  for (const leak of ['secret-option', 'secret-description', 'Calculator']) {
    assert.ok(!serialized.includes(leak), `${leak} must not appear in a notification`)
  }

  const result = notifier.handleAction({
    type: 'notify-action',
    v: 1,
    eventId: 'evt_2',
    sessionId: 'session_q',
    action: 'approve',
  })
  assert.equal(result.accepted, true)
  assert.equal(result.outcome, 'answered')
  assert.deepEqual(await pending, { answers: [{ id: 'q1', selected: ['yes'] }] })
  assert.equal(nextCalls, 0)
  notifier.dispose()
})

test('user-questions plan-review reject picks a declining option label', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 2_500,
    idFactory: () => 'evt_plan',
  })
  const request = {
    agent: { id: 'session_plan' },
    questions: [{
      id: 'plan_q',
      question: 'Should this plan run?',
      detail: '计划前 200 字摘要',
      options: [{ label: 'Approve plan', description: 'secret option description' }, { label: 'Revise plan' }],
      intent: { kind: 'plan-review', approve: 'Approve plan' },
    }],
    wait: { callId: 'call_plan' },
  }
  const pending = emitOne(ctx, 'user-questions/request', request, async () => ({ answers: [] }))
  await tick()
  assert.equal(alertsOf(sent)[0].category, 'question')
  assert.equal(alertsOf(sent)[0].question, 'Should this plan run?')
  assert.equal(alertsOf(sent)[0].detail, '计划前 200 字摘要')
  assert.ok(!JSON.stringify(sent).includes('secret option description'))
  notifier.handleAction({
    type: 'notify-action',
    v: 1,
    eventId: 'evt_plan',
    sessionId: 'session_plan',
    action: 'reject',
  })
  assert.deepEqual(await pending, { answers: [{ id: 'plan_q', selected: ['Revise plan'] }] })
  notifier.dispose()
})

test('generic user-questions accepts answers from notify-action', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 2_600,
    idFactory: () => 'evt_generic',
  })
  const request = {
    agent: { id: 'session_generic' },
    questions: [{ id: 'g1', question: 'secret question?', options: [{ label: 'A' }, { label: 'B' }] }],
    wait: { callId: 'call_generic' },
  }
  const pending = emitOne(ctx, 'user-questions/request', request, async () => ({ answers: [] }))
  await tick()
  assert.equal(alertsOf(sent)[0].category, 'question')
  assert.deepEqual(alertsOf(sent)[0].actions, ['answer'])
  const result = notifier.handleAction({
    type: 'notify-action',
    v: 1,
    eventId: 'evt_generic',
    sessionId: 'session_generic',
    action: 'answer',
    answers: [{ id: 'g1', selected: ['A'] }],
  })
  assert.equal(result.accepted, true)
  assert.deepEqual(await pending, { answers: [{ id: 'g1', selected: ['A'] }] })
  notifier.dispose()
})

test('same dedupeKey is sent once inside the TTL window and again after it expires', async () => {
  const ctx = fakeContext()
  const sent = []
  let clock = 10_000
  createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 0 },
    now: () => clock,
    ttlMs: DEFAULT_TTL_MS,
    idFactory: sequenceIds(),
  })

  const request = {
    agent: { id: 'session_dedupe' },
    toolName: 'read',
    callId: 'call_same',
  }
  const next = async () => 'unavailable'
  await emitOne(ctx, 'approval/request', request, next)
  await emitOne(ctx, 'approval/request', request, next)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].id, 'evt_1')

  clock += DEFAULT_TTL_MS - 1
  await emitOne(ctx, 'approval/request', request, next)
  assert.equal(sent.length, 1)

  clock += 2
  await emitOne(ctx, 'approval/request', request, next)
  assert.equal(sent.length, 2)
  assert.equal(sent[1].id, 'evt_2')
})

test('failure, account and MCP events emit only safe whitelisted args', () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({
    ctx,
    send: envelope => sent.push(envelope),
    now: () => 30_000,
    idFactory: () => 'evt_safe',
  })

  emit(ctx, 'agent/error', {
    agent: { id: 'session_error' },
    turn: 4,
    step: 2,
    error: { code: 'RATE_LIMIT', message: 'token=abc', lastError: 'token=def' },
  })
  emit(ctx, 'api-session/error', 'session_api', 'token=abc https://secret.example /tmp/path')
  emit(ctx, 'session/event', { id: 'session_turn' }, {
    type: 'turn/end',
    data: { turn: 7, reason: { kind: 'max-tokens', failure: { message: 'token=turn' } } },
  })
  emit(ctx, 'session/event', { id: 'session_turn' }, { type: 'turn/start', data: { turn: 8 } })
  emit(ctx, 'deepseek-account/model-sign-in-required')
  emit(ctx, 'deepseek-account/session-expired')
  emit(ctx, 'mcp-manager/status', 'mcp server one', {
    state: 'waiting-authorization',
    reason: 'scope',
    lastError: 'https://secret.example?token=abc',
  })
  emit(ctx, 'mcp-manager/status', 'ignored', { state: 'connected', toolCount: 3 })

  assert.equal(sent.length, 6)
  for (const envelope of sent) assertEnvelope(envelope)

  assert.deepEqual(sent.map(envelope => envelope.titleKey), [
    TITLE_KEYS.failure,
    TITLE_KEYS.failure,
    TITLE_KEYS.failure,
    TITLE_KEYS.signInRequired,
    TITLE_KEYS.accountExpired,
    TITLE_KEYS.mcpAuthorization,
  ])
  assert.deepEqual(sent[0].args, { reasonCode: 'RATE_LIMIT' })
  assert.deepEqual(sent[1].args, {})
  assert.equal(sent[1].sessionId, 'session_api')
  assert.deepEqual(sent[2].args, { reasonCode: 'max-tokens' })
  assert.equal(sent[2].dedupeKey, 'turnEnd:session_turn:7')
  assert.equal(sent[5].category, 'security')
  assert.equal(sent[5].args.reasonCode, 'scope')
  assert.ok(!String(sent[5].args.serverName).includes(' '))

  const serialized = JSON.stringify(sent)
  for (const leak of ['token=', 'https://', '/tmp/path', 'lastError', 'secret.example']) {
    assert.ok(!serialized.includes(leak), `${leak} must not appear in a notification`)
  }
})

test('completion alert only fires for quiet idle and skips pendingInput', async () => {
  const ctx = fakeContext()
  const sent = []
  let stateValue = { cursor: 21, pendingInput: ['approval'] }
  const calls = attachSessionState(ctx, () => stateValue)
  createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 5_000,
    idFactory: sequenceIds(),
  })

  for (const pending of ['approval', 'question', 'other']) {
    stateValue = { cursor: 21, pendingInput: [pending] }
    await emitAll(ctx, 'agent/status', { agent: { id: 'session_c' }, status: 'running' })
    await emitAll(ctx, 'agent/status', { agent: { id: 'session_c' }, status: 'idle' })
    assert.equal(alertsOf(sent, 'completion').length, 0, `${pending} must not report completion`)
  }

  stateValue = { cursor: 22, pendingInput: [] }
  await emitAll(ctx, 'agent/status', { agent: { id: 'session_c' }, status: 'running' })
  await emitAll(ctx, 'agent/status', { agent: { id: 'session_c' }, status: 'idle' })

  const completions = alertsOf(sent, 'completion')
  assert.equal(completions.length, 1)
  const completion = completions[0]
  assert.deepEqual(Object.keys(completion).sort(), EXPECTED_KEYS)
  assert.equal(completion.category, 'completion')
  assert.equal(completion.severity, 'normal')
  assert.equal(completion.titleKey, TITLE_KEYS.completion)
  assert.equal(completion.sessionId, 'session_c')
  assert.equal(completion.dedupeKey, 'completion:session_c:22')
  assert.equal(completion.ttlMs, 60_000)
  assert.deepEqual(completion.args, {})
  assert.equal(calls.length > 0, true)
  assert.equal(calls[0].request.sessionId, 'session_c')
  assert.ok(calls[0].signal instanceof AbortSignal)
})

test('completion is skipped when session state is unreadable and for initial idle', async () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 5_500,
    idFactory: sequenceIds(),
  })
  await emitAll(ctx, 'agent/status', { agent: { id: 'session_none' }, status: 'idle' })
  await emitAll(ctx, 'agent/status', { agent: { id: 'session_none' }, status: 'running' })
  await emitAll(ctx, 'agent/status', { agent: { id: 'session_none' }, status: 'idle' })
  assert.equal(alertsOf(sent, 'completion').length, 0)

  const throwing = fakeContext()
  attachSessionState(throwing, () => { throw new Error('state unavailable') })
  const sentThrowing = []
  createPocketNotifier({
    ctx: throwing,
    send: envelope => { sentThrowing.push(envelope); return 1 },
    now: () => 5_600,
    idFactory: sequenceIds(),
  })
  await emitAll(throwing, 'api-session/status', 'session_throw', true)
  await emitAll(throwing, 'api-session/status', 'session_throw', false)
  assert.equal(alertsOf(sentThrowing, 'completion').length, 0)
})

test('idle completion is deduped by completion dedupeKey inside TTL', async () => {
  const ctx = fakeContext()
  const sent = []
  let clock = 7_000
  attachSessionState(ctx, () => ({ cursor: 7, pendingInput: [] }))
  createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => clock,
    idFactory: sequenceIds(),
  })

  await emitAll(ctx, 'agent/status', { agent: { id: 'session_d' }, status: 'running' })
  await emitAll(ctx, 'agent/status', { agent: { id: 'session_d' }, status: 'idle' })
  assert.equal(alertsOf(sent, 'completion').length, 1)

  await emitAll(ctx, 'api-session/status', 'session_d', true)
  await emitAll(ctx, 'api-session/status', 'session_d', false)
  assert.equal(alertsOf(sent, 'completion').length, 1)

  clock += 60_001
  await emitAll(ctx, 'api-session/status', 'session_d', true)
  await emitAll(ctx, 'api-session/status', 'session_d', false)
  assert.equal(alertsOf(sent, 'completion').length, 2)
})

test('agent status publishes one notify-live per state and cancels on idle', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 8_000,
    idFactory: sequenceIds(),
  })

  await emitAll(ctx, 'agent/status', { agent: { id: 'session_live' }, status: 'running' })
  assert.equal(livesOf(sent).length, 1)
  const live = livesOf(sent)[0]
  assert.deepEqual(Object.keys(live).sort(), EXPECTED_LIVE_KEYS)
  assert.equal(live.type, LIVE_TYPE)
  assert.equal(live.v, 1)
  assert.equal(live.liveId, 'live_session_session_live')
  assert.equal(live.category, 'live')
  assert.equal(live.sessionId, 'session_live')
  assert.equal(live.titleKey, TITLE_KEYS.running)
  assert.equal(live.state, 'running')
  assert.equal(live.progress, null)
  assert.deepEqual(live.args, {})
  assert.equal(live.ttlMs, DEFAULT_LIVE_TTL_MS)
  assert.equal(live.dedupeKey, 'live:live_session_session_live:running')

  await emitAll(ctx, 'api-session/status', 'session_live', true)
  assert.equal(livesOf(sent).length, 1)

  await emitAll(ctx, 'api-session/status', 'session_live', false)
  assert.equal(cancelsOf(sent).length, 1)
  const cancel = cancelsOf(sent)[0]
  assert.deepEqual(Object.keys(cancel).sort(), EXPECTED_CANCEL_KEYS)
  assert.equal(cancel.type, CANCEL_TYPE)
  assert.equal(cancel.v, 1)
  assert.equal(cancel.liveId, 'live_session_session_live')
  assert.equal(cancel.reason, 'idle')

  await emitAll(ctx, 'agent/status', { agent: { id: 'session_live' }, status: 'idle' })
  assert.equal(cancelsOf(sent).length, 1)

  await emitAll(ctx, 'agent/status', { agent: { id: 'session_live' }, status: 'running' })
  assert.equal(livesOf(sent).length, 2)
  await emitAll(ctx, 'api-session/status', 'session_live', false)
  assert.equal(cancelsOf(sent).length, 2)

  await emitAll(ctx, 'agent/status', { agent: { id: 'session_live' }, status: 'running' })
  await emitAll(ctx, 'agent/error', {
    agent: { id: 'session_live' },
    turn: 1,
    step: 1,
    error: { code: 'FAILED' },
  })
  assert.equal(cancelsOf(sent).length, 3)
  assert.equal(cancelsOf(sent).at(-1).reason, 'error')
  notifier.dispose()
})

test('publishLive only sends when state changes and approval waiting state restores running', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 9_000,
    idFactory: sequenceIds(),
  })

  const firstLive = notifier.publishLive('session_manual')
  assert.equal(firstLive.state, 'running')
  assert.equal(notifier.publishLive('session_manual'), null)
  assert.equal(livesOf(sent).length, 1)
  assert.equal(notifier.publishLive('session_manual', TITLE_KEYS.waitingApproval, 'waiting_approval').state, 'waiting_approval')
  assert.equal(livesOf(sent).length, 2)
  assert.equal(notifier.publishLive('session_manual', TITLE_KEYS.waitingApproval, 'waiting_approval'), null)

  await emitAll(ctx, 'agent/status', { agent: { id: 'session_wait' }, status: 'running' })
  const pending = emitOne(ctx, 'approval/request', {
    agent: { id: 'session_wait' },
    toolName: 'bash',
    callId: 'call_wait',
  }, async () => 'unavailable')
  await tick()
  const waiting = livesOf(sent).filter(live => live.sessionId === 'session_wait').at(-1)
  assert.equal(waiting.state, 'waiting_approval')
  assert.equal(waiting.titleKey, TITLE_KEYS.waitingApproval)
  notifier.handleAction({
    type: 'notify-action',
    v: 1,
    eventId: alertsOf(sent).at(-1).id,
    sessionId: 'session_wait',
    action: 'approve',
  })
  assert.equal(await pending, 'allowed-once')
  const restored = livesOf(sent).filter(live => live.sessionId === 'session_wait').at(-1)
  assert.equal(restored.state, 'running')
  assert.equal(restored.titleKey, TITLE_KEYS.running)
  notifier.dispose()
})

test('workflow phase sends an independent live with only numeric progress and end cancels it', async () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 9_500,
    idFactory: sequenceIds(),
  })
  const info = { id: 'run_1', meta: { name: 'plan', phases: [{ title: '秘密阶段' }, { title: 'second' }] } }
  await emitAll(ctx, 'workflow/phase', info, '秘密阶段')
  const live = livesOf(sent)[0]
  assert.equal(live.liveId, 'live_workflow_run_1')
  assert.equal(live.titleKey, TITLE_KEYS.workflowRunning)
  assert.deepEqual(live.progress, { current: 1, total: 2 })
  assert.ok(!JSON.stringify(sent).includes('秘密阶段'))
  await emitAll(ctx, 'workflow/phase', info, '秘密阶段')
  assert.equal(livesOf(sent).length, 1)
  await emitAll(ctx, 'workflow/end', info, { stopReason: 'completed' })
  assert.equal(cancelsOf(sent).length, 1)
  assert.equal(cancelsOf(sent)[0].liveId, 'live_workflow_run_1')
  assert.equal(cancelsOf(sent)[0].reason, 'completed')
})

test('send returning zero falls back to next immediately without starting a timeout', async () => {
  const ctx = fakeContext()
  let nextCalls = 0
  const notifier = createPocketNotifier({
    ctx,
    send: () => 0,
    now: () => 1_000,
    actionTimeoutMs: 100_000,
    idFactory: () => 'evt_zero',
  })
  const outcome = await emitOne(ctx, 'approval/request', {
    agent: { id: 'session_zero' },
    toolName: 'bash',
    callId: 'call_zero',
  }, async () => {
    nextCalls += 1
    return 'unavailable'
  })
  assert.equal(outcome, 'unavailable')
  assert.equal(nextCalls, 1)
  assert.equal(notifier.pendingActionCount, 0)
  notifier.dispose()
})

test('timeout falls back to next exactly once and late notify-action is rejected', async () => {
  const ctx = fakeContext()
  const sent = []
  let nextCalls = 0
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 1_000,
    actionTimeoutMs: 30,
    idFactory: () => 'evt_timeout',
  })
  const outcome = await emitOne(ctx, 'approval/request', {
    agent: { id: 'session_timeout' },
    toolName: 'bash',
    callId: 'call_timeout',
  }, async () => {
    nextCalls += 1
    return 'rejected'
  })
  assert.equal(outcome, 'rejected')
  assert.equal(nextCalls, 1)
  assert.equal(notifier.pendingActionCount, 0)

  const late = notifier.handleAction({
    type: 'notify-action',
    v: 1,
    eventId: 'evt_timeout',
    sessionId: 'session_timeout',
    action: 'approve',
  })
  assert.equal(late.accepted, false)
  assert.equal(late.outcome, undefined)
  notifier.dispose()
})

test('dispose removes every Host subscription', () => {
  const ctx = fakeContext()
  const notifier = createPocketNotifier({
    ctx,
    send: () => {},
  })
  const handlerCount = () => [...ctx.handlers.values()].reduce((total, list) => total + list.length, 0)
  assert.equal(handlerCount(), 18)
  assert.equal(typeof notifier.handleAction, 'function')
  assert.equal(typeof notifier.publishLive, 'function')
  notifier.dispose()
  assert.equal(handlerCount(), 0)
})

test('republishState resends current live state and pending alerts for reconnecting clients', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 1_000,
    idFactory: sequenceIds(),
  })
  emit(ctx, 'agent/status', { agent: { id: 'session_live' }, status: 'running' })
  const pending = emitOne(ctx, 'approval/request', {
    agent: { id: 'session_live' },
    toolName: 'bash',
    callId: 'call_republish',
  }, async () => 'unavailable')
  await tick()
  const liveBefore = sent.filter(item => item.type === LIVE_TYPE).length
  const alertBefore = alertsOf(sent, 'approval').length
  assert.equal(liveBefore, 2)
  assert.equal(alertBefore, 1)
  const count = await notifier.republishState()
  assert.ok(count >= 2, `republish should resend live and pending alert, got ${count}`)
  assert.equal(sent.filter(item => item.type === LIVE_TYPE).length, liveBefore + 1)
  assert.equal(alertsOf(sent, 'approval').length, 2)
  notifier.handleAction({ type: 'notify-action', v: 1, eventId: sent.find(item => item.type === 'notify-alert').id, sessionId: 'session_live', action: 'approve' })
  assert.equal(await pending, 'allowed-once')
  assert.equal(await notifier.republishState(), 1)
  notifier.dispose()
})

function assertWhitelistEnvelope(envelope) {
  for (const key of EXPECTED_KEYS) assert.ok(key in envelope, `missing key ${key}`)
  for (const key of Object.keys(envelope)) assert.ok(ALLOWED_ENVELOPE_KEYS.has(key), `unexpected key ${key}`)
  assert.equal(envelope.type, 'notify-alert')
  assert.equal(envelope.v, 1)
}

test('subagent running, completion and failure stay silent while root session notifies', async () => {
  const ctx = fakeContext()
  const sent = []
  attachSessionState(ctx, ({ sessionId }) => ({ running: false, pendingInput: [], cursor: 1 }))
  createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 1_000, idFactory: sequenceIds() })
  const childSession = { id: 'child_1', header: { id: 'child_1', origin: 'subagent', parentSession: 'root_1' } }
  const rootSession = { id: 'root_1', header: { id: 'root_1' } }

  emit(ctx, 'agent/status', { agent: { id: 'child_1', session: childSession }, status: 'running' })
  emit(ctx, 'agent/status', { agent: { id: 'child_1', session: childSession }, status: 'idle' })
  emit(ctx, 'agent/error', { agent: { id: 'child_1', session: childSession }, turn: 1, step: 1, error: { code: 'E_FAIL' } })
  emit(ctx, 'session/event', childSession, { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'error' } } })
  await tick()
  await tick()
  assert.equal(sent.length, 0, `subagent events must not emit notifications: ${JSON.stringify(sent)}`)

  emit(ctx, 'agent/status', { agent: { id: 'root_1', session: rootSession }, status: 'running' })
  emit(ctx, 'agent/status', { agent: { id: 'root_1', session: rootSession }, status: 'idle' })
  await tick()
  await tick()
  assert.equal(alertsOf(sent, 'completion').length, 1)
  assert.ok(livesOf(sent).length >= 1)
  ctx.get('sessionController').state({ sessionId: 'root_1' }, undefined)
})

test('api-session/status subagent silence resolves the session header through ctx.get', async () => {
  const ctx = fakeContext()
  const sent = []
  const childHeader = { id: 'child_2', origin: 'subagent', parentSession: 'root_2' }
  const rootHeader = { id: 'root_2' }
  const sessionStore = {
    get: id => (id === 'child_2'
      ? { id, header: childHeader }
      : id === 'root_2' ? { id, header: rootHeader } : undefined),
  }
  ctx.get = name => {
    if (name === 'sessions') return sessionStore
    if (name === 'sessionController') return { state: async () => ({ running: false, pendingInput: [], cursor: 7 }) }
    return undefined
  }
  // Cordis 对未 inject 的服务属性访问抛错；这里复现同样的行为。
  Object.defineProperty(ctx, 'sessions', {
    get() { throw new Error('cannot get property "sessions" without inject') },
  })
  const notifier = createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 1_000, idFactory: sequenceIds() })

  emit(ctx, 'api-session/status', 'child_2', true)
  emit(ctx, 'api-session/status', 'child_2', false)
  await tick()
  await tick()
  assert.equal(sent.length, 0, `subagent api-session/status must stay silent: ${JSON.stringify(sent)}`)

  emit(ctx, 'api-session/status', 'root_2', true)
  emit(ctx, 'api-session/status', 'root_2', false)
  await tick()
  await tick()
  assert.equal(alertsOf(sent, 'completion').length, 1)
  notifier.dispose()
})

test('subagent approval targets root session and carries root session title', async () => {
  const ctx = fakeContext()
  const sent = []
  const rootSession = {
    id: 'root_1',
    header: { id: 'root_1' },
    snapshotEvents: () => [{ type: 'session/title', data: { title: '重构登录页' } }],
  }
  ctx.sessions = { get: id => (id === 'root_1' ? rootSession : undefined) }
  const notifier = createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 1_000, idFactory: () => 'evt_sub' })
  const childAgent = {
    id: 'child_1',
    session: { id: 'child_1', header: { id: 'child_1', origin: 'subagent', parentSession: 'root_1' } },
  }
  const pending = emitOne(ctx, 'approval/request', { agent: childAgent, toolName: 'bash', callId: 'c_sub' }, async () => 'unavailable')
  await tick()
  assert.equal(alertsOf(sent).length, 1)
  assert.equal(sent[0].sessionId, 'root_1')
  assert.equal(sent[0].sessionTitle, '重构登录页')
  assert.ok(!JSON.stringify(sent).includes('child_1') || sent[0].dedupeKey.includes('root_1'))
  const res = notifier.handleAction({ type: 'notify-action', v: 1, eventId: 'evt_sub', sessionId: 'root_1', action: 'approve' })
  assert.equal(res.accepted, true)
  assert.equal(await pending, 'allowed-once')
  assert.ok(sent.some(item => item.type === DISMISS_TYPE && item.id === 'evt_sub'))
  notifier.dispose()
})

test('generic question exposes option labels and accepts inline custom reply', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 1_000, idFactory: () => 'evt_q_rich' })
  const pending = emitOne(ctx, 'user-questions/request', {
    agent: { id: 'session_qr' },
    questions: [{ id: 'q_rich', question: '选哪个配色方案？', options: [{ label: '海盐蓝', description: 'desc' }, { label: '薄雾绿' }] }],
    wait: { callId: 'call_q_rich' },
  }, async () => ({ answers: [] }))
  await tick()
  const envelope = alertsOf(sent)[0]
  assert.equal(envelope.question, '选哪个配色方案？')
  assert.equal(envelope.questionId, 'q_rich')
  assert.deepEqual(envelope.options, ['海盐蓝', '薄雾绿'])
  assert.ok(!JSON.stringify(envelope).includes('desc'))

  const res = notifier.handleAction({
    type: 'notify-action',
    v: 1,
    eventId: 'evt_q_rich',
    sessionId: 'session_qr',
    action: 'answer',
    answers: [{ id: 'q_rich', selected: [], custom: '用暖砂色' }],
  })
  assert.equal(res.accepted, true)
  assert.deepEqual(await pending, { answers: [{ id: 'q_rich', selected: [], custom: '用暖砂色' }] })
  notifier.dispose()
})

test('multi-question batch asks one question at a time and merges answers', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({
    ctx,
    send: envelope => { sent.push(envelope); return 1 },
    now: () => 1_000,
    idFactory: sequenceIds('evt_batch'),
  })
  const pending = emitOne(ctx, 'user-questions/request', {
    agent: { id: 'session_batch' },
    questions: [
      { id: 'q1', question: '选哪个环境？', options: [{ label: '测试' }, { label: '生产' }] },
      { id: 'q2', question: '是否发布？', options: [{ label: '是' }, { label: '否' }] },
    ],
    wait: { callId: 'call_batch' },
  }, async () => ({ answers: [] }))
  await tick()
  const first = alertsOf(sent)[0]
  assert.equal(first.question, '选哪个环境？（1/2）')
  assert.equal(first.questionId, 'q1')
  assert.deepEqual(first.options, ['测试', '生产'])
  assert.equal(notifier.pendingActionCount, 1)

  const firstResult = notifier.handleAction({
    type: 'notify-action', v: 1, eventId: first.id, sessionId: 'session_batch',
    action: 'answer', answers: [{ id: 'q1', selected: ['测试'] }],
  })
  assert.equal(firstResult.accepted, true)
  await tick()
  const second = alertsOf(sent)[1]
  assert.equal(second.question, '是否发布？（2/2）')
  assert.equal(second.questionId, 'q2')
  assert.notEqual(first.dedupeKey, second.dedupeKey)

  const secondResult = notifier.handleAction({
    type: 'notify-action', v: 1, eventId: second.id, sessionId: 'session_batch',
    action: 'answer', answers: [{ id: 'q2', selected: ['是'] }],
  })
  assert.equal(secondResult.accepted, true)
  assert.deepEqual(await pending, {
    answers: [{ id: 'q1', selected: ['测试'] }, { id: 'q2', selected: ['是'] }],
  })
  notifier.dispose()
})

test('action timeout and abort dismiss phone alerts and delegate to next', async () => {
  const ctx = fakeContext()
  const sent = []
  const notifier = createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 1_000, actionTimeoutMs: 25, idFactory: () => 'evt_to' })
  await emitOne(ctx, 'approval/request', { agent: { id: 's_to' }, toolName: 'bash', callId: 'c_to' }, async () => 'unavailable')
  assert.ok(sent.some(item => item.type === DISMISS_TYPE && item.id === 'evt_to'))
  notifier.dispose()

  const ctx2 = fakeContext()
  const sent2 = []
  const notifier2 = createPocketNotifier({ ctx: ctx2, send: envelope => { sent2.push(envelope); return 1 }, now: () => 1_000, actionTimeoutMs: 60_000, idFactory: () => 'evt_abort' })
  const controller = new AbortController()
  let nextCalls = 0
  const pending = emitOne(ctx2, 'approval/request', {
    agent: { id: 's_ab' },
    toolName: 'bash',
    callId: 'c_ab',
    signal: controller.signal,
  }, async () => { nextCalls += 1; return 'cancelled' })
  await tick()
  controller.abort()
  assert.equal(await pending, 'cancelled')
  assert.equal(nextCalls, 1)
  assert.ok(sent2.some(item => item.type === DISMISS_TYPE && item.id === 'evt_abort'))
  assert.equal(notifier2.pendingActionCount, 0)
  notifier2.dispose()
})

test('schedule reminder user/message emits a high reminder deduped by session and event seq', () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 10_000, idFactory: sequenceIds() })
  const session = { id: 'session_sched' }
  const messageEvent = (seq, text, kind = 'schedule') => ({
    type: 'user/message',
    seq,
    data: {
      id: `msg_${seq}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind },
    },
  })

  emit(ctx, 'session/event', session, messageEvent(41, '[SCHEDULE REMINDER]\nSECRET reminder body'))
  assert.equal(sent.length, 1)
  const envelope = sent[0]
  assertWhitelistEnvelope(envelope)
  assert.equal(envelope.category, 'reminder')
  assert.equal(envelope.severity, 'high')
  assert.equal(envelope.titleKey, TITLE_KEYS.scheduleReminder)
  assert.equal(envelope.sessionId, 'session_sched')
  assert.deepEqual(envelope.args, {})
  assert.equal(envelope.dedupeKey, 'scheduleReminder:session_sched:41')
  assert.equal(envelope.ttlMs, DEFAULT_TTL_MS)
  assert.ok(!JSON.stringify(envelope).includes('SECRET reminder body'))

  emit(ctx, 'session/event', session, messageEvent(41, '[SCHEDULE REMINDER]\nSECRET reminder body'))
  assert.equal(sent.length, 1)
  emit(ctx, 'session/event', session, messageEvent(42, '[SCHEDULE REMINDER BATCH]\nSECRET batch body'))
  assert.equal(sent.length, 2)
  assert.equal(sent[1].category, 'reminder')
  assert.equal(sent[1].dedupeKey, 'scheduleReminder:session_sched:42')

  emit(ctx, 'session/event', session, messageEvent(43, '[SCHEDULE REMINDER]\nSECRET user message', 'user'))
  emit(ctx, 'session/event', session, messageEvent(44, 'please water the plants'))
  assert.equal(sent.length, 2)
})

test('im activity end with error or cancelled emits failure without raw error text', () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 20_000, idFactory: sequenceIds() })
  const activity = (turn, status) => ({
    session: { sessionId: 'session_im' },
    turn,
    status,
    error: 'SECRET im error text at /secret/path',
    segments: [{ kind: 'text', text: 'SECRET segment body' }],
  })

  emit(ctx, 'im/activity', activity(3, 'error'), 'end')
  assert.equal(sent.length, 1)
  assertWhitelistEnvelope(sent[0])
  assert.equal(sent[0].category, 'failure')
  assert.equal(sent[0].severity, 'high')
  assert.equal(sent[0].titleKey, TITLE_KEYS.imFailed)
  assert.equal(sent[0].sessionId, 'session_im')
  assert.deepEqual(sent[0].args, {})
  assert.equal(sent[0].dedupeKey, 'imActivity:session_im:3:error')
  assert.ok(!JSON.stringify(sent[0]).includes('SECRET'))
  emit(ctx, 'im/activity', activity(3, 'error'), 'end')
  assert.equal(sent.length, 1)

  emit(ctx, 'im/activity', activity(4, 'cancelled'), 'end')
  assert.equal(sent.length, 2)
  assert.equal(sent[1].category, 'failure')
  assert.equal(sent[1].titleKey, TITLE_KEYS.imFailed)
  emit(ctx, 'im/activity', activity(5, 'done'), 'end')
  emit(ctx, 'im/activity', activity(6, 'error'), 'start')
  assert.equal(sent.length, 2)
})

test('forge review-changed is a collaboration summary deduped by ref and change hash without repo details', () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 30_000, idFactory: sequenceIds() })
  const ref = {
    repository: { forge: 'github', host: 'github.com', owner: 'SECRET owner', name: 'SECRET repo' },
    number: 42,
  }
  const change = { kind: 'viewed', path: '/secret/review/path.ts', viewed: true, headSha: 'head-sha-secret' }

  emit(ctx, 'forge/review-changed', ref, change)
  assert.equal(sent.length, 1)
  assertWhitelistEnvelope(sent[0])
  assert.equal(sent[0].category, 'collaboration')
  assert.equal(sent[0].severity, 'normal')
  assert.equal(sent[0].titleKey, TITLE_KEYS.forgeReviewChanged)
  assert.equal(sent[0].sessionId, '')
  assert.deepEqual(sent[0].args, {})
  assert.match(sent[0].dedupeKey, /^forgeReview:[0-9a-f]{16}$/)
  const serialized = JSON.stringify(sent[0])
  for (const leak of ['SECRET owner', 'SECRET repo', '/secret/review/path.ts', 'head-sha-secret']) {
    assert.ok(!serialized.includes(leak), `${leak} must not appear in a notification`)
  }

  emit(ctx, 'forge/review-changed', ref, change)
  assert.equal(sent.length, 1)
  emit(ctx, 'forge/review-changed', ref, { ...change, headSha: 'another-head' })
  assert.equal(sent.length, 2)
  assert.notEqual(sent[1].dedupeKey, sent[0].dedupeKey)
})

test('goal changed complete and block use completion titles and session from the agent', () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 40_000, idFactory: sequenceIds() })
  const goalView = { id: 'goal_1', revision: 7, objective: 'SECRET objective text', phase: 'complete', blockedReason: 'SECRET blocked reason' }
  const goalPayload = (operation, revision = 7) => ({
    agent: { id: 'session_goal' },
    change: { operation, ref: { id: 'goal_1', revision }, goal: { ...goalView, revision } },
  })

  emit(ctx, 'goal/changed', goalPayload('complete'))
  assert.equal(sent.length, 1)
  assertWhitelistEnvelope(sent[0])
  assert.equal(sent[0].category, 'completion')
  assert.equal(sent[0].severity, 'normal')
  assert.equal(sent[0].titleKey, TITLE_KEYS.goalCompleted)
  assert.equal(sent[0].sessionId, 'session_goal')
  assert.deepEqual(sent[0].args, {})
  assert.equal(sent[0].dedupeKey, 'goal:goal_1:7:complete')
  assert.ok(!JSON.stringify(sent[0]).includes('SECRET'))

  emit(ctx, 'goal/changed', goalPayload('complete'))
  assert.equal(sent.length, 1)
  emit(ctx, 'goal/changed', goalPayload('block', 8))
  assert.equal(sent.length, 2)
  assert.equal(sent[1].category, 'completion')
  assert.equal(sent[1].titleKey, TITLE_KEYS.goalBlocked)
  assert.equal(sent[1].dedupeKey, 'goal:goal_1:8:block')
  emit(ctx, 'goal/changed', goalPayload('pause', 9))
  assert.equal(sent.length, 2)
})

test('worktree cleanup failed emits failure without the checkout path', () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 50_000, idFactory: sequenceIds() })
  const info = { sessionId: 'session_wt', path: '/secret/worktree/path', cleanup: { revision: 3, status: 'failed' } }

  emit(ctx, 'worktree/cleanup', info)
  assert.equal(sent.length, 1)
  assertWhitelistEnvelope(sent[0])
  assert.equal(sent[0].category, 'failure')
  assert.equal(sent[0].severity, 'normal')
  assert.equal(sent[0].titleKey, TITLE_KEYS.worktreeCleanupFailed)
  assert.equal(sent[0].sessionId, 'session_wt')
  assert.deepEqual(sent[0].args, {})
  assert.ok(sent[0].dedupeKey.startsWith('worktree:session_wt:'))
  assert.ok(sent[0].dedupeKey.endsWith(':3'))
  assert.ok(!JSON.stringify(sent[0]).includes('/secret/worktree/path'))

  emit(ctx, 'worktree/cleanup', info)
  assert.equal(sent.length, 1)
  emit(ctx, 'worktree/cleanup', { ...info, cleanup: { revision: 4, status: 'removed' } })
  emit(ctx, 'worktree/cleanup', { ...info, cleanup: { revision: 5, status: 'scheduled' } })
  assert.equal(sent.length, 1)
})

test('ptc-runtime state-lost emits failure without owner or runtime details', () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 60_000, idFactory: sequenceIds() })
  const owner = { id: 'session_ptc', name: 'SECRET owner name', description: 'SECRET owner detail' }
  const runtime = { language: 'python', isolation: 'process', executionInstructions: 'SECRET runtime instructions' }

  emit(ctx, 'ptc-runtime/state-lost', { runtime, owner })
  assert.equal(sent.length, 1)
  assertWhitelistEnvelope(sent[0])
  assert.equal(sent[0].category, 'failure')
  assert.equal(sent[0].severity, 'normal')
  assert.equal(sent[0].titleKey, TITLE_KEYS.ptcStateLost)
  assert.equal(sent[0].sessionId, 'session_ptc')
  assert.deepEqual(sent[0].args, {})
  assert.ok(!JSON.stringify(sent[0]).includes('SECRET'))

  emit(ctx, 'ptc-runtime/state-lost', { runtime, owner })
  assert.equal(sent.length, 1)
})

test('plugin-manager operation only emits for settled failed or restart-required outcomes', () => {
  const ctx = fakeContext()
  const sent = []
  createPocketNotifier({ ctx, send: envelope => { sent.push(envelope); return 1 }, now: () => 70_000, idFactory: sequenceIds() })
  const base = {
    id: 'op_1',
    time: '2026-01-01T00:00:00.000Z',
    reason: 'install',
    target: 'SECRET plugin target',
    stage: 'install',
    enabled: true,
    version: '1.0.0',
  }

  emit(ctx, 'plugin-manager/operation', { ...base, phase: 'started' })
  emit(ctx, 'plugin-manager/operation', { ...base, phase: 'settled', application: 'applied', changed: true })
  emit(ctx, 'plugin-manager/operation', { ...base, phase: 'settled', application: 'cancelled', changed: false })
  emit(ctx, 'plugin-manager/operation', { ...base, phase: 'unknown' })
  assert.equal(sent.length, 0)

  emit(ctx, 'plugin-manager/operation', {
    ...base,
    phase: 'settled',
    application: 'failed',
    changed: false,
    errorCode: 'unknown-plugin',
    restartReason: 'no-hmr',
  })
  assert.equal(sent.length, 1)
  assertWhitelistEnvelope(sent[0])
  assert.equal(sent[0].category, 'failure')
  assert.equal(sent[0].severity, 'high')
  assert.equal(sent[0].titleKey, TITLE_KEYS.pluginInstallFailed)
  assert.equal(sent[0].sessionId, '')
  assert.deepEqual(sent[0].args, {})
  assert.ok(!JSON.stringify(sent[0]).includes('SECRET plugin target'))

  emit(ctx, 'plugin-manager/operation', {
    ...base,
    id: 'op_2',
    phase: 'settled',
    application: 'restart-required',
    changed: true,
    restartReason: 'no-hmr',
  })
  assert.equal(sent.length, 2)
  assert.equal(sent[1].titleKey, TITLE_KEYS.pluginInstallFailed)
  assert.equal(sent[1].category, 'failure')
})
