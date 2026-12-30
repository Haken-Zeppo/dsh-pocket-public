import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyStaleSidecars } from './orphan-sidecars.js'

const exe = 'C:\\Program Files\\DSH\\plugins\\dsh-pocket\\bin\\win32-x64\\dsh-pocket-sidecar.exe'

test('父进程已退出的同名 sidecar 判定为残留', () => {
  const rows = [
    { pid: 101, ppid: 999, executable: exe },
  ]
  const stale = classifyStaleSidecars(rows, {
    ownPid: 500,
    ownExecutable: exe,
    isAlive: pid => pid === 500,
  })
  assert.deepEqual(stale, [101])
})

test('父进程是当前 DSH 进程的旧实例判定为残留', () => {
  const rows = [{ pid: 202, ppid: 500, executable: exe }]
  const stale = classifyStaleSidecars(rows, {
    ownPid: 500,
    ownExecutable: exe,
    isAlive: () => true,
  })
  assert.deepEqual(stale, [202])
})

test('父进程仍存活的另一处 DSH 实例保留', () => {
  const rows = [{ pid: 303, ppid: 700, executable: exe }]
  const stale = classifyStaleSidecars(rows, {
    ownPid: 500,
    ownExecutable: exe,
    isAlive: pid => pid === 700,
  })
  assert.deepEqual(stale, [])
})

test('不同安装路径的同名 sidecar 不受影响', () => {
  const rows = [
    { pid: 404, ppid: 1, executable: 'D:\\other\\dsh-pocket-sidecar.exe' },
  ]
  const stale = classifyStaleSidecars(rows, {
    ownPid: 500,
    ownExecutable: exe,
    isAlive: () => false,
  })
  assert.deepEqual(stale, [])
})

test('跳过当前进程自身并容忍未知可执行路径', () => {
  const rows = [
    { pid: 500, ppid: 1, executable: exe },
    { pid: 505, ppid: 1, executable: null },
  ]
  const stale = classifyStaleSidecars(rows, {
    ownPid: 500,
    ownExecutable: exe,
    isAlive: () => false,
  })
  assert.deepEqual(stale, [505])
})

test('大小写与分隔符差异仍视为同一可执行文件', { skip: process.platform !== 'win32' }, () => {
  const rows = [
    { pid: 606, ppid: 1, executable: exe.replace(/\\/g, '/').toUpperCase() },
  ]
  const stale = classifyStaleSidecars(rows, {
    ownPid: 500,
    ownExecutable: exe,
    isAlive: () => false,
  })
  assert.deepEqual(stale, [606])
})
