import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const VERSION = 1
const TYPE_OPEN = 1
const TYPE_OPEN_ACK = 2
const TYPE_DATA = 3
const TYPE_CLOSE = 4
const TYPE_ERROR = 5
const TYPE_LOCAL_EOF = 6
const HEADER_BYTES = 6
const FLAG_COMPRESSED = 0x80
const COMPRESS_MIN_BYTES = 512
const COMPRESS_MAX_BYTES = 1024 * 1024
const MAX_STREAMS = 256
const FILE_CHUNK_MAGIC = 0xF7
const FILE_HEADER_MAX_BYTES = 4096
const FILE_CHUNK_MAX_BYTES = 256 * 1024
const FILE_TASK_LIMIT = 64
const FILE_BUDGET_LIMIT = 128
const DRIVE_PROBE_TIMEOUT_MS = 400
const SERVICE_DSH = 'dsh'
const SERVICE_MAGPIE = 'magpie'

/** 文件路径只接受相对根目录的 Unix 或 Windows 分隔符。 */
function splitRelativePath(value) {
  const raw = typeof value === 'string' ? value : ''
  if (raw === '') return []
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw fileError('路径包含非法字符')
  if (/^[A-Za-z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) {
    throw fileError('路径必须相对于文件根目录')
  }
  const segments = []
  for (const segment of raw.split(/[\\/]+/)) {
    if (!segment || segment === '.') continue
    if (segment === '..') throw fileError('路径不能包含 ..')
    if (segment.includes(':')) throw fileError('路径包含非法字符')
    segments.push(segment)
  }
  return segments
}

/** 允许访问全部目录时，请求路径必须是绝对路径（含 Windows 盘符与 UNC）。 */
function parseAbsolutePath(value) {
  const raw = typeof value === 'string' ? value : ''
  if (raw === '') throw fileError('路径不能为空')
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw fileError('路径包含非法字符')
  const windowsAbsolute = /^[A-Za-z]:[\\/]/.test(raw) || /^\\\\[^\\]+\\[^\\]+/.test(raw)
  if (!path.isAbsolute(raw) && !windowsAbsolute) throw fileError('路径必须是绝对路径')
  return path.normalize(raw)
}

/** 上传文件名不能横跨目录或伪装成绝对路径。 */
function splitFileName(value) {
  const name = typeof value === 'string' ? value : ''
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name) || /[\u0000-\u001f\u007f:]/.test(name)) {
    throw fileError('文件名不合法')
  }
  return name
}

/** 用 realpath 后的路径判断目标是否仍在根目录内。 */
function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function parseId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value)) return value
  return null
}

function taskKey(id) {
  return `${typeof id}:${String(id)}`
}

function fileError(message) {
  return Object.assign(new Error(message), { safe: true })
}

function safeErrorMessage(error) {
  if (error?.safe && typeof error.message === 'string' && error.message.length <= 160) return error.message
  switch (error?.code) {
    case 'ENOENT': return '文件或目录不存在'
    case 'EACCES':
    case 'EPERM': return '没有访问权限'
    case 'ENOTDIR': return '路径不是目录'
    case 'EISDIR': return '目标是目录'
    case 'EEXIST': return '目标文件已存在'
    case 'ENOSPC': return '磁盘空间不足'
    default: return '文件操作失败'
  }
}

function safeRelativeEcho(value) {
  try {
    return splitRelativePath(value).join('/')
  } catch {
    return ''
  }
}

/**
 * 单个盘符探测带超时：断开的网络盘或空光驱会让 stat 挂很久，不能拖住整次列表。
 * @param drive - 形如 `D:\` 的根路径。
 * @returns 该盘符当前是否可读目录。
 */
