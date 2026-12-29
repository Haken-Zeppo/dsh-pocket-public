import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDiagLog, createFileLogger } from './diag-log.js'

function tempFile(name = 'pocket-bridge.log') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-diag-'))
  return path.join(dir, name)
}

test('诊断日志按 时间/级别/内容 逐行追加', () => {
  const file = tempFile()
  const diag = createDiagLog({ filePath: file, now: () => new Date('2026-12-27T03:00:00.000Z') })
  diag.write('info', 'bridge start relay=x')
  diag.write('warn', 'DSH Pocket Relay sidecar: local bridge unavailable: connect ECONNREFUSED')

  const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
  assert.equal(lines.length, 2)
  assert.equal(lines[0], '2026-12-27T03:00:00.000Z INFO bridge start relay=x')
  assert.match(lines[1], / WARN DSH Pocket Relay sidecar: local bridge unavailable: connect ECONNREFUSED$/)
})

test('超过上限时轮转为 .1，当前文件保留最新内容', () => {
  const file = tempFile()
  const diag = createDiagLog({ filePath: file, maxBytes: 120 })
  for (let index = 0; index < 20; index += 1) diag.write('info', `line-${index}-padding-padding`)

  assert.equal(fs.existsSync(`${file}.1`), true)
  assert.ok(fs.statSync(file).size <= 120 + 64)
  assert.match(fs.readFileSync(file, 'utf8'), /line-19-padding-padding/)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /line-0-padding-padding/)
})

test('未配置路径时不写文件也不抛错', () => {
  const diag = createDiagLog({})
  assert.equal(diag.filePath, '')
  assert.doesNotThrow(() => diag.write('info', 'ignored'))
})

test('createFileLogger 同时落盘并转给底层 logger', () => {
  const file = tempFile()
  const diag = createDiagLog({ filePath: file, now: () => new Date('2026-12-27T03:00:00.000Z') })
  const seen = []
  const log = createFileLogger({
    baseLogger: {
      info: (...args) => seen.push(['info', ...args]),
      warn: (...args) => seen.push(['warn', ...args]),
    },
    diag,
  })

  log.info('ready %s', 'abc')
  log.warn('closed %d', 3)

  assert.deepEqual(seen, [
    ['info', 'ready %s', 'abc'],
    ['warn', 'closed %d', 3],
  ])
  const text = fs.readFileSync(file, 'utf8')
  assert.match(text, /INFO ready abc/)
  assert.match(text, /WARN closed 3/)
})

test('底层 logger 抛错不影响写盘', () => {
  const file = tempFile()
  const diag = createDiagLog({ filePath: file })
  const log = createFileLogger({
    baseLogger: { info: () => { throw new Error('boom') } },
    diag,
  })
  assert.doesNotThrow(() => log.info('kept'))
  assert.match(fs.readFileSync(file, 'utf8'), /kept/)
})
