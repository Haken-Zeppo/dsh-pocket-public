import crypto from 'node:crypto'

export const NOTIFY_TYPE = 'notify-alert'
export const NOTIFY_VERSION = 1
export const LIVE_TYPE = 'notify-live'
export const CANCEL_TYPE = 'notify-cancel'
export const DISMISS_TYPE = 'notify-dismiss'
export const DISMISS_VERSION = 1
export const LIVE_VERSION = 1
export const DEFAULT_TTL_MS = 60_000
export const COMPLETION_TTL_MS = 60_000
export const DEFAULT_LIVE_TTL_MS = 3_600_000
export const DEFAULT_ACTION_TIMEOUT_MS = 30_000
const ABORTED_VALUE = Symbol('aborted')

export const TITLE_KEYS = Object.freeze({
  approval: 'approval.tool_required',
  question: 'question.input_required',
  failure: 'session.failed',
  signInRequired: 'account.sign_in_required',
  accountExpired: 'account.expired',
  mcpAuthorization: 'mcp.authorization_required',
  completion: 'session.completed',
  running: 'session.running',
  waitingApproval: 'session.waiting_approval',
  waitingQuestion: 'session.waiting_question',
  workflowRunning: 'workflow.running',
  scheduleReminder: 'schedule.reminder',
  imFailed: 'im.failed',
  forgeReviewChanged: 'forge.review_changed',
  goalCompleted: 'goal.completed',
  goalBlocked: 'goal.blocked',
  worktreeCleanupFailed: 'worktree.cleanup_failed',
  ptcStateLost: 'ptc.state_lost',
  pluginInstallFailed: 'plugin.install_failed',
})

const ENVELOPE_KEYS = Object.freeze([
  'type',
  'v',
  'id',
  'category',
  'severity',
  'sessionId',
  'titleKey',
  'args',
  'actions',
  'ttlMs',
  'dedupeKey',
])

const ENVELOPE_OPTIONAL_KEYS = Object.freeze([
  'sessionTitle',
  'question',
  'detail',
  'questionId',
  'options',
])
const ALL_ENVELOPE_KEYS = new Set([...ENVELOPE_KEYS, ...ENVELOPE_OPTIONAL_KEYS])

const LIVE_KEYS = Object.freeze([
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
])

const CANCEL_KEYS = Object.freeze(['type', 'v', 'liveId', 'reason'])
const SAFE_ARG_KEYS = Object.freeze(['toolName', 'serverName', 'reasonCode'])
const ACTION_VALUES = new Set(['approve', 'reject', 'cancel', 'answer'])
const APPROVAL_OUTCOMES = Object.freeze({ approve: 'allowed-once', reject: 'rejected', cancel: 'cancelled' })
const ACTION_INPUT_KEYS = new Set(['type', 'v', 'eventId', 'sessionId', 'action', 'answers'])
const FAILURE_REASONS = new Set(['error', 'blocked', 'aborted', 'max-tokens', 'interrupted'])
const MCP_NOTIFY_STATES = new Set(['waiting-credentials', 'waiting-authorization', 'failed'])
const SAFE_CODE = /^[A-Za-z0-9._:-]{1,64}$/
const SAFE_SESSION = /^[A-Za-z0-9._:-]{1,128}$/

function safeCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const text = String(value).trim()
  return SAFE_CODE.test(text) ? text : ''
}

function safeSessionId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return SAFE_SESSION.test(text) ? text : ''
}

function sessionIdOf(value) {
  if (!value || typeof value !== 'object') return safeSessionId(value)
  return safeSessionId(value.id ?? value.sessionId ?? value.agent?.id ?? value.session?.id)
}

function hashPart(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 16)
}

