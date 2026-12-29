import { execFile } from 'node:child_process'
import path from 'node:path'

const ENUMERATE_TIMEOUT_MS = 4000
const ENUMERATE_MAX_BUFFER = 4 * 1024 * 1024

function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { windowsHide: true, timeout: ENUMERATE_TIMEOUT_MS, maxBuffer: ENUMERATE_MAX_BUFFER },
      (error, stdout) => {
        if (error) reject(error)
        else resolve(stdout)
      },
    )
  })
}

/** 比较两个可执行文件路径时忽略大小写和分隔符差异。 */
function sameExecutable(left, right) {
  if (!left || !right) return false
  const normalize = value => {
    const text = String(value).trim().toLowerCase()
    return process.platform === 'win32' ? text.replace(/\//g, '\\') : text
  }
  return normalize(left) === normalize(right)
}

/** 进程是否存在；权限不足视为存在。 */
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/**
 * 从同名 sidecar 进程列表中挑出需要结束的残留实例。
 *
 * 只处理与本插件同一可执行文件的进程；父进程已退出，或父进程正是当前 DSH 进程
 * （上一次运行未清理干净）时才判定为残留。父进程仍存活的同名进程属于另一处 DSH，
 * 必须保留，避免误杀并行运行的实例。
 */
export function classifyStaleSidecars(rows, { ownPid, ownExecutable, isAlive = isProcessAlive }) {
  const stale = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const pid = row?.pid
    if (!Number.isInteger(pid) || pid <= 0 || pid === ownPid) continue
    if (row.executable && ownExecutable && !sameExecutable(row.executable, ownExecutable)) continue
    const ppid = row?.ppid
    const parentAlive = Number.isInteger(ppid) && ppid > 0 && isAlive(ppid)
    if (ppid === ownPid || !parentAlive) stale.push(pid)
  }
  return stale
}

async function listWindowsSidecars(executablePath) {
  const filter = String(path.basename(executablePath)).replace(/'/g, "''")
  const script = [
    `$items = @(Get-CimInstance Win32_Process -Filter "Name='${filter}'" | Select-Object ProcessId,ParentProcessId,ExecutablePath)`,
    'ConvertTo-Json -InputObject $items -Compress',
  ].join('; ')
  const stdout = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])
  const text = stdout.trim()
  if (!text) return []
  const parsed = JSON.parse(text)
  const list = Array.isArray(parsed) ? parsed : [parsed]
  return list.filter(Boolean).map(item => ({
    pid: Number(item.ProcessId),
    ppid: Number(item.ParentProcessId),
    executable: typeof item.ExecutablePath === 'string' ? item.ExecutablePath : null,
  }))
}

async function listPosixSidecars(executablePath) {
  const name = path.basename(executablePath)
  const stdout = await run('ps', ['-Ao', 'pid=,ppid=,command='])
  const rows = []
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!match || !match[3].includes(name)) continue
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), executable: executablePath })
  }
  return rows
}

/**
 * 结束上一次 DSH 运行遗留的 sidecar 进程。
 *
 * 这类进程仍以同一端点身份连着 Relay，却指向已经关闭的回环桥，会让手机在鉴权后
 * 立刻被断开。启动新 sidecar 前清理掉它们即可恢复。扫描或结束失败都不阻断启动。
 */
export async function reapStaleSidecars({ executablePath, ownPid = process.pid, logger } = {}) {
  if (!executablePath) return 0
  let rows = []
  try {
    rows = process.platform === 'win32'
      ? await listWindowsSidecars(executablePath)
      : await listPosixSidecars(executablePath)
  } catch (error) {
    logger?.warn?.('DSH Pocket Relay stale sidecar scan failed: %s', error?.message || String(error))
    return 0
  }
  const stale = classifyStaleSidecars(rows, { ownPid, ownExecutable: executablePath })
  let count = 0
  for (const pid of stale) {
    try {
      process.kill(pid)
      count += 1
      logger?.warn?.('DSH Pocket Relay terminated stale sidecar pid=%d', pid)
    } catch (error) {
      logger?.warn?.('DSH Pocket Relay could not terminate stale sidecar pid=%d: %s', pid, error?.message || String(error))
    }
  }
  return count
}
