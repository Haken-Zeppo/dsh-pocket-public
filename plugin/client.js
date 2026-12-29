window.__ModuleLoader__.load({
  id: '@haken0302/dsh-pocket-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const UI_URL = '/__dsh-pocket/ui'

    /** 配置中心写回的主机配置字段；其余字段由插件和外部配置维护。 */
    const CONFIG_FIELDS = [
      'enabled', 'relayServerUrl', 'relayOnly', 'code',
      'deviceName', 'fileRoot', 'targetPort', 'magpieWebEnabled', 'magpieWebPort', 'magpieWebAutoStart',
    ]

    const messages = {
      en: {
        nav: 'DSH Pocket',
        summary: 'Pair phones, manage directory access, and configure the local bridge.',
        cardTitle: 'Configuration center',
        summaryReady: 'Bridge is on. {phones} paired phone(s).',
        summaryOff: 'Bridge is off. Open the configuration center to pair a phone.',
        openConfig: 'Open configuration center',
        openTab: 'Open in new tab',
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
        openTab: '在新标签打开',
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
      .dsh-pocket-launcher__link { display: inline-flex; align-items: center; min-height: 44px; padding: 8px 12px; border-radius: 8px; color: var(--dsw-alias-brand-primary); font-weight: 500; text-decoration: none; }
      .dsh-pocket-launcher__link:hover { background: var(--dsw-alias-bg-layer-2); }
      .dsh-pocket-launcher__open:focus-visible, .dsh-pocket-launcher__link:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
    `

    function textOf(value) {
      return typeof value === 'function' ? value : key => messages.en[key] || key
    }

    /**
     * 配置中心是独立本地网页。DSH 的页面 CSP 禁止 iframe，直接在当前 WebView 打开，
     * 系统返回键会沿浏览历史回到会话。
     */
    function openConfigCenter(t) {
      try {
        const opened = globalThis.open?.(UI_URL, '_blank', 'noopener,noreferrer')
        if (opened) return
      } catch {}
      try { globalThis.location?.assign(UI_URL) } catch {}
    }

    function SummaryCard(props) {
      const t = textOf(props.t)
      const [info, setInfo] = React.useState(null)
      React.useEffect(() => {
        let alive = true
        fetch('/__dsh-pocket/config', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          .then(response => (response.ok ? response.json() : null))
          .then(data => { if (alive && data) setInfo(data) })
          .catch(() => {})
        return () => { alive = false }
      }, [])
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
              onClick: () => openConfigCenter(t),
            }, t('openConfig')),
            h('a', {
              href: UI_URL,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'dsh-pocket-launcher__link',
            }, t('openTab')),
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
      },
    }
  },
})