function canonicalJson(value) {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

function digestOf(...values) {
  try {
    return hashPart(values.map(canonicalJson).join('|'))
  } catch {
    return hashPart(values.map(value => String(value)).join('|'))
  }
}

function numberPart(value) {
  return Number.isSafeInteger(value) ? String(value) : '0'
}

function nextId(factory) {
  if (typeof factory === 'function') {
    const id = factory()
    if (typeof id === 'string' && id && SAFE_CODE.test(id)) return id
    if (typeof id === 'number' && Number.isSafeInteger(id)) return String(id)
  }
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return crypto.randomBytes(16).toString('hex')
}

function positiveInt(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function sanitizeArgs(value) {
  const args = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return args
  for (const key of SAFE_ARG_KEYS) {
    const text = safeCode(value[key])
    if (text) args[key] = text
  }
  return args
}

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return ''
  let text = value
  try { text = text.normalize('NFC') } catch { /* 环境不支持规范化时保留原文 */ }
  return text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim()
}

function sanitizeOptionLabels(value) {
  if (!Array.isArray(value)) return []
  const labels = []
  for (const item of value) {
    if (labels.length >= 4) break
    const label = cleanText(item?.label, 60)
    if (label && !labels.includes(label)) labels.push(label)
  }
  return labels
}

function sanitizeActions(value) {
  if (!Array.isArray(value)) return []
  const actions = []
  for (const action of value) {
    if (typeof action === 'string' && ACTION_VALUES.has(action) && !actions.includes(action)) actions.push(action)
  }
  return actions
}

function sanitizeProgress(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const progress = {}
  if (Number.isSafeInteger(value.current) && value.current >= 0) progress.current = value.current
  if (Number.isSafeInteger(value.total) && value.total >= 0) progress.total = value.total
  return Object.keys(progress).length > 0 ? progress : null
}

function liveFingerprint(state, progress) {
  return `${state}:${progress ? `${progress.current ?? ''}/${progress.total ?? ''}` : ''}`
}

function buildEnvelope(spec) {
  const envelope = {
    type: NOTIFY_TYPE,
    v: NOTIFY_VERSION,
    id: spec.id,
    category: spec.category,
    severity: spec.severity,
    sessionId: spec.sessionId,
    titleKey: spec.titleKey,
    args: sanitizeArgs(spec.args),
    ttlMs: spec.ttlMs,
    dedupeKey: spec.dedupeKey,
  }
  const actions = sanitizeActions(spec.actions)
  if (actions.length > 0) envelope.actions = actions
  const sessionTitle = cleanText(spec.sessionTitle, 60)
  const question = cleanText(spec.question, 200)
  const detail = cleanText(spec.detail, 240)
  const questionId = typeof spec.questionId === 'string' ? spec.questionId.trim() : ''
  const options = sanitizeOptionLabels((spec.options ?? []).map(label => ({ label })))
  if (sessionTitle) envelope.sessionTitle = sessionTitle
  if (question) envelope.question = question
  if (detail) envelope.detail = detail
  if (questionId && questionId.length <= 128) envelope.questionId = questionId
  if (options.length > 0) envelope.options = options
  for (const key of Object.keys(envelope)) {
    if (!ALL_ENVELOPE_KEYS.has(key)) delete envelope[key]
  }
  return envelope
}

function buildLiveEnvelope(spec) {
  const envelope = {
    type: LIVE_TYPE,
    v: LIVE_VERSION,
    liveId: spec.liveId,
    category: spec.category,
    sessionId: spec.sessionId,
    titleKey: spec.titleKey,
    state: spec.state,
    progress: spec.progress ?? null,
    args: sanitizeArgs(spec.args),
    ttlMs: spec.ttlMs,
    dedupeKey: spec.dedupeKey,
  }
  for (const key of Object.keys(envelope)) {
    if (!LIVE_KEYS.includes(key)) delete envelope[key]
  }
  return envelope
}

function buildCancelEnvelope(liveId, reason) {
  const envelope = {
    type: CANCEL_TYPE,
    v: LIVE_VERSION,
    liveId,
    reason: safeCode(reason) || 'cancelled',
  }
  for (const key of Object.keys(envelope)) {
    if (!CANCEL_KEYS.includes(key)) delete envelope[key]
  }
  return envelope
}

function createNextOnce(next) {
  let started = false
  let value
  return function nextOnce() {
    if (!started) {
      started = true
      value = Promise.resolve().then(() => (typeof next === 'function' ? next() : undefined))
    }
    return value
  }
}

function questionIntentKind(questions) {
  for (const question of questions) {
    const kind = question?.intent?.kind
    if (kind === 'approval' || kind === 'plan-review') return kind
  }
  return ''
}

function questionActionList(questions) {
  return questionIntentKind(questions) ? ['approve', 'reject'] : ['answer']
}

function optionLabels(question) {
  if (!Array.isArray(question?.options)) return []
  return question.options
    .map(option => (typeof option?.label === 'string' && option.label ? option.label : ''))
    .filter(Boolean)
}

function buildIntentAnswers(questions, action) {
  const answers = []
  for (const question of questions) {
    if (!question || typeof question !== 'object') continue
    const id = typeof question.id === 'string' ? question.id : ''
    if (!id) continue
    const intent = question.intent
    const labels = optionLabels(question)
    let selected = []
    if (action === 'approve') {
      const approve = typeof intent?.approve === 'string' && intent.approve ? intent.approve : (labels[0] ?? '')
      if (approve) selected = [approve]
    } else if (action === 'reject') {
      if (typeof intent?.reject === 'string' && intent.reject) {
        selected = [intent.reject]
      } else {
        const approve = typeof intent?.approve === 'string' ? intent.approve : ''
        const other = labels.find(label => label !== approve)
        const fallback = other ?? labels[0]
        if (fallback) selected = [fallback]
      }
    } else {
      return null
    }
    answers.push({ id, selected })
  }
  return answers.length > 0 ? { answers } : null
}

function sanitizeQuestionAnswers(value) {
  if (!Array.isArray(value) || value.length === 0) return null
  const answers = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const id = typeof item.id === 'string' ? item.id : ''
    if (!id || id.length > 128) return null
    const selected = Array.isArray(item.selected)
      ? item.selected.filter(entry => typeof entry === 'string').slice(0, 50)
      : []
    const answer = { id, selected }
    if (typeof item.custom === 'string' && item.custom) answer.custom = item.custom.slice(0, 4000)
    answers.push(answer)
  }
  return { answers }
}

/**
 * 把 DSH Host 事件转换成只含白名单字段的手机通知，并在 TTL 窗口内按 dedupeKey 去重。
 *
 * 授权/问答回答器会在有手机在线时等待 notify-action；没有手机、超时或异常时调用 next() 交回桌面 answerer。
 */
