import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('./client.js', import.meta.url), 'utf8')
const uiHtml = fs.readFileSync(new URL('./config-ui.html', import.meta.url), 'utf8')
const uiCss = fs.readFileSync(new URL('./config-ui.css', import.meta.url), 'utf8')
const uiJs = fs.readFileSync(new URL('./config-ui.js', import.meta.url), 'utf8')
const qrcodeJs = fs.readFileSync(new URL('./qrcode.js', import.meta.url), 'utf8')
const loaderReturn = "    return {\n      inject: ['slots', 'locale'],\n      apply(ctx) {"

function loadLauncher() {
  assert.ok(source.includes(loaderReturn), 'client module exposes its loader definition')
  const instrumented = source.replace(
    loaderReturn,
    "    globalThis.__clientTest = { CONFIG_FIELDS, messages, UI_URL, RELEASE_PAGE_URL }\n" + loaderReturn,
  )
  let definition
  const context = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    crypto: globalThis.crypto,
  }
  context.globalThis = context
  vm.runInNewContext(instrumented, context, { filename: 'client.js' })
  assert.ok(definition, 'client module registered')
  definition.factory(name => {
    assert.equal(name, 'react')
    return { createElement: () => ({}) }
  })
  return context.__clientTest
}

const client = loadLauncher()

test('the saved payload fields cover the host config owned by the configuration center', () => {
  assert.deepEqual([...client.CONFIG_FIELDS], [
    'enabled', 'relayServerUrl', 'relayOnly', 'code',
    'deviceName', 'fileRoot', 'targetPort', 'magpieWebEnabled', 'magpieWebPort', 'magpieWebAutoStart', 'sidecarAutoUpdate',
  ])
  assert.ok(!client.CONFIG_FIELDS.includes('accountTrustSameAccount'))
  assert.ok(!client.CONFIG_FIELDS.includes('targetHost'))
  for (const field of client.CONFIG_FIELDS) {
    assert.ok(uiJs.includes(`'${field}'`), `config-ui owns ${field}`)
  }
})

test('launcher opens the configuration center in an in-page dialog with a close control', () => {
  assert.equal(client.UI_URL, '/__dsh-pocket/ui')
  assert.equal(client.RELEASE_PAGE_URL, 'https://admin.hakeno.xyz/release')
  assert.ok(source.includes("name: 'shell.overlay'"))
  assert.ok(source.includes('setConfigDialogOpen(true)'))
  assert.ok(source.includes('dsh-pocket-config-dialog__close'))
  assert.ok(source.includes("h('iframe'"))
  assert.ok(source.includes('dsh-pocket-launcher__open'))
  assert.ok(source.includes('dsh-pocket-launcher__release'))
  assert.ok(source.includes("target: '_blank'"))
  assert.ok(!source.includes('dsh-pocket-account-user'))
  assert.ok(!source.includes('dsh-pocket-account-password'))
  assert.ok(!source.includes('dsh-pocket-show-qr'))
  assert.ok(!source.includes('location?.assign(UI_URL)'), 'whole-page navigation must not replace the DSH page')
})

test('settings section and plugin row inject the configuration center', () => {
  let definition
  const context = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  }
  context.globalThis = context
  vm.runInNewContext(source, context, { filename: 'client.js' })
  const module = definition.factory(name => {
    assert.equal(name, 'react')
    return { createElement: () => ({}) }
  })

  const injections = []
  const registered = []
  const ctx = {
    effect: fn => { fn() },
    locale: {
      register: () => () => {},
      bind: () => key => key,
    },
    slots: {
      inject: (key, callback) => {
        injections.push(key)
        callback()
      },
      register: (options, component) => {
        registered.push({ options, component })
        return () => {}
      },
    },
  }
  module.apply(ctx)

  assert.deepEqual(injections, ['plugins.row.config', 'settings.section', 'shell.overlay'])
  const section = registered.find(item => item.options.name === 'settings.section')
  assert.equal(section.options.id, 'dsh-pocket')
  assert.equal(section.options.locale, 'dshPocketBridge')
  assert.equal(typeof section.options.label, 'function')
  assert.equal(section.options.label(), 'nav')
  const dialog = registered.find(item => item.options.name === 'shell.overlay')
  assert.equal(dialog.options.id, 'dsh-pocket-config-dialog')
})

