window.__ModuleLoader__.load({
  id: '@haken0302/dsh-pocket-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const UI_URL = '/__dsh-pocket/ui'
    // 发布页由 admin 服务提供，展示 Android 安装包与手机可扫码的下载二维码。
    const RELEASE_PAGE_URL = 'https://admin.hakeno.xyz/release'

    /** 配置中心写回的主机配置字段；其余字段由插件和外部配置维护。 */
    const CONFIG_FIELDS = [
      'enabled', 'relayServerUrl', 'relayOnly', 'code',
      'deviceName', 'fileRoot', 'targetPort', 'magpieWebEnabled', 'magpieWebPort', 'magpieWebAutoStart', 'sidecarAutoUpdate',
    ]

    const messages = {
      en: {
        nav: 'DSH Pocket',
        summary: 'Pair phones, manage directory access, and configure the local bridge.',
        cardTitle: 'Configuration center',
        summaryReady: 'Bridge is on. {phones} paired phone(s).',
        summaryOff: 'Bridge is off. Open the configuration center to pair a phone.',
        openConfig: 'Open configuration center',
        openRelease: 'Open release page',
        modalTitle: 'DSH Pocket configuration center',
        close: 'Close',
        statusReady: 'Bridge is on and the endpoint is ready.',
        statusOff: 'Bridge is off. Enable it to pair a phone.',
      },
      zh: {
        nav: 'DSH Pocket',
        summary: '配对手机、管理目录权限与本机桥接设置。',
        cardTitle: '配置中心',
        summaryReady: '桥接已开启，已绑定 {phones} 台手机。',
        summaryOff: '桥接已关闭。打开配置中心开始配对手机。',
        openConfig: '打开配置中心',
        openRelease: '打开发布页',
        modalTitle: 'DSH Pocket 配置中心',
        close: '关闭',
        statusReady: '桥接已开启，端点身份已就绪。',
        statusOff: '桥接已关闭。开启后才能配对手机。',
      },
    }

    const styles = `
      .dsh-pocket-launcher__card { display: flex; flex-direction: column; gap: 16px; padding: 18px 20px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
      .dsh-pocket-launcher__head { display: flex; align-items: flex-start; gap: 12px; }
      .dsh-pocket-launcher__dot { flex: none; width: 10px; height: 10px; margin-top: 6px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
      .dsh-pocket-launcher__dot.is-on { background: var(--dsw-alias-state-success-primary); }
      .dsh-pocket-launcher__head h3 { margin: 0 0 4px; font-size: 16px; font-weight: 600; }
      .dsh-pocket-launcher__head p { margin: 0; color: var(--dsw-alias-label-secondary); }
      .dsh-pocket-launcher__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
      .dsh-pocket-launcher__open { min-height: 44px; padding: 9px 18px; border: 1px solid var(--dsw-alias-brand-primary); border-radius: 8px; background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); font: inherit; font-weight: 600; cursor: pointer; }
      .dsh-pocket-launcher__open:hover { filter: brightness(1.08); }
      .dsh-pocket-launcher__open:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .dsh-pocket-launcher__release { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 9px 18px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
      .dsh-pocket-launcher__release:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dsh-pocket-launcher__release:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
    `

    // 弹层挂到 document.body，才能盖住同样走 portal 的 DSH 设置面板（z-index 1000）。
    const ReactDOM = (() => {
      try { return require('react-dom') } catch { return null }
    })()

    const dialogStyles = `
      .dsh-pocket-config-dialog { position: fixed; inset: 0; z-index: 1100; display: flex; align-items: center; justify-content: center; padding: 24px; }
      .dsh-pocket-config-dialog__mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1); backdrop-filter: var(--dsw-mask-blur); }
      .dsh-pocket-config-dialog__card { position: relative; z-index: 1; display: flex; flex-direction: column; width: min(1200px, 100%); height: min(860px, 100%); overflow: hidden; border-radius: var(--dsw-radius-panel); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); }
      .dsh-pocket-config-dialog__head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px 12px 20px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dsh-pocket-config-dialog__title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-primary); }
      .dsh-pocket-config-dialog__close { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: none; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); font-size: 22px; line-height: 1; cursor: pointer; }
      .dsh-pocket-config-dialog__close:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dsh-pocket-config-dialog__close:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .dsh-pocket-config-dialog__frame { flex: 1 1 auto; display: block; width: 100%; min-height: 0; border: 0; background: var(--dsw-alias-bg-layer-1); }
    `

    /** 配置中心弹层的开关与关闭次数；设置页卡片据此在弹层关闭后重新读取状态。 */
    const configDialog = { open: false, generation: 0, listeners: new Set() }

    function setConfigDialogOpen(open) {
      if (configDialog.open === open) return
      configDialog.open = open
      if (!open) configDialog.generation += 1
      for (const listener of [...configDialog.listeners]) listener()
    }

    function useConfigDialogState() {
      const [, setTick] = React.useState(0)
      React.useEffect(() => {
        const listener = () => setTick(tick => tick + 1)
        configDialog.listeners.add(listener)
        return () => configDialog.listeners.delete(listener)
      }, [])
      return configDialog
    }

    function textOf(value) {
      return typeof value === 'function' ? value : key => messages.en[key] || key
    }

    /**
     * 配置中心在 DSH 页面之上以模态弹层打开，关闭后回到原来的页面位置。
     * 弹层内容是同源的 /__dsh-pocket/ui 配置中心页。
     */
    function ConfigCenterDialog(props) {
      const t = textOf(props.t)
      const dialog = useConfigDialogState()
      React.useEffect(() => {
        if (!dialog.open) return undefined
        const onKeyDown = event => { if (event.key === 'Escape') setConfigDialogOpen(false) }
        const onMessage = event => { if (event.data === 'dsh-pocket:close') setConfigDialogOpen(false) }
        globalThis.addEventListener?.('keydown', onKeyDown)
        globalThis.addEventListener?.('message', onMessage)
        return () => {
          globalThis.removeEventListener?.('keydown', onKeyDown)
          globalThis.removeEventListener?.('message', onMessage)
        }
      }, [dialog.open])
      if (!dialog.open) return null
      const panel = h('div', { className: 'dsh-pocket-config-dialog' },
        h('style', null, dialogStyles),
        h('div', { className: 'dsh-pocket-config-dialog__mask', 'aria-hidden': 'true', onClick: () => setConfigDialogOpen(false) }),
        h('div', { className: 'dsh-pocket-config-dialog__card', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('modalTitle') },
          h('div', { className: 'dsh-pocket-config-dialog__head' },
            h('h2', { className: 'dsh-pocket-config-dialog__title' }, t('modalTitle')),
            h('button', {
              type: 'button',
              className: 'dsh-pocket-config-dialog__close',
              'aria-label': t('close'),
              title: t('close'),
              autoFocus: true,
              onClick: () => setConfigDialogOpen(false),
            }, '×'),
          ),
          h('iframe', { className: 'dsh-pocket-config-dialog__frame', src: UI_URL, title: t('modalTitle') }),
        ),
      )
      if (typeof ReactDOM?.createPortal === 'function') return ReactDOM.createPortal(panel, document.body)
      return panel
    }

    function SummaryCard(props) {
      const t = textOf(props.t)
      const [info, setInfo] = React.useState(null)
      const dialog = useConfigDialogState()
      React.useEffect(() => {
        let alive = true
        fetch('/__dsh-pocket/config', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          .then(response => (response.ok ? response.json() : null))
          .then(data => { if (alive && data) setInfo(data) })
          .catch(() => {})
        return () => { alive = false }
      }, [dialog.generation])
      const enabled = info?.status?.enabled === true
      const phones = Array.isArray(info?.status?.phones) ? info.status.phones.length : 0
      const description = info
        ? t(enabled ? 'summaryReady' : 'summaryOff', { phones })
        : t('summary')
      return h('div', { className: 'dsh-pocket-launcher' },
        h('style', null, styles),
        h('div', { className: 'dsh-pocket-launcher__card' },
          h('div', { className: 'dsh-pocket-launcher__head' },
            h('span', { className: `dsh-pocket-launcher__dot${enabled ? ' is-on' : ''}`, 'aria-hidden': 'true' }),
            h('div', null,
              h('h3', null, t('cardTitle')),
              h('p', null, description),
            ),
          ),
          h('div', { className: 'dsh-pocket-launcher__actions' },
            h('button', {
              type: 'button',
              className: 'dsh-pocket-launcher__open',
              'data-config-fields': CONFIG_FIELDS.join(','),
              onClick: () => setConfigDialogOpen(true),
            }, t('openConfig')),
            h('a', {
              className: 'dsh-pocket-launcher__release',
              href: RELEASE_PAGE_URL,
              target: '_blank',
              rel: 'noopener noreferrer',
            }, t('openRelease')),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('dshPocketBridge', { en: messages.en, zh: messages.zh }))
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: '@haken0302/dsh-pocket-bridge#dsh-pocket-bridge',
          locale: 'dshPocketBridge',
          order: 0,
        }, SummaryCard))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-pocket',
          order: 30,
          label: () => ctx.locale.bind('dshPocketBridge')('nav'),
          locale: 'dshPocketBridge',
        }, SummaryCard))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-pocket-config-dialog',
          order: 100,
          locale: 'dshPocketBridge',
        }, ConfigCenterDialog))
      },
    }
  },
})