async function probeDrive(drive) {
  let timer
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(false), DRIVE_PROBE_TIMEOUT_MS)
    timer.unref?.()
  })
  const probe = fsp.stat(drive).then(
    stat => stat.isDirectory(),
    () => false,
  )
  try {
    return await Promise.race([probe, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** 可切换的根：Windows 列出存在的盘符，其他平台只有文件系统根。 */
export async function workspaceRoots() {
  if (process.platform !== 'win32') return [{ name: '/', path: '/' }]
  const letters = []
  for (let code = 'A'.charCodeAt(0); code <= 'Z'.charCodeAt(0); code += 1) {
    letters.push(String.fromCharCode(code))
  }
  const present = await Promise.all(letters.map(letter => probeDrive(`${letter}:\\`)))
  return letters
    .filter((letter, index) => present[index])
    .map(letter => ({ name: `${letter}:`, path: `${letter}:\\` }))
}

/** 文件块：0xF7、4 字节大端 header 长度、JSON header、原始数据。 */
function encodeFileChunk(id, offset, data) {
  const header = Buffer.from(JSON.stringify({ id, offset }), 'utf8')
  const packet = Buffer.allocUnsafe(5 + header.length + data.length)
  packet.writeUInt8(FILE_CHUNK_MAGIC, 0)
  packet.writeUInt32BE(header.length, 1)
  header.copy(packet, 5)
  data.copy(packet, 5 + header.length)
  return packet
}

function decodeFileChunk(data) {
  if (!Buffer.isBuffer(data) || data.length < 5) return null
  const headerLength = data.readUInt32BE(1)
  if (headerLength === 0 || headerLength > FILE_HEADER_MAX_BYTES) return null
  const payloadStart = 5 + headerLength
  if (data.length < payloadStart) return null
  let header
  try {
    header = JSON.parse(data.subarray(5, payloadStart).toString('utf8'))
  } catch {
    return null
  }
  if (!header || typeof header !== 'object' || Array.isArray(header)) return null
  const id = parseId(header.id)
  if (id === null || !Number.isSafeInteger(header.offset) || header.offset < 0) return null
  const payload = data.subarray(payloadStart)
  if (payload.length > FILE_CHUNK_MAX_BYTES) return null
  return { id, key: taskKey(id), offset: header.offset, payload }
}

function maybeCompress(payload) {
  if (payload.length < COMPRESS_MIN_BYTES || payload.length > COMPRESS_MAX_BYTES) {
    return { payload, compressed: false }
  }
  if ((payload[0] & 0xff) === FILE_CHUNK_MAGIC) return { payload, compressed: false }
  const compressed = zlib.gzipSync(payload)
  return compressed.length < payload.length * 0.9 ? { payload: compressed, compressed: true } : { payload, compressed: false }
}

function encodeFrame(streamId, type, payload = Buffer.alloc(0), compressed = false) {
  const header = Buffer.alloc(HEADER_BYTES)
  header.writeUInt8(VERSION, 0)
  header.writeUInt32BE(streamId, 1)
  header.writeUInt8(compressed ? type | FLAG_COMPRESSED : type, 5)
  return Buffer.concat([header, payload])
}

function decodeFrame(data) {
  if (!Buffer.isBuffer(data) || data.length < HEADER_BYTES || data.readUInt8(0) !== VERSION) return null
  const rawType = data.readUInt8(5)
  const compressed = (rawType & FLAG_COMPRESSED) !== 0
  let payload = data.subarray(HEADER_BYTES)
  if (compressed) {
    try {
      payload = zlib.gunzipSync(payload)
    } catch {
      return null
    }
  }
  return {
    streamId: data.readUInt32BE(1),
    type: rawType & 0x7f,
    payload,
  }
}

/** TYPE_OPEN 的短载荷沿用旧 DSH Web；三字节载荷按 service 选路，端口提示不参与选路。 */
function parseOpenService(payload) {
  if (!payload || payload.length === 0 || payload.length === 2) return SERVICE_DSH
  if (payload.length < 3) return null
  const serviceId = payload[0] & 0xff
  if (serviceId === 0) return SERVICE_DSH
  if (serviceId === 1) return SERVICE_MAGPIE
  return null
}

/**
 * 为每条 DSH Pocket Relay 桥连接创建独立的 DSH 流与文件任务命名空间。
 *
 * 这里就是普通 DSH 帧协议的服务端；鉴权与传输由 Rust sidecar 在连接到达这里前完成。
 */
export function createBridgeSessionBroker(options) {
  if (typeof options?.getTarget !== 'function' || typeof options?.getFileRoot !== 'function') {
    throw new Error('DSH Pocket Relay 会话缺少目标端口或文件根目录')
  }
  const sessions = new Set()
  const fileBudget = { active: 0, limit: FILE_BUDGET_LIMIT }

  function accept(conn) {
    const streams = new Map()
    const files = new Map()
    let compressEnabled = false
    // 权限随时可在配置中心切换，每条请求都按当前配置重新判断。
    const allowAll = () => Boolean(options.getAllowAllDirectories?.(conn.peerId))

    function sendText(payload) {
      if (conn.open) conn.sendText(JSON.stringify(payload))
    }

    function sendTransferError(id, error) {
      sendText({ type: 'file-transfer-error', id, message: safeErrorMessage(error) })
    }

    function sendFrame(streamId, type, payload = Buffer.alloc(0)) {
      if (!conn.open) return
      const out = compressEnabled && type === TYPE_DATA
        ? maybeCompress(payload)
        : { payload, compressed: false }
      conn.sendBinary(encodeFrame(streamId, type, out.payload, out.compressed))
    }

    function detachTask(task) {
      if (task.closed) return false
      task.closed = true
      if (files.get(task.key) === task) files.delete(task.key)
      fileBudget.active = Math.max(0, fileBudget.active - 1)
      return true
    }

    async function releaseTask(task, removeTemp) {
      try {
        await task.handle.close()
      } catch {
        // 文件描述符可能已随连接一起关闭。
      }
      if (removeTemp && task.tempPath) {
        try {
          await fsp.unlink(task.tempPath)
        } catch {
          // 临时文件可能已被清理。
        }
      }
    }

    async function fileRootReal() {
      return fsp.realpath(await options.getFileRoot())
    }

    async function resolveInside(root, segments) {
      const candidate = path.resolve(root, ...segments)
      if (!isInside(root, candidate)) throw fileError('路径超出文件根目录')
      const real = await fsp.realpath(candidate)
      if (!isInside(root, real)) throw fileError('路径超出文件根目录')
      return { candidate, real }
    }

    async function resolveAbsolute(value) {
      const candidate = parseAbsolutePath(value)
      return { candidate, real: await fsp.realpath(candidate) }
    }

    async function handleAllowAllFileList(id, requested) {
      const home = os.homedir()
      try {
        const roots = await workspaceRoots()
        if (requested === '') {
          sendText({
            type: 'file-list-result',
            id,
            path: await fsp.realpath(home),
            parent: null,
            roots,
            home,
            allowAll: true,
            entries: roots.map(root => ({
              name: root.name,
              path: root.path,
              isDir: true,
              size: 0,
              mtime: 0,
            })),
          })
          return
        }
        const { real } = await resolveAbsolute(requested)
        const stat = await fsp.stat(real)
        if (!stat.isDirectory()) throw fileError('路径不是目录')
        const dirents = await fsp.readdir(real, { withFileTypes: true })
        const entries = []
        for (const dirent of dirents) {
          try {
            const child = path.join(real, dirent.name)
            const childStat = await fsp.stat(child)
            if (!childStat.isFile() && !childStat.isDirectory()) continue
            entries.push({
              name: dirent.name,
              path: child,
              isDir: childStat.isDirectory(),
              size: childStat.isDirectory() ? 0 : childStat.size,
              mtime: childStat.mtime.toISOString(),
            })
          } catch {
            // 跳过无权限或悬空的条目。
          }
        }
        entries.sort((left, right) => {
          if (left.isDir !== right.isDir) return left.isDir ? -1 : 1
          return left.name < right.name ? -1 : (left.name > right.name ? 1 : 0)
        })
        const parent = path.dirname(real)
        sendText({
          type: 'file-list-result',
          id,
          path: real,
          parent: parent === real ? null : parent,
          roots,
          home,
          allowAll: true,
          entries,
        })
      } catch (error) {
        sendText({
          type: 'file-list-result',
          id,
          path: typeof requested === 'string' ? requested : '',
          parent: null,
          roots: await workspaceRoots().catch(() => []),
          home,
          allowAll: true,
          entries: [],
          error: safeErrorMessage(error),
        })
      }
    }

    async function handleFileList(data) {
      const id = parseId(data.id)
      if (id === null) return
      const requested = typeof data.path === 'string' ? data.path : ''
      if (allowAll()) {
        await handleAllowAllFileList(id, requested)
        return
      }
      let relative = ''
      try {
        const segments = splitRelativePath(requested)
        relative = segments.join('/')
        const root = await fileRootReal()
        const { real } = await resolveInside(root, segments)
        const stat = await fsp.stat(real)
        if (!stat.isDirectory()) throw fileError('路径不是目录')
        const dirents = await fsp.readdir(real, { withFileTypes: true })
        const entries = []
        for (const dirent of dirents) {
          try {
            const resolved = await resolveInside(root, [...segments, dirent.name])
            const entryStat = await fsp.stat(resolved.real)
            if (!entryStat.isFile() && !entryStat.isDirectory()) continue
            entries.push({
              name: dirent.name,
              path: [...segments, dirent.name].join('/'),
              isDir: entryStat.isDirectory(),
              size: entryStat.isDirectory() ? 0 : entryStat.size,
              mtime: entryStat.mtime.toISOString(),
            })
          } catch {
            // 跳过无权限或指向根目录之外的条目，避免泄露根目录之外的内容。
          }
        }
        entries.sort((left, right) => {
          if (left.isDir !== right.isDir) return left.isDir ? -1 : 1
          return left.name < right.name ? -1 : (left.name > right.name ? 1 : 0)
        })
        sendText({ type: 'file-list-result', id, path: relative, entries })
      } catch (error) {
        sendText({ type: 'file-list-result', id, path: safeRelativeEcho(requested), entries: [], error: safeErrorMessage(error) })
      }
    }

    /**
     * 工作区目录浏览的路径解析：空值落到用户主目录，其余必须是绝对路径。
     * 工作区选择面向整台电脑（与 DSH 自带目录对话框一致），不受文件传输根目录限制。
     */
    function workspaceDirectory(value) {
      const raw = typeof value === 'string' ? value.trim() : ''
      if (raw === '') return os.homedir()
      if (/[\u0000-\u001f\u007f]/.test(raw)) throw fileError('路径包含非法字符')
      if (!path.isAbsolute(raw)) throw fileError('路径必须是绝对路径')
      return path.normalize(raw)
    }

    async function listWorkspaceDirectory(value) {
      const real = await fsp.realpath(workspaceDirectory(value))
      const stat = await fsp.stat(real)
      if (!stat.isDirectory()) throw fileError('路径不是目录')
      const dirents = await fsp.readdir(real, { withFileTypes: true })
      const entries = []
      for (const dirent of dirents) {
        try {
          const child = await fsp.stat(path.join(real, dirent.name))
          if (!child.isDirectory()) continue
          entries.push({ name: dirent.name, path: path.join(real, dirent.name) })
        } catch {
          // 无权限或悬空链接的条目跳过。
        }
      }
      entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      const parent = path.dirname(real)
      return {
        path: real,
        parent: parent === real ? null : parent,
        home: os.homedir(),
        roots: await workspaceRoots(),
        entries,
      }
    }

    async function handleWorkspaceDirList(data) {
      const id = parseId(data.id)
      if (id === null) return
      try {
        const listing = await listWorkspaceDirectory(data.path)
        sendText({ type: 'workspace-dir-list-result', id, ...listing })
      } catch (error) {
        sendText({
          type: 'workspace-dir-list-result',
          id,
          path: typeof data.path === 'string' ? data.path : '',
          parent: null,
          home: os.homedir(),
          roots: await workspaceRoots().catch(() => []),
          entries: [],
          error: safeErrorMessage(error),
        })
      }
    }

    async function handleWorkspaceDirCreate(data) {
      const id = parseId(data.id)
      if (id === null) return
      try {
        const real = await fsp.realpath(workspaceDirectory(data.path))
        const name = splitFileName(data.name)
        const created = path.join(real, name)
        await fsp.mkdir(created)
        sendText({ type: 'workspace-dir-create-result', id, path: created })
      } catch (error) {
        sendText({ type: 'workspace-dir-create-result', id, error: safeErrorMessage(error) })
      }
    }

    async function handleUploadStart(data) {
      const id = parseId(data.id)
      if (id === null) return
      const key = taskKey(id)
      if (files.has(key)) {
        sendTransferError(id, fileError('传输编号已被占用'))
        return
      }
      if (files.size >= FILE_TASK_LIMIT || fileBudget.active >= fileBudget.limit) {
        sendTransferError(id, fileError('同时传输的任务过多'))
        return
      }
      const size = Number(data.size)
      if (!Number.isSafeInteger(size) || size < 0) {
        sendTransferError(id, fileError('文件大小不合法'))
        return
      }
      let task = null
      try {
        const name = splitFileName(data.name)
        let folder
        let finalPath
        let relPath
        let root = null
        if (allowAll()) {
          const { real } = await resolveAbsolute(data.path)
          folder = real
          finalPath = path.join(folder, name)
          relPath = finalPath
        } else {
          root = await fileRootReal()
          const segments = splitRelativePath(data.path)
          const resolved = await resolveInside(root, segments)
          folder = resolved.real
          finalPath = path.join(folder, name)
          if (!isInside(root, finalPath)) throw fileError('路径超出文件根目录')
          relPath = [...segments, name].join('/')
        }
        const folderStat = await fsp.stat(folder)
        if (!folderStat.isDirectory()) throw fileError('目标文件夹不存在')
        let existing = null
        try {
          existing = await fsp.realpath(finalPath)
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        if (existing) {
          if (!allowAll() && !isInside(root, existing)) throw fileError('路径超出文件根目录')
          const targetStat = await fsp.lstat(finalPath)
          if (!targetStat.isFile()) throw fileError('目标不是普通文件')
        }
        const tempPath = path.join(folder, `.dsh-pocket-${crypto.randomBytes(8).toString('hex')}.part`)
        const handle = await fsp.open(tempPath, 'wx', 0o600)
        task = {
          kind: 'upload',
          id,
          key,
          size,
          handle,
          tempPath,
          finalPath,
          relPath,
          closed: false,
        }
        if (files.has(key) || fileBudget.active >= fileBudget.limit) {
          await handle.close()
          await fsp.unlink(tempPath)
          throw fileError('同时传输的任务过多')
        }
        files.set(key, task)
        fileBudget.active += 1
        sendText({ type: 'file-upload-ready', id, path: task.relPath })
      } catch (error) {
        if (task && !task.closed) {
          await releaseTask(task, true)
          task.closed = true
        }
        sendTransferError(id, error)
      }
    }

    async function handleFileChunk(data) {
      const chunk = decodeFileChunk(data)
      if (!chunk) return
      const task = files.get(chunk.key)
      if (!task || task.kind !== 'upload' || task.closed) return
      const end = chunk.offset + chunk.payload.length
      if (!Number.isSafeInteger(end) || end > task.size) {
        detachTask(task)
        void releaseTask(task, true)
        sendTransferError(task.id, fileError('数据超出文件大小'))
        return
      }
      try {
        await task.handle.write(chunk.payload, 0, chunk.payload.length, chunk.offset)
      } catch (error) {
        if (files.get(task.key) === task) {
          detachTask(task)
          void releaseTask(task, true)
          sendTransferError(task.id, error)
        }
      }
    }

    async function handleUploadEnd(data) {
      const id = parseId(data.id)
      if (id === null) return
      const task = files.get(taskKey(id))
      if (!task || task.kind !== 'upload' || task.closed) return
      detachTask(task)
      try {
        await task.handle.close()
        await fsp.rename(task.tempPath, task.finalPath)
        sendText({ type: 'file-transfer-done', id, path: task.relPath })
      } catch (error) {
        try {
          await fsp.unlink(task.tempPath)
        } catch {
          // 临时文件可能已经不存在。
        }
        sendTransferError(id, error)
      }
    }

    async function pumpDownload(task) {
      const buffer = Buffer.allocUnsafe(FILE_CHUNK_MAX_BYTES)
      try {
        while (!task.closed && files.get(task.key) === task && conn.open) {
          const remaining = task.size - task.offset
          if (remaining <= 0) break
          const { bytesRead } = await task.handle.read(buffer, 0, Math.min(buffer.length, remaining), task.offset)
          if (bytesRead === 0) break
          if (task.closed || files.get(task.key) !== task || !conn.open) break
          conn.sendBinary(encodeFileChunk(task.id, task.offset, buffer.subarray(0, bytesRead)))
          task.offset += bytesRead
          if ((conn.bufferedAmount ?? 0) > 4 * 1024 * 1024) {
            await new Promise(resolve => setTimeout(resolve, 10))
          }
        }
        if (!task.closed && files.get(task.key) === task && conn.open) {
          detachTask(task)
          await task.handle.close()
          sendText({ type: 'file-transfer-done', id: task.id, name: task.name })
        }
      } catch (error) {
        if (files.get(task.key) === task) {
          detachTask(task)
          void releaseTask(task, false)
          sendTransferError(task.id, error)
        }
      }
    }

    async function handleDownloadStart(data) {
      const id = parseId(data.id)
      if (id === null) return
      const key = taskKey(id)
      if (files.has(key)) {
        sendTransferError(id, fileError('传输编号已被占用'))
        return
      }
      if (files.size >= FILE_TASK_LIMIT || fileBudget.active >= fileBudget.limit) {
        sendTransferError(id, fileError('同时传输的任务过多'))
        return
      }
      let task = null
      try {
        let candidate
        let real
        if (allowAll()) {
          const resolved = await resolveAbsolute(data.path)
          candidate = resolved.candidate
          real = resolved.real
        } else {
          const root = await fileRootReal()
          const segments = splitRelativePath(data.path)
          const resolved = await resolveInside(root, segments)
          candidate = resolved.candidate
          real = resolved.real
        }
        const stat = await fsp.stat(real)
        if (!stat.isFile()) throw fileError('只能下载普通文件')
        const handle = await fsp.open(real, 'r')
        task = {
          kind: 'download',
          id,
          key,
          handle,
          name: path.basename(candidate),
          size: stat.size,
          offset: 0,
          closed: false,
        }
        if (files.has(key) || fileBudget.active >= fileBudget.limit) {
          await handle.close()
          task = null
          throw fileError('同时传输的任务过多')
        }
        files.set(key, task)
        fileBudget.active += 1
        sendText({ type: 'file-transfer-info', id, name: task.name, size: task.size })
        void pumpDownload(task)
      } catch (error) {
        if (task && !task.closed) {
          await task.handle.close().catch(() => {})
          task.closed = true
        }
        sendTransferError(id, error)
      }
    }

    async function handleFileCancel(data) {
      const id = parseId(data.id)
      if (id === null) return
      const task = files.get(taskKey(id))
      if (!task || !detachTask(task)) return
      await releaseTask(task, task.kind === 'upload')
    }

    function dropStream(streamId) {
      const entry = streams.get(streamId)
      if (!entry) return
      streams.delete(streamId)
      entry.closed = true
      entry.tcp.destroy()
    }

    function openStream(streamId, service) {
      if (streams.has(streamId)) dropStream(streamId)
      if (streams.size >= MAX_STREAMS) {
        sendFrame(streamId, TYPE_ERROR, Buffer.from('too many concurrent streams'))
        sendFrame(streamId, TYPE_CLOSE)
        return
      }
      if (!service) {
        sendFrame(streamId, TYPE_ERROR, Buffer.from('unknown target service'))
        sendFrame(streamId, TYPE_CLOSE)
        return
      }
      const target = options.getTarget(service)
      if (!target || !Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
        sendFrame(streamId, TYPE_ERROR, Buffer.from('target service is unavailable'))
        sendFrame(streamId, TYPE_CLOSE)
        return
      }
      const tcp = net.createConnection({ host: target.host, port: target.port })
      const entry = { tcp, closed: false }
      streams.set(streamId, entry)
      tcp.once('connect', () => {
        sendFrame(streamId, TYPE_OPEN_ACK)
      })
      tcp.on('data', chunk => sendFrame(streamId, TYPE_DATA, chunk))
      tcp.on('end', () => sendFrame(streamId, TYPE_LOCAL_EOF))
      tcp.on('error', error => {
        if (entry.closed) return
        sendFrame(streamId, TYPE_ERROR, Buffer.from(String(error.message || error)))
        dropStream(streamId)
        sendFrame(streamId, TYPE_CLOSE)
      })
      tcp.on('close', () => {
        if (entry.closed) return
        streams.delete(streamId)
        entry.closed = true
        sendFrame(streamId, TYPE_CLOSE)
      })
    }

    function handleBinary(message) {
      const data = Buffer.isBuffer(message) ? message : Buffer.from(message)
      if (data.length > 0 && data.readUInt8(0) === FILE_CHUNK_MAGIC) {
        void handleFileChunk(data)
        return
      }
      const frame = decodeFrame(data)
      if (!frame) return
      if (frame.type === TYPE_OPEN) {
        openStream(frame.streamId, parseOpenService(frame.payload))
        return
      }
      if (frame.type === TYPE_CLOSE) {
        dropStream(frame.streamId)
        return
      }
      const entry = streams.get(frame.streamId)
      if (!entry || entry.closed) return
      if (frame.type === TYPE_DATA) entry.tcp.write(frame.payload)
      else if (frame.type === TYPE_LOCAL_EOF) entry.tcp.end()
      else if (frame.type === TYPE_ERROR) {
        options.logger?.warn?.('DSH Pocket Relay stream %d: %s', frame.streamId, frame.payload.toString('utf8'))
        dropStream(frame.streamId)
      }
    }

    async function handleMagpieLogin(data) {
      try {
        const key = await options.getMagpieLoginKey?.()
        if (!key) throw new Error('key unavailable')
        sendText({
          type: 'magpie-login',
          requestId: data.requestId,
          key,
        })
      } catch {
        sendText({
          type: 'magpie-login-error',
          requestId: data.requestId,
          message: '无法获取 Magpie Web key',
        })
      }
    }

    async function handleNotifyAction(data) {
      let result
      try {
        if (typeof options.onNotificationAction === 'function') {
          result = await options.onNotificationAction(data)
        }
      } catch (error) {
        options.logger?.warn?.('DSH Pocket notification action failed: %s', error?.message || String(error))
      }
      if (!result || typeof result !== 'object') {
        result = {
          type: 'notify-action-result',
          v: 1,
          eventId: typeof data.eventId === 'string' ? data.eventId : '',
          accepted: false,
        }
      }
      sendText(result)
    }

    function handleControlMessage(message) {
      if (typeof message !== 'string') return
      let data
      try {
        data = JSON.parse(message)
      } catch {
        return
      }
      if (!data || typeof data !== 'object') return
      if (data.type === 'ready') {
        if (data.role !== 'host') return
        Promise.resolve(options.getHostInfo(conn.peerId)).then(info => {
          sendText({ type: 'host-info', ...info, allowAllDirectories: allowAll() })
        }).catch(error => {
          options.logger?.warn?.('DSH Pocket Relay host info failed: %s', error?.message || String(error))
        })
        const url = options.getLoginUrl?.()
        if (url) sendText({ type: 'login-url', url })
        return
      }
      switch (data.type) {
        case 'pocket-capability': {
          if (data.v === 1 && data.compress === true) {
            compressEnabled = true
            sendText({ type: 'pocket-capability-ack', v: 1, compress: true })
          }
          if (data.device && typeof data.device === 'object' && !Array.isArray(data.device)) {
            try {
              options.onPeerInfo?.(conn.peerId, data.device)
            } catch (error) {
              options.logger?.warn?.('DSH Pocket Relay peer info hook failed: %s', error?.message || String(error))
            }
          }
          break
        }
        case 'file-list': void handleFileList(data); break
        case 'workspace-dir-list': void handleWorkspaceDirList(data); break
        case 'workspace-dir-create': void handleWorkspaceDirCreate(data); break
        case 'file-upload-start': void handleUploadStart(data); break
        case 'file-upload-end': void handleUploadEnd(data); break
        case 'file-download-start': void handleDownloadStart(data); break
        case 'file-cancel': void handleFileCancel(data); break
        case 'request-magpie-login': void handleMagpieLogin(data); break
        case 'notify-action': void handleNotifyAction(data); break
        default: break
      }
    }

    conn.onText = handleControlMessage
    conn.onBinary = handleBinary
    conn.onClose = () => {
      sessions.delete(conn)
      for (const streamId of [...streams.keys()]) dropStream(streamId)
      for (const task of [...files.values()]) {
        detachTask(task)
        void releaseTask(task, task.kind === 'upload')
      }
      options.logger?.info?.('DSH Pocket Relay session closed (active=%d)', sessions.size)
    }
    sessions.add(conn)
    options.logger?.info?.('DSH Pocket Relay session authenticated and bridged (active=%d)', sessions.size)
    if (conn.peerId) {
      try {
        options.onPeerSeen?.(conn.peerId)
      } catch (error) {
        options.logger?.warn?.('DSH Pocket Relay peer seen hook failed: %s', error?.message || String(error))
      }
    }
    conn.sendText(JSON.stringify({ type: 'ready', role: 'client' }))
    try {
      options.onSessionReady?.(conn)
    } catch (error) {
      options.logger?.warn?.('DSH Pocket Relay session ready hook failed: %s', error?.message || String(error))
    }
    handleControlMessage(JSON.stringify({ type: 'ready', role: 'host' }))
  }

  function closeAll() {
    for (const conn of [...sessions]) conn.close(1001)
    sessions.clear()
  }

  function closePeer(peerId) {
    if (!peerId) return 0
    let closed = 0
    for (const conn of [...sessions]) {
      if (conn.peerId !== peerId) continue
      conn.close(1001)
      closed += 1
    }
    return closed
  }

  function getPeerIds() {
    return [...sessions].map(conn => conn.peerId).filter(Boolean)
  }

  function broadcastText(payload) {
    let text
    if (typeof payload === 'string') text = payload
    else {
      try {
        text = JSON.stringify(payload)
      } catch {
        return 0
      }
    }
    let delivered = 0
    for (const conn of [...sessions]) {
      if (!conn.open) continue
      try {
        conn.sendText(text)
        delivered += 1
      } catch {
        // 已断开的连接会在 onClose 中从会话集合移除。
      }
    }
    return delivered
  }

  /** 按各连接自己的 peerId 生成 host-info 并推送，用于权限变更后即时刷新手机侧状态。 */
  function broadcastHostInfo(build) {
    let delivered = 0
    for (const conn of [...sessions]) {
      if (!conn.open) continue
      try {
        Promise.resolve(build(conn.peerId)).then(info => {
          if (!conn.open) return
          conn.sendText(JSON.stringify({
            type: 'host-info',
            ...info,
            allowAllDirectories: Boolean(options.getAllowAllDirectories?.(conn.peerId)),
          }))
        }).catch(error => {
          options.logger?.warn?.('DSH Pocket Relay host info push failed: %s', error?.message || String(error))
        })
        delivered += 1
      } catch (error) {
        options.logger?.warn?.('DSH Pocket Relay host info push failed: %s', error?.message || String(error))
      }
    }
    return delivered
  }

  return { accept, closeAll, closePeer, getPeerIds, broadcastText, broadcastHostInfo, get sessionCount() { return sessions.size } }
}