test('launcher messages exist in both locales', () => {
  for (const lang of ['en', 'zh']) {
    for (const key of ['nav', 'summary', 'summaryReady', 'summaryOff', 'cardTitle', 'openConfig', 'openRelease', 'modalTitle', 'close', 'statusReady', 'statusOff']) {
      assert.ok(typeof client.messages[lang][key] === 'string' && client.messages[lang][key].length > 0, `${lang}.${key}`)
    }
  }
})

test('standalone UI wires the pairing, device, and config API contract', () => {
  for (const needle of [
    "'/__dsh-pocket/config'",
    "'/__dsh-pocket/qr'",
    "'/__dsh-pocket/devices'",
    'credentials: \'same-origin\'',
    'allowAllDirectories',
    'unbind: true',
    'phoneNames',
    'firstSeen',
    'lastSeen',
    'expiresAt',
    "setAttribute('role', 'switch')",
  ]) {
    assert.ok(uiJs.includes(needle), needle)
  }
  assert.ok(uiJs.includes("'zh'") && uiJs.includes("'en'"))
  assert.ok(!/\bconsole\.(log|debug|info)\b/.test(uiJs), 'no debug logging in the config UI')
})

test('configuration page has four sections and loads the served styles and script', () => {
  for (const needle of ['data-section="pair"', 'data-section="devices"', 'data-section="advanced"', 'data-section="guide"', 'dsh-pocket-relay/install/install.sh', 'dsh-pocket-relay/install/README.md', 'id="sidecarAutoUpdate"', '/__dsh-pocket/ui/styles.css', '/__dsh-pocket/ui/app.js', 'viewport-fit=cover', 'id="back-to-dsh"']) {
    assert.ok(uiHtml.includes(needle), needle)
  }
  assert.ok(uiJs.includes('backToDsh'))
  assert.ok(uiJs.includes('leaveConfigCenter'))
  assert.ok(uiJs.includes("candidate === 'guide'"))
  for (const key of ['navGuide', 'guideTitle', 'guideIntro', 'guideStep1Title', 'guideStep1Body', 'guideStep2Title', 'guideStep3Title', 'guideInstallDocs', 'guideOpenRelease']) {
    assert.ok(uiJs.split(`${key}:`).length - 1 >= 2, `${key} in both locales`)
  }
  for (const key of ['phoneModel', 'osVersion', 'appVersion', 'deviceUnknown']) {
    assert.ok(uiJs.split(`${key}:`).length - 1 >= 2, `${key} in both locales`)
    assert.ok(uiJs.includes(`t('${key}')`), `renders ${key}`)
  }
  for (const key of ['sidecarAutoUpdate', 'sidecarAutoUpdateHint']) {
    assert.ok(uiJs.split(`${key}:`).length - 1 >= 2, `${key} in both locales`)
  }
})

test('configuration stylesheet carries the finesse stamp and accessibility backstops', () => {
  assert.ok(uiCss.startsWith('/* finesse · register=product'))
  assert.ok(!/#(?:fff|ffffff|000|000000)\b/i.test(uiCss), 'no pure white or black surfaces')
  assert.ok(uiCss.includes('prefers-reduced-motion: reduce'))
  assert.ok(uiCss.includes('min-height: 44px'))
  assert.ok(uiCss.includes('env(safe-area-inset-bottom)'))
  assert.ok(uiCss.includes('overflow-x: clip'))
})

test('qrcode module exports createQrSvg with the MIT license header', async () => {
  assert.ok(qrcodeJs.includes('Copyright (c) 2009 Kazuhiko Arase'))
  assert.ok(qrcodeJs.includes('Licensed under the MIT license'))
  assert.ok(qrcodeJs.includes('export function createQrSvg(text)'))
  const { createQrSvg } = await import('./qrcode.js')
  const svg = createQrSvg('dshpocket://bind?code=abcdef12&name=%E4%B8%AD%E6%96%87')
  assert.ok(svg.startsWith('<svg'))
  assert.ok(svg.includes('</svg>'))
})

test('host plugin waits for the services that back its config route', () => {
  const host = fs.readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  assert.ok(host.includes("export const inject = ['webServer', 'configEditor']"))
  assert.ok(host.includes("'/__dsh-pocket/config'"))
})
