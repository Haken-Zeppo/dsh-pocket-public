import fs from 'node:fs'
import path from 'node:path'
import util from 'node:util'

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
const DEFAULT_KEEP = 2

/**
 * 追加写入的滚动诊断日志文件：当前文件超过 maxBytes 时轮转为 .1，最多保留 keep 份。
 * 任何写入失败都被吞掉，诊断日志不能影响隧道本身。
 */
export function createDiagLog({
  filePath,
  maxBytes = DEFAULT_MAX_BYTES,
  keep = DEFAULT_KEEP,
  now = () => new Date(),
} = {}) {
  const target = typeof filePath === 'string' && filePath.trim() ? filePath.trim() : ''
  if (target) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true })
    } catch {
      // 目录创建失败时留给写入阶段再试一次。
    }
  }

  function sizeOf(file) {
    try {
      return fs.statSync(file).size
    } catch {
      return 0
    }
  }

  function rotateIfNeeded() {
    if (!target || sizeOf(target) < maxBytes) return
    try {
      for (let index = keep - 1; index >= 1; index -= 1) {
        const from = `${target}.${index}`
        if (fs.existsSync(from)) fs.renameSync(from, `${target}.${index + 1}`)
      }
      fs.renameSync(target, `${target}.1`)
    } catch {
      // 轮转失败时继续向当前文件追加，优先保证不丢日志。
    }
  }

  return {
    /** 实际写入的日志文件路径；未配置时为空串。 */
    get filePath() {
      return target
    },
    /** 写一行：`<ISO 时间> <LEVEL> <message>`。message 可以是已格式化的整段文本。 */
    write(level, message) {
      if (!target) return
      const stamp = now().toISOString()
      const line = `${stamp} ${String(level).toUpperCase()} ${String(message)}`
      try {
        rotateIfNeeded()
        fs.appendFileSync(target, `${line}\n`)
      } catch {
        // 诊断日志写失败不阻断主流程。
      }
    },
  }
}

/**
 * 包一层 logger：每条记录先按 printf 风格格式化写进诊断文件，再原样转给底层 logger。
 * 已有的日志调用不用改，就能同时落盘并保留原有的控制台输出。
 */
export function createFileLogger({ baseLogger, diag } = {}) {
  function record(level, args) {
    let text
    try {
      text = util.format(...args)
    } catch {
      text = args.map(value => String(value)).join(' ')
    }
    diag?.write?.(level, text)
    const forward = baseLogger?.[level]
    if (typeof forward === 'function') {
      try {
        forward.apply(baseLogger, args)
      } catch {
        // 底层 logger 抛错不影响诊断记录。
      }
    }
  }

  return {
    info: (...args) => record('info', args),
    warn: (...args) => record('warn', args),
    error: (...args) => record('error', args),
    debug: (...args) => record('debug', args),
    log: (...args) => record('info', args),
  }
}