export function createPocketNotifier(options) {
  const ctx = options?.ctx
  const send = options?.send
  if (!ctx || typeof ctx.on !== 'function') throw new Error('通知桥缺少 DSH 事件订阅能力')
  if (typeof send !== 'function') throw new Error('通知桥缺少控制消息发送能力')

  const ttlMs = positiveInt(options.ttlMs, DEFAULT_TTL_MS)
  const liveTtlMs = positiveInt(options.liveTtlMs, DEFAULT_LIVE_TTL_MS)
  const actionTimeoutMs = positiveInt(options.actionTimeoutMs, DEFAULT_ACTION_TIMEOUT_MS)
  const now = typeof options.now === 'function' ? options.now : Date.now
  const logger = options.logger
  const seen = new Map()
  const pendingActions = new Map()
  const liveStates = new Map()
  const sessionStatus = new Map()
  const sessionTitles = new Map()
  const completionCounts = new Map()
  const subscriptions = []
  let disposed = false

  function warn(error) {
    logger?.warn?.('DSH Pocket notification bridge failed: %s', error?.message || String(error))
  }

  function subscribe(name, handler) {
    const dispose = ctx.on(name, handler)
    if (typeof dispose === 'function') subscriptions.push(dispose)
  }

  function safeCall(handler) {
    return (...args) => {
      try {
        const result = handler(...args)
        if (result && typeof result.then === 'function') result.catch(error => warn(error))
        return result
      } catch (error) {
        warn(error)
      }
    }
  }

  function dispatch(envelope) {
    try {
      const result = send(envelope)
      if (result && typeof result.catch === 'function') {
        result.catch(error => logger?.warn?.('DSH Pocket notification broadcast failed: %s', error?.message || String(error)))
      }
      return result
    } catch (error) {
      warn(error)
      return 0
    }
  }

  function dismissAlert(id) {
    if (typeof id !== 'string' || !id || id.length > 256) return
    dispatch({ type: DISMISS_TYPE, v: DISMISS_VERSION, id })
  }

  async function deliveryOf(result) {
    try {
      const value = result && typeof result.then === 'function' ? await result : result
      if (typeof value === 'number') return value
      return value === false ? 0 : 1
    } catch {
      return 0
    }
  }

  function emitAlert(spec) {
    if (disposed) return null
    const current = now()
    for (const [key, expiresAt] of seen) {
      if (expiresAt <= current) seen.delete(key)
    }
    if (seen.has(spec.dedupeKey)) return null
    const ttl = positiveInt(spec.ttlMs, ttlMs)
    seen.set(spec.dedupeKey, current + ttl)

    const envelope = buildEnvelope({
      id: spec.id ?? nextId(options.idFactory),
      category: spec.category,
      severity: spec.severity,
      sessionId: spec.sessionId,
      titleKey: spec.titleKey,
      args: spec.args,
      actions: spec.actions,
      sessionTitle: spec.sessionTitle,
      question: spec.question,
      detail: spec.detail,
      questionId: spec.questionId,
      options: spec.options,
      ttlMs: ttl,
      dedupeKey: spec.dedupeKey,
    })
    const result = dispatch(envelope)
    return { envelope, result }
  }

  function publishAlert(spec) {
    return emitAlert(spec)?.envelope ?? null
  }

  function headerOf(value) {
    if (!value || typeof value !== 'object') return null
    const header = value.session?.header ?? value.header
    return header && typeof header === 'object' ? header : null
  }

  /** 会话存储服务。未在 inject 里声明的服务直接读 ctx 属性会被 Cordis 抛错，只能走 ctx.get。 */
  function sessionsService() {
    try {
      const fromGetter = ctx.get?.('sessions')
      if (fromGetter) return fromGetter
    } catch { /* 服务尚未就绪时回退到直接属性 */ }
    try {
      return ctx.sessions ?? null
    } catch {
      return null
    }
  }

  function sessionHeaderById(sessionId) {
    try {
      return headerOf(sessionsService()?.get?.(sessionId))
    } catch {
      return null
    }
  }

  function isSubagentTarget(value, sessionId) {
    const header = headerOf(value) ?? sessionHeaderById(sessionId || sessionIdOf(value))
    return header?.origin === 'subagent'
  }

  /** 子智能体的审批归到根会话展示，通知点开后落在用户可见的主会话上。 */
  function rootSessionIdOf(value) {
    const ownId = sessionIdOf(value)
    const header = headerOf(value) ?? sessionHeaderById(ownId)
    if (header?.origin !== 'subagent') return ownId
    let current = typeof header.parentSession === 'string' ? header.parentSession : ''
    let result = ownId
    for (let hop = 0; hop < 8 && current; hop += 1) {
      result = current
      const nextHeader = sessionHeaderById(current)
      if (nextHeader?.origin !== 'subagent') break
      current = typeof nextHeader.parentSession === 'string' ? nextHeader.parentSession : ''
    }
    return result
  }

  function rememberSessionTitle(sessionId, title) {
    const clean = cleanText(title, 60)
    if (!sessionId || !clean) return ''
    sessionTitles.delete(sessionId)
    sessionTitles.set(sessionId, clean)
    while (sessionTitles.size > 512) {
      const oldest = sessionTitles.keys().next().value
      sessionTitles.delete(oldest)
    }
    return clean
  }

  function sessionTitleOf(value, sessionIdOverride) {
    const sid = sessionIdOverride || sessionIdOf(value)
    if (!sid) return ''
    if (sessionTitles.has(sid)) return sessionTitles.get(sid)
    const sessionObj = value?.session && typeof value.session === 'object'
      ? value.session
      : value && typeof value.snapshotEvents === 'function' ? value : null
    const registered = (() => {
      try { return sessionsService()?.get?.(sid) } catch { return null }
    })()
    const events = (() => {
      try {
        const source = registered ?? sessionObj
        return source?.snapshotEvents?.()
      } catch {
        return null
      }
    })()
    if (Array.isArray(events) || (events && typeof events.length === 'number')) {
      for (let i = events.length - 1; i >= Math.max(0, events.length - 200); i -= 1) {
        const event = events[i]
        if (event?.type === 'session/title') {
          const title = cleanText(event.data?.title, 60)
          if (title) return rememberSessionTitle(sid, title)
        }
      }
    }
    return ''
  }

  function approvalSpec(req) {
    const ownSessionId = sessionIdOf(req?.agent)
    const sessionId = rootSessionIdOf(req?.agent) || ownSessionId
    const toolName = safeCode(req?.toolName) || hashPart(req?.toolName)
    const callId = safeCode(req?.callId) || hashPart(req?.callId)
    const sessionTitle = sessionTitleOf(req?.agent, sessionId) || sessionTitleOf(req?.agent, ownSessionId)
    return {
      category: 'approval',
      severity: 'high',
      sessionId,
      titleKey: TITLE_KEYS.approval,
      args: { toolName },
      actions: ['approve', 'reject', 'cancel'],
      sessionTitle,
      dedupeKey: `approval:${sessionId}:${callId}:${toolName}`,
    }
  }

  function questionSpec(request) {
    const sessionId = sessionIdOf(request?.agent)
    const questions = Array.isArray(request?.questions) ? request.questions : []
    const first = questions[0]
    const single = questions.length === 1
    const intent = questions.find(question => question?.intent)?.intent
    const kind = intent?.kind
    const callId = safeCode(request?.wait?.callId)
      || safeCode(intent?.callId)
      || safeCode(request?.timeout?.id)
      || hashPart(request?.timeout?.id || request?.wait?.callId)
    const prefix = kind === 'approval' ? 'cuaApproval' : kind === 'plan-review' ? 'planReview' : 'question'
    const args = {}
    if (kind === 'approval' || kind === 'plan-review') args.reasonCode = kind
    let question = cleanText(first?.question, 180)
    if (question && !single) question = `${question}（共 ${questions.length} 个问题）`
    return {
      category: 'question',
      severity: 'high',
      sessionId,
      titleKey: TITLE_KEYS.question,
      args,
      actions: questionActionList(questions),
      sessionTitle: sessionTitleOf(request?.agent, sessionId),
      question,
      detail: cleanText(first?.detail, 240),
      questionId: single && typeof first?.id === 'string' ? first.id.trim().slice(0, 128) : '',
      options: single && !kind ? sanitizeOptionLabels(first?.options) : [],
      dedupeKey: `${prefix}:${sessionId}:${callId}`,
    }
  }

  /** 多问题批次里单题的通知规格；dedupeKey 含题序，逐题作答不会互相顶掉。 */
  function questionStepSpec(request, question, index, total, callId) {
    const sessionId = sessionIdOf(request?.agent)
    const prompt = cleanText(question?.question, 160)
    return {
      category: 'question',
      severity: 'high',
      sessionId,
      titleKey: TITLE_KEYS.question,
      args: {},
      actions: ['answer'],
      sessionTitle: sessionTitleOf(request?.agent, sessionId),
      question: prompt ? `${prompt}（${index + 1}/${total}）` : `第 ${index + 1}/${total} 个问题`,
      detail: cleanText(question?.detail, 240),
      questionId: typeof question?.id === 'string' ? question.id.trim().slice(0, 128) : '',
      options: sanitizeOptionLabels(question?.options),
      dedupeKey: `question:${sessionId}:${callId}:${index}:${safeCode(question?.id)}`,
    }
  }

  function publishAgentError(payload) {
    const sessionId = sessionIdOf(payload?.agent)
    if (isSubagentTarget(payload?.agent, sessionId)) return
    const reasonCode = safeCode(payload?.error?.code)
    const args = {}
    if (reasonCode) args.reasonCode = reasonCode
    publishAlert({
      category: 'failure',
      severity: 'high',
      sessionId,
      titleKey: TITLE_KEYS.failure,
      args,
      sessionTitle: sessionTitleOf(payload?.agent, sessionId),
      dedupeKey: `agentError:${sessionId}:${numberPart(payload?.turn)}:${numberPart(payload?.step)}`,
    })
  }

  function publishApiError(sessionId, message) {
    const safeSession = safeSessionId(sessionId)
    if (isSubagentTarget(null, safeSession)) return
    publishAlert({
      category: 'failure',
      severity: 'high',
      sessionId: safeSession,
      titleKey: TITLE_KEYS.failure,
      args: {},
      dedupeKey: `apiError:${safeSession}:${hashPart(message)}`,
    })
  }

  function publishTurnEnd(session, event) {
    if (event?.type !== 'turn/end') return
    const reasonCode = safeCode(event?.data?.reason?.kind)
    if (!FAILURE_REASONS.has(reasonCode)) return
    const sessionId = sessionIdOf(session)
    if (isSubagentTarget(session, sessionId)) return
    publishAlert({
      category: 'failure',
      severity: 'high',
      sessionId,
      titleKey: TITLE_KEYS.failure,
      args: { reasonCode },
      sessionTitle: sessionTitleOf(session, sessionId),
      dedupeKey: `turnEnd:${sessionId}:${numberPart(event?.data?.turn)}`,
    })
  }

  function publishScheduleReminder(session, event) {
    if (event?.type !== 'user/message') return
    if (event?.data?.source?.kind !== 'schedule') return
    const content = Array.isArray(event?.data?.content) ? event.data.content : []
    const hasReminder = content.some(block => (
      block?.type === 'text'
      && typeof block.text === 'string'
      && block.text.includes('[SCHEDULE REMINDER')
    ))
    if (!hasReminder) return
    const sessionId = sessionIdOf(session)
    publishAlert({
      category: 'reminder',
      severity: 'high',
      sessionId,
      titleKey: TITLE_KEYS.scheduleReminder,
      args: {},
      dedupeKey: `scheduleReminder:${sessionId}:${numberPart(event?.seq)}`,
    })
  }

  function publishImActivity(activity, change) {
    if (change !== 'end') return
    const status = safeCode(activity?.status)
    if (status !== 'error' && status !== 'cancelled') return
    const sessionId = sessionIdOf(activity?.session)
    publishAlert({
      category: 'failure',
      severity: 'high',
      sessionId,
      titleKey: TITLE_KEYS.imFailed,
      args: {},
      dedupeKey: `imActivity:${sessionId}:${numberPart(activity?.turn)}:${status}`,
    })
  }

  function publishForgeReviewChanged(ref, change) {
    publishAlert({
      category: 'collaboration',
      severity: 'normal',
      sessionId: '',
      titleKey: TITLE_KEYS.forgeReviewChanged,
      args: {},
      dedupeKey: `forgeReview:${digestOf(ref, change)}`,
    })
  }

  function publishGoalChanged(payload) {
    const change = payload?.change
    const operation = change?.operation
    if (operation !== 'complete' && operation !== 'block') return
    const sessionId = sessionIdOf(payload?.agent)
    if (isSubagentTarget(payload?.agent, sessionId)) return
    const goalId = safeCode(change?.ref?.id) || hashPart(change?.ref?.id)
    publishAlert({
      category: 'completion',
      severity: 'normal',
      sessionId,
      titleKey: operation === 'complete' ? TITLE_KEYS.goalCompleted : TITLE_KEYS.goalBlocked,
      args: {},
      sessionTitle: sessionTitleOf(payload?.agent, sessionId),
      dedupeKey: `goal:${goalId}:${numberPart(change?.ref?.revision)}:${operation}`,
    })
  }

  function publishWorktreeCleanup(info) {
    const cleanup = info?.cleanup
    if (cleanup?.status !== 'failed') return
    const sessionId = sessionIdOf(info?.sessionId)
    const pathHash = hashPart(typeof info?.path === 'string' ? info.path : '')
    publishAlert({
      category: 'failure',
      severity: 'normal',
      sessionId,
      titleKey: TITLE_KEYS.worktreeCleanupFailed,
      args: {},
      dedupeKey: `worktree:${sessionId}:${pathHash}:${numberPart(cleanup?.revision)}`,
    })
  }

  function publishPtcStateLost(loss) {
    const owner = loss?.owner
    const sessionId = sessionIdOf(owner)
    const runtime = loss?.runtime
    const runtimeKey = safeCode(runtime?.language) || hashPart(runtime?.language ?? runtime?.name ?? '')
    const ownerKey = sessionId || digestOf(owner)
    publishAlert({
      category: 'failure',
      severity: 'normal',
      sessionId,
      titleKey: TITLE_KEYS.ptcStateLost,
      args: {},
      dedupeKey: `ptc:${ownerKey}:${runtimeKey}`,
    })
  }

  function publishPluginOperation(operation) {
    if (operation?.phase !== 'settled') return
    const application = operation?.application
    if (application !== 'failed' && application !== 'restart-required') return
    const operationId = safeCode(operation?.id) || hashPart(operation?.id)
    const stage = safeCode(operation?.stage) || 'unknown'
    publishAlert({
      category: 'failure',
      severity: 'high',
      sessionId: '',
      titleKey: TITLE_KEYS.pluginInstallFailed,
      args: {},
      dedupeKey: `plugin:${operationId}:${stage}:${application}`,
    })
  }

  function publishAccount(titleKey, name) {
    const window = Math.floor(now() / ttlMs)
    publishAlert({
      category: 'security',
      severity: 'high',
      sessionId: '',
      titleKey,
      args: {},
      dedupeKey: `${name}:${window}`,
    })
  }

  function publishMcpStatus(name, status) {
    const state = safeCode(status?.state)
    if (!MCP_NOTIFY_STATES.has(state)) return
    const serverName = safeCode(name) || hashPart(name)
    const reasonCode = safeCode(status?.reason) || state
    publishAlert({
      category: 'security',
      severity: 'high',
      sessionId: '',
      titleKey: TITLE_KEYS.mcpAuthorization,
      args: { serverName, reasonCode },
      dedupeKey: `mcp:${serverName}:${state}:${reasonCode}`,
    })
  }

  function publishLive(sessionId, titleKey = TITLE_KEYS.running, state = 'running', extra = {}) {
    if (disposed) return null
    const sid = safeSessionId(sessionId)
    const liveId = typeof extra.liveId === 'string' && extra.liveId
      ? extra.liveId
      : sid ? `live_session_${sid}` : ''
    if (!liveId) return null
    const progress = sanitizeProgress(extra.progress)
    const fingerprint = liveFingerprint(state, progress)
    const existing = liveStates.get(liveId)
    if (existing && existing.fingerprint === fingerprint) return null

    const envelope = buildLiveEnvelope({
      liveId,
      category: safeCode(extra.category) || 'live',
      sessionId: sid,
      titleKey,
      state: safeCode(state) || 'running',
      progress,
      args: extra.args,
      ttlMs: positiveInt(extra.ttlMs, liveTtlMs),
      dedupeKey: `live:${liveId}:${state}`,
    })
    liveStates.set(liveId, { sessionId: sid, fingerprint, envelope })
    dispatch(envelope)
    return envelope
  }

  function cancelLiveById(liveId, reason = 'cancelled') {
    if (disposed || typeof liveId !== 'string' || !liveId) return false
    if (!liveStates.has(liveId)) return false
    liveStates.delete(liveId)
    dispatch(buildCancelEnvelope(liveId, reason))
    return true
  }

  function cancelLive(sessionId, reason = 'idle') {
    const sid = safeSessionId(sessionId)
    if (!sid) return 0
    let count = 0
    for (const [liveId, record] of [...liveStates]) {
      if (record.sessionId !== sid) continue
      liveStates.delete(liveId)
      dispatch(buildCancelEnvelope(liveId, reason))
      count += 1
    }
    return count
  }

  /**
   * 已经在跑但此刻没有新状态事件的会话不会进入 liveStates，重连后就会漏掉。
   * 直接按会话控制器的最新状态补一份运行中记录，再回补已记录的实时状态与待处理审批。
   */
  async function snapshotRunningStates() {
    let agents
    let controller
    try { agents = ctx.get?.('agents') } catch { agents = undefined }
    try { controller = ctx.get?.('sessionController') } catch { controller = undefined }
    if (!agents || typeof agents.list !== 'function' || !controller || typeof controller.state !== 'function') return 0
    let list
    try { list = agents.list() } catch { return 0 }
    if (!Array.isArray(list)) return 0
    let count = 0
    for (const agent of list) {
      if (disposed) break
      const sid = sessionIdOf(agent)
      if (!sid || isSubagentTarget(agent, sid)) continue
      if (liveStates.has(`live_session_${sid}`)) continue
      let state
      try {
        state = await controller.state({ sessionId: sid }, new AbortController().signal)
      } catch {
        continue
      }
      if (disposed || !state || state.running !== true) continue
      sessionStatus.set(sid, 'running')
      if (publishLive(sid, TITLE_KEYS.running, 'running')) count += 1
    }
    return count
  }

  /** 新连接接入时补发当前实时状态与仍待处理的审批/问答，避免重连后通知栏空白。 */
  async function republishState() {
    if (disposed) return 0
    let count = 0
    for (const record of liveStates.values()) {
      if (!record.envelope) continue
      dispatch(record.envelope)
      count += 1
    }
    for (const record of pendingActions.values()) {
      if (!record.envelope) continue
      dispatch(record.envelope)
      count += 1
    }
    count += await snapshotRunningStates()
    return count
  }

  function restoreLiveAfterInput(sessionId) {
    if (sessionStatus.get(sessionId) === 'running') {
      publishLive(sessionId, TITLE_KEYS.running, 'running')
    } else {
      cancelLive(sessionId, 'resolved')
    }
  }

  async function evaluateCompletion(sessionId) {
    if (isSubagentTarget(null, sessionId)) return
    let state
    try {
      const controller = ctx.get?.('sessionController')
      if (!controller || typeof controller.state !== 'function') return
      const signal = new AbortController().signal
      state = await controller.state({ sessionId }, signal)
    } catch {
      return
    }
    if (disposed || !state || typeof state !== 'object') return
    if (state.running === true) return
    if (!Array.isArray(state.pendingInput)) return
    if (state.pendingInput.length > 0) return
    if (sessionStatus.get(sessionId) !== 'idle') return

    let cursorPart
    if (Number.isSafeInteger(state.cursor)) cursorPart = String(state.cursor)
    else {
      cursorPart = String(completionCounts.get(sessionId) ?? 0)
      completionCounts.set(sessionId, (completionCounts.get(sessionId) ?? 0) + 1)
    }
    emitAlert({
      category: 'completion',
      severity: 'normal',
      sessionId,
      titleKey: TITLE_KEYS.completion,
      args: {},
      sessionTitle: sessionTitleOf(null, sessionId),
      ttlMs: COMPLETION_TTL_MS,
      dedupeKey: `completion:${sessionId}:${cursorPart}`,
    })
  }

  function onStatus(sessionId, state) {
    const sid = safeSessionId(sessionId)
    if (!sid) return undefined
    if (state === 'running') {
      sessionStatus.set(sid, 'running')
      publishLive(sid, TITLE_KEYS.running, 'running')
      return undefined
    }
    if (state !== 'idle') return undefined
    const previous = sessionStatus.get(sid)
    sessionStatus.set(sid, 'idle')
    cancelLive(sid, 'idle')
    if (isSubagentTarget(null, sid)) return undefined
    if (previous === 'running') return evaluateCompletion(sid)
    return undefined
  }

  function onAgentStatus(payload) {
    const sessionId = sessionIdOf(payload?.agent)
    if (!sessionId) return undefined
    if (isSubagentTarget(payload?.agent, sessionId)) return undefined
    if (payload?.status === 'running') return onStatus(sessionId, 'running')
    if (payload?.status === 'idle') return onStatus(sessionId, 'idle')
    if (payload?.status === 'error') markTerminal(sessionId)
    return undefined
  }

  function onApiSessionStatus(sessionId, running) {
    if (isSubagentTarget(null, sessionId)) return undefined
    return onStatus(sessionId, running ? 'running' : 'idle')
  }

  function markTerminal(sessionId) {
    const sid = safeSessionId(sessionId)
    if (!sid) return
    sessionStatus.set(sid, 'idle')
    cancelLive(sid, 'error')
  }

  function handleWorkflowPhase(info, title) {
    const runId = safeCode(info?.id)
    if (!runId) return
    const phases = Array.isArray(info?.meta?.phases) ? info.meta.phases : []
    let current = 0
    if (typeof title === 'string') {
      const index = phases.findIndex(phase => phase && phase.title === title)
      if (index >= 0) current = index + 1
    }
    publishLive('', TITLE_KEYS.workflowRunning, 'running', {
      liveId: `live_workflow_${runId}`,
      category: 'progress',
      progress: phases.length > 0 ? { current, total: phases.length } : null,
    })
  }

  function handleWorkflowEnd(info, result) {
    const runId = safeCode(info?.id)
    if (!runId) return
    const reason = safeCode(result?.stopReason) || 'completed'
    cancelLiveById(`live_workflow_${runId}`, reason)
  }

  function createActionWaiter(eventId, sessionId, kind) {
    let resolve
    const promise = new Promise(settle => { resolve = settle })
    const record = {
      eventId,
      sessionId,
      kind,
      resolve,
      timer: null,
      expiresAt: now() + actionTimeoutMs,
      signal: null,
      onAbort: null,
      envelope: null,
    }
    record.timer = setTimeout(() => {
      if (pendingActions.get(eventId) !== record) return
      cleanupRecord(record)
      dismissAlert(eventId)
      resolve(null)
    }, actionTimeoutMs)
    pendingActions.set(eventId, record)
    return { record, promise }
  }

  function cleanupRecord(record) {
    if (pendingActions.get(record.eventId) === record) pendingActions.delete(record.eventId)
    clearTimeout(record.timer)
    if (record.signal && record.onAbort) {
      try { record.signal.removeEventListener('abort', record.onAbort) } catch { /* 信号源已释放 */ }
    }
    record.onAbort = null
  }

  function bindAbortSignal(record, signal) {
    if (!signal || typeof signal.addEventListener !== 'function') return
    record.signal = signal
    record.onAbort = () => {
      if (pendingActions.get(record.eventId) !== record) return
      cleanupRecord(record)
      dismissAlert(record.eventId)
      record.resolve(ABORTED_VALUE)
    }
    if (signal.aborted) record.onAbort()
    else signal.addEventListener('abort', record.onAbort, { once: true })
  }

  function discardActionWaiter(record) {
    cleanupRecord(record)
    record.resolve(null)
  }

  function acceptApprovalAction(record, message) {
    const action = message.action
    if (typeof action !== 'string' || !Object.hasOwn(APPROVAL_OUTCOMES, action)) return null
    const outcome = APPROVAL_OUTCOMES[action]
    return { value: outcome, outcome }
  }

  function acceptQuestionAction(record, message) {
    const questions = record.questions ?? []
    const hasIntent = questionIntentKind(questions) !== ''
    if (hasIntent) {
      if (message.action !== 'approve' && message.action !== 'reject') return null
      const value = buildIntentAnswers(questions, message.action)
      return value ? { value, outcome: 'answered' } : null
    }
    if (message.action !== 'answer') return null
    const value = sanitizeQuestionAnswers(message.answers)
    return value ? { value, outcome: 'answered' } : null
  }

  function handleAction(message) {
    let data = message
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data)
      } catch {
        data = null
      }
    }
    const eventId = data && typeof data === 'object' && typeof data.eventId === 'string' ? data.eventId : ''
    const result = { type: 'notify-action-result', v: 1, eventId, accepted: false }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return result
    if (data.type !== 'notify-action') return result
    if (data.v !== undefined && data.v !== 1) return result
    for (const key of Object.keys(data)) {
      if (!ACTION_INPUT_KEYS.has(key)) return result
    }
    if (!eventId || typeof data.action !== 'string' || !data.action) return result
    if (typeof data.sessionId !== 'string' || !data.sessionId) return result

    const record = pendingActions.get(eventId)
    if (!record) return result
    if (record.expiresAt <= now()) {
      discardActionWaiter(record)
      return result
    }
    if (record.sessionId !== data.sessionId) return result

    const accepted = record.kind === 'question'
      ? acceptQuestionAction(record, data)
      : acceptApprovalAction(record, data)
    if (!accepted) return result

    cleanupRecord(record)
    record.resolve(accepted)
    dismissAlert(record.eventId)
    return { type: 'notify-action-result', v: 1, eventId, accepted: true, outcome: accepted.outcome }
  }

  async function answerApproval(req, next) {
    const nextOnce = createNextOnce(next)
    try {
      const spec = approvalSpec(req)
      const sessionId = spec.sessionId
      const emitted = emitAlert(spec)
      if (!emitted) return await nextOnce()
      const waiter = createActionWaiter(emitted.envelope.id, sessionId, 'approval')
      waiter.record.envelope = emitted.envelope
      const delivered = await deliveryOf(emitted.result)
      bindAbortSignal(waiter.record, req?.signal)
      if (delivered <= 0 || waiter.record.signal?.aborted) {
        discardActionWaiter(waiter.record)
        return await nextOnce()
      }
      publishLive(sessionId, TITLE_KEYS.waitingApproval, 'waiting_approval')
      const accepted = await waiter.promise
      cleanupRecord(waiter.record)
      restoreLiveAfterInput(sessionId)
      if (!accepted || accepted === ABORTED_VALUE) return await nextOnce()
      return accepted.value
    } catch (error) {
      warn(error)
      return await nextOnce()
    }
  }

  /** 多问题批次逐题弹通知，收齐所有回答后一次性交回桌面 answerer。 */
  async function answerQuestionBatch(request, nextOnce, sessionId, questions) {
    const callId = safeCode(request?.wait?.callId)
      || safeCode(request?.timeout?.id)
      || hashPart(request?.timeout?.id || request?.wait?.callId)
    const answers = []
    let waitingLive = false
    for (let index = 0; index < questions.length; index += 1) {
      const question = questions[index]
      const qid = typeof question?.id === 'string' ? question.id.trim().slice(0, 128) : ''
      if (!qid) {
        if (waitingLive) restoreLiveAfterInput(sessionId)
        return await nextOnce()
      }
      const emitted = emitAlert(questionStepSpec(request, question, index, questions.length, callId))
      if (!emitted) {
        if (waitingLive) restoreLiveAfterInput(sessionId)
        return await nextOnce()
      }
      const waiter = createActionWaiter(emitted.envelope.id, sessionId, 'question')
      waiter.record.questions = [question]
      waiter.record.envelope = emitted.envelope
      const delivered = await deliveryOf(emitted.result)
      bindAbortSignal(waiter.record, request?.signal)
      if (delivered <= 0 || waiter.record.signal?.aborted) {
        discardActionWaiter(waiter.record)
        if (waitingLive) restoreLiveAfterInput(sessionId)
        return await nextOnce()
      }
      if (!waitingLive) {
        publishLive(sessionId, TITLE_KEYS.waitingQuestion, 'waiting_question')
        waitingLive = true
      }
      const accepted = await waiter.promise
      cleanupRecord(waiter.record)
      const answer = accepted && accepted !== ABORTED_VALUE ? accepted.value?.answers?.[0] : null
      if (!answer) {
        if (waitingLive) restoreLiveAfterInput(sessionId)
        return await nextOnce()
      }
      answers.push(answer)
    }
    restoreLiveAfterInput(sessionId)
    return { answers }
  }

  async function answerQuestion(request, next) {
    const nextOnce = createNextOnce(next)
    try {
      const sessionId = sessionIdOf(request?.agent)
      const questions = Array.isArray(request?.questions) ? request.questions : []
      if (!questionIntentKind(questions) && questions.length > 1) {
        return await answerQuestionBatch(request, nextOnce, sessionId, questions)
      }
      const spec = questionSpec(request)
      const emitted = emitAlert(spec)
      if (!emitted) return await nextOnce()
      const waiter = createActionWaiter(emitted.envelope.id, sessionId, 'question')
      waiter.record.questions = questions
      waiter.record.envelope = emitted.envelope
      const delivered = await deliveryOf(emitted.result)
      bindAbortSignal(waiter.record, request?.signal)
      if (delivered <= 0 || waiter.record.signal?.aborted) {
        discardActionWaiter(waiter.record)
        return await nextOnce()
      }
      publishLive(sessionId, TITLE_KEYS.waitingQuestion, 'waiting_question')
      const accepted = await waiter.promise
      cleanupRecord(waiter.record)
      restoreLiveAfterInput(sessionId)
      if (!accepted || accepted === ABORTED_VALUE) return await nextOnce()
      return accepted.value
    } catch (error) {
      warn(error)
      return await nextOnce()
    }
  }

  subscribe('approval/request', (req, next) => answerApproval(req, next))
  subscribe('user-questions/request', (request, next) => answerQuestion(request, next))
  subscribe('agent/status', safeCall(payload => onAgentStatus(payload)))
  subscribe('api-session/status', safeCall((sessionId, running) => onApiSessionStatus(sessionId, running)))
  subscribe('agent/error', safeCall(payload => {
    publishAgentError(payload)
    markTerminal(sessionIdOf(payload?.agent))
  }))
  subscribe('api-session/error', safeCall((sessionId, message) => {
    publishApiError(sessionId, message)
    markTerminal(sessionId)
  }))
  subscribe('session/event', safeCall((session, event) => {
    if (event?.type === 'session/title') rememberSessionTitle(sessionIdOf(session), event?.data?.title)
    publishTurnEnd(session, event)
    publishScheduleReminder(session, event)
  }))
  subscribe('deepseek-account/model-sign-in-required', safeCall(() => {
    publishAccount(TITLE_KEYS.signInRequired, 'account:sign-in-required')
  }))
  subscribe('deepseek-account/session-expired', safeCall(() => {
    publishAccount(TITLE_KEYS.accountExpired, 'account:session-expired')
  }))
  subscribe('mcp-manager/status', safeCall((name, status) => publishMcpStatus(name, status)))
  subscribe('workflow/phase', safeCall((info, title) => handleWorkflowPhase(info, title)))
  subscribe('workflow/end', safeCall((info, result) => handleWorkflowEnd(info, result)))
  subscribe('im/activity', safeCall((activity, change) => publishImActivity(activity, change)))
  subscribe('forge/review-changed', safeCall((ref, change) => publishForgeReviewChanged(ref, change)))
  subscribe('goal/changed', safeCall(payload => publishGoalChanged(payload)))
  subscribe('worktree/cleanup', safeCall(info => publishWorktreeCleanup(info)))
  subscribe('ptc-runtime/state-lost', safeCall(loss => publishPtcStateLost(loss)))
  subscribe('plugin-manager/operation', safeCall(operation => publishPluginOperation(operation)))

  return {
    dispose() {
      if (disposed) return
      disposed = true
      for (const dispose of subscriptions.splice(0)) {
        try { dispose() } catch { /* 订阅已随上下文销毁 */ }
      }
      for (const record of [...pendingActions.values()]) {
        cleanupRecord(record)
        record.resolve(null)
      }
      pendingActions.clear()
      liveStates.clear()
      sessionStatus.clear()
      sessionTitles.clear()
      completionCounts.clear()
      seen.clear()
    },
    handleAction,
    republishState,
    publishLive,
    cancelLive,
    get pendingActionCount() { return pendingActions.size },
  }
}
