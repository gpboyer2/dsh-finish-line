/**
 * 工作区会话自动收尾的配置页（设置与插件行的「配置」共用）。
 *
 * 工作区列表直接订阅 DSH 自己的实时工作区流（ctx.workspaces.list），所以新增、
 * 改名、删除都会立刻反映，不维护第二份副本。每个开关的读写走 Host 的
 * `/api/finish-line.activation`，Host 落盘后立即在自动收尾判定里生效。
 */

window.__ModuleLoader__.load({
  id: 'dsh-finish-line',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const ACTIVATION_PATH = '/api/finish-line.activation'
    const NS = 'finishLine'
    const ROW_KEY = 'dsh-finish-line#finish-line'
    const SECTION_ID = 'finish-line'

    /**
     * 读写激活状态的统一请求：校验接口信封，返回最新未激活路径列表。
     * 失败由调用方按场景决定提示读取失败还是保存失败。
     */
    async function requestActivation(options) {
      const response = await fetch(ACTIVATION_PATH, options)
      const data = await response.json().catch(() => null)
      if (!response.ok || data === null || data.ok !== true) {
        throw new Error(data !== null && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`)
      }
      return Array.isArray(data.inactive) ? data.inactive : []
    }

    /** 订阅任意带 getSnapshot/subscribe 的外部 store，返回当前快照。 */
    function useStore(store) {
      const [snapshot, setSnapshot] = React.useState(() => store.getSnapshot())
      React.useEffect(() => {
        const update = () => setSnapshot(store.getSnapshot())
        update()
        return store.subscribe(update)
      }, [store])
      return snapshot
    }

    const zh = {
      pageTitle: '工作区会话自动收尾',
      summary: '默认所有工作区都激活自动收尾，可逐个关闭。',
      intro: '工作区会话结束并满足触发条件后，自动串行执行「组件化整理」与「批判提交」。下面列出 DSH 的全部工作区，默认全部激活自动收尾；关闭开关的工作区不会自动启动收尾。列表实时更新，开关保存后立即生效。',
      workspacesLoading: '正在读取工作区…',
      empty: 'DSH 里还没有工作区。',
      loadingActivation: '正在读取工作区激活状态…',
      activated: '已激活',
      inactive: '未激活',
      toggleLabel: '自动收尾激活',
      loadFailed: '读取工作区激活状态失败，请重试。',
      saveFailed: '保存失败，请重试。',
      retry: '重试',
      manualNote: '手动 /finish 不受这里的开关影响。',
      staleTitle: '已不在 DSH 工作区列表中的停用记录（打开开关即可恢复）',
      staleItemTitle: '已删除的工作区',
      toastActivated: '已激活「{name}」的自动收尾，已生效',
      toastDeactivated: '已停用「{name}」的自动收尾，已生效',
      toastSaveFailed: '「{name}」的自动收尾状态保存失败，未生效',
    }

    const en = {
      pageTitle: 'Workspace session auto-finish',
      summary: 'All workspaces auto-finish by default; switch individual workspaces off here.',
      intro: 'When a workspace\'s sessions finish and the trigger conditions hold, the plugin runs the refactor and critical-commit steps in series. The list below shows every DSH workspace; all are active for auto-finish by default. Switch one off to stop automatic finishing for it. The list follows DSH live, and a switch takes effect as soon as it is saved.',
      workspacesLoading: 'Reading workspaces…',
      empty: 'DSH has no workspaces yet.',
      loadingActivation: 'Reading workspace activation…',
      activated: 'Active',
      inactive: 'Inactive',
      toggleLabel: 'Auto-finish activation',
      loadFailed: 'Could not read workspace activation. Try again.',
      saveFailed: 'Could not save. Try again.',
      retry: 'Retry',
      manualNote: 'A manual /finish is not affected by these switches.',
      staleTitle: 'Inactive entries no longer in the DSH workspace list (switch on to restore)',
      staleItemTitle: 'Deleted workspace',
      toastActivated: 'Auto-finish activated for {name} — applied',
      toastDeactivated: 'Auto-finish deactivated for {name} — applied',
      toastSaveFailed: 'Could not change auto-finish for {name} — not applied',
    }

    const listStyle = {
      display: 'flex',
      flexDirection: 'column',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: '8px',
      overflow: 'hidden',
    }

    const rowStyle = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: '12px 24px',
      padding: '12px 14px',
      borderBottom: '1px solid var(--dsw-alias-border-l1)',
    }

    const mutedText = {
      margin: 0,
      fontSize: '12px',
      lineHeight: '18px',
      color: 'var(--dsw-alias-label-secondary)',
    }

    function switchStyle(checked, disabled) {
      return {
        boxSizing: 'border-box',
        position: 'relative',
        flex: '0 0 auto',
        width: '36px',
        height: '20px',
        padding: '2px',
        border: '0',
        borderRadius: '999px',
        background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      }
    }

    function thumbStyle(checked) {
      return {
        display: 'block',
        width: '16px',
        height: '16px',
        borderRadius: '50%',
        background: checked
          ? 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base))'
          : 'var(--dsw-alias-switch-thumb, var(--dsw-alias-bg-base))',
        transition: 'transform 120ms ease',
        transform: checked ? 'translateX(16px)' : 'translateX(0)',
      }
    }

    function Switch({ checked, disabled, label, title, onChange }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        title,
        disabled,
        onClick: () => onChange(!checked),
        style: switchStyle(checked, disabled),
      }, h('span', { style: thumbStyle(checked) }))
    }

    const TOAST_MS = 4000
    const toastCss = `
      .fl-toast {
        position: fixed;
        top: 40px;
        left: 50%;
        z-index: 1200;
        pointer-events: none;
        display: flex;
        align-items: center;
        gap: 10px;
        width: max-content;
        max-width: min(640px, calc(100vw - 48px));
        padding: 12px 16px;
        border-radius: var(--dsw-radius-lg, 12px);
        background: var(--dsw-alias-toast-bg, var(--dsw-alias-label-primary));
        color: var(--dsw-alias-toast-label, var(--dsw-alias-bg-base));
        font-size: 14px;
        line-height: 22px;
        box-shadow: var(--dsw-shadow-lv3, 0 8px 24px rgba(0, 0, 0, 0.25));
        transform: translateX(-50%);
        animation: fl-toast-in 160ms ease-out;
      }
      .fl-toast-icon {
        display: grid;
        place-items: center;
        flex: none;
        width: 18px;
        height: 18px;
        font-size: 12px;
        font-weight: 700;
        color: var(--dsw-alias-state-success-primary, #22c55e);
      }
      .fl-toast-icon.error {
        color: var(--dsw-alias-state-error-primary, #ef4444);
      }
      .fl-toast-text { min-width: 0; }
      @keyframes fl-toast-in {
        from { opacity: 0; transform: translate(-50%, -6px); }
        to { opacity: 1; transform: translate(-50%, 0); }
      }
      @media (prefers-reduced-motion: reduce) {
        .fl-toast { animation: none; }
      }
    `

    function createToastStore() {
      let current = null
      let sequence = 0
      const listeners = new Set()
      const publish = () => {
        for (const listener of [...listeners]) listener()
      }
      return {
        getSnapshot: () => current,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        show({ text, tone }) {
          sequence += 1
          current = { id: sequence, text, tone: tone === 'error' ? 'error' : 'success' }
          publish()
        },
        dismiss(id) {
          if (current === null || current.id !== id) return
          current = null
          publish()
        },
      }
    }

    function ToastHost(props) {
      const { toast } = props
      const current = useStore(toast)
      React.useEffect(() => {
        if (current === null) return undefined
        const timer = setTimeout(() => { toast.dismiss(current.id) }, TOAST_MS)
        return () => clearTimeout(timer)
      }, [current?.id, toast])
      return h(React.Fragment, null,
        h('style', { key: 'style' }, toastCss),
        current === null
          ? null
          : h('div', {
            key: current.id,
            className: 'fl-toast',
            role: current.tone === 'error' ? 'alert' : 'status',
          },
          h('span', {
            className: `fl-toast-icon${current.tone === 'error' ? ' error' : ''}`,
            'aria-hidden': true,
          }, current.tone === 'error' ? '!' : '✓'),
          h('span', { className: 'fl-toast-text' }, current.text),
          ),
      )
    }

    function WorkspaceRow({ title, path, active, saving, t, onToggle }) {
      return h('div', { style: rowStyle, 'data-finish-line-workspace': path },
        h('div', { style: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' } },
          h('div', {
            style: {
              fontSize: '13px',
              fontWeight: 500,
              lineHeight: '1.5',
              color: 'var(--dsw-alias-label-primary)',
              overflowWrap: 'anywhere',
            },
          }, title),
          h('div', { style: { ...mutedText, overflowWrap: 'anywhere' } }, path),
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flex: '0 0 auto' } },
          h('span', { style: mutedText }, active ? t('activated') : t('inactive')),
          h(Switch, {
            checked: active,
            disabled: saving,
            label: `${t('toggleLabel')} ${title}`,
            title: path,
            onChange: (next) => onToggle(path, next, title),
          }),
        ),
      )
    }

    function Settings(props) {
      const { t, view, workspaces, toast, showPageTitle } = props
      const snapshot = useStore(workspaces.list)
      const [inactive, setInactive] = React.useState([])
      const [loaded, setLoaded] = React.useState(false)
      const [error, setError] = React.useState('')
      const [saving, setSaving] = React.useState(() => new Set())

      const load = React.useCallback(async () => {
        try {
          setInactive(await requestActivation({ headers: { accept: 'application/json' } }))
          setError('')
        } catch {
          setError('loadFailed')
        } finally {
          setLoaded(true)
        }
      }, [])

      React.useEffect(() => {
        void load()
      }, [load])

      const toggle = React.useCallback(async (workspacePath, next, title) => {
        const label = typeof title === 'string' && title !== '' ? title : workspacePath
        setSaving((previous) => {
          const copy = new Set(previous)
          copy.add(workspacePath)
          return copy
        })
        try {
          setInactive(await requestActivation({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: workspacePath, active: next }),
          }))
          setError('')
          toast.show({
            text: t(next ? 'toastActivated' : 'toastDeactivated', { name: label }),
            tone: 'success',
          })
        } catch {
          setError('saveFailed')
          toast.show({ text: t('toastSaveFailed', { name: label }), tone: 'error' })
        } finally {
          setSaving((previous) => {
            const copy = new Set(previous)
            copy.delete(workspacePath)
            return copy
          })
        }
      }, [t, toast])

      if (view === 'summary') return h('span', null, t('summary'))

      const items = Array.isArray(snapshot?.items) ? snapshot.items : []
      const inactiveSet = new Set(inactive)
      const currentPaths = new Set(items.map((item) => item.path))
      const stalePaths = inactive.filter((itemPath) => !currentPaths.has(itemPath))
      const workspacesReady = snapshot?.phase === 'ready'
      const busy = saving.size > 0
      const pageTitle = showPageTitle === true
        ? h('div', {
          style: {
            fontSize: '15px',
            fontWeight: 600,
            lineHeight: '1.5',
            color: 'var(--dsw-alias-label-primary)',
          },
        }, t('pageTitle'))
        : null

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', maxWidth: '760px' } },
        pageTitle,
        h('p', { style: { ...mutedText, fontSize: '13px', lineHeight: '1.6' } }, t('intro')),
        !workspacesReady && items.length === 0
          ? h('p', { style: mutedText }, t('workspacesLoading'))
          : null,
        workspacesReady && items.length === 0
          ? h('p', { style: mutedText }, t('empty'))
          : null,
        items.length > 0
          ? h('div', { style: listStyle }, items.map((workspace) => h(WorkspaceRow, {
            key: workspace.workspaceId,
            title: workspace.title || workspace.path,
            path: workspace.path,
            active: !inactiveSet.has(workspace.path),
            saving: !loaded || busy,
            t,
            onToggle: toggle,
          })))
          : null,
        !loaded ? h('p', { style: mutedText }, t('loadingActivation')) : null,
        error !== ''
          ? h('div', {
            role: 'alert',
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              padding: '10px 12px',
              borderRadius: '8px',
              background: 'var(--dsw-alias-bg-layer-2)',
              color: 'var(--dsw-alias-state-error-primary)',
              fontSize: '12px',
              lineHeight: '18px',
            },
          },
          h('span', null, t(error)),
          h('button', {
            type: 'button',
            onClick: () => {
              setLoaded(false)
              setError('')
              void load()
            },
            style: {
              flex: '0 0 auto',
              padding: '4px 10px',
              border: '1px solid var(--dsw-alias-border-l2)',
              borderRadius: '6px',
              background: 'transparent',
              color: 'var(--dsw-alias-label-primary)',
              fontSize: '12px',
              cursor: 'pointer',
            },
          }, t('retry')))
          : null,
        stalePaths.length > 0
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('p', { style: mutedText }, t('staleTitle')),
            h('div', { style: listStyle }, stalePaths.map((itemPath) => h(WorkspaceRow, {
              key: itemPath,
              title: t('staleItemTitle'),
              path: itemPath,
              active: false,
              saving: !loaded || busy,
              t,
              onToggle: toggle,
            }))),
          )
          : null,
        h('p', { style: mutedText }, t('manualNote')),
      )
    }

    return {
      inject: ['slots', 'locale', 'workspaces'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'finish-line: activation locale')
        const toast = createToastStore()
        const injected = { workspaces: ctx.workspaces, toast }
        const sectionInjected = { workspaces: ctx.workspaces, toast, showPageTitle: true }
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'finish-line-toast',
          inject: () => ({ toast }),
        }, ToastHost))
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: ROW_KEY,
          locale: NS,
          inject: () => injected,
        }, Settings))
        // 同一个配置页也挂到设置（Settings）里，设置侧栏直接能看到。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: SECTION_ID,
          order: 22,
          label: () => ctx.locale.bind(NS)('pageTitle'),
          locale: NS,
          inject: () => sectionInjected,
        }, Settings))
      },
    }
  },
})
