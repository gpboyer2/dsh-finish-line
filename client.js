/**
 * 收尾流水线的工作区黑名单配置页（插件行的「配置」）。
 *
 * 工作区列表直接订阅 DSH 自己的实时工作区流（ctx.workspaces.list），所以新增、
 * 改名、删除都会立刻反映，不维护第二份副本。每个开关的读写走 Host 的
 * `/api/finish-line.blacklist`，Host 落盘后立即在自动收尾判定里生效。
 */

window.__ModuleLoader__.load({
  id: 'dsh-finish-line',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const BLACKLIST_PATH = '/api/finish-line.blacklist'
    const NS = 'finishLine'
    const ROW_KEY = 'dsh-finish-line#finish-line'
    const SECTION_ID = 'finish-line'

    /**
     * 读写黑名单的统一请求：校验接口信封，返回最新路径列表。
     * 失败由调用方按场景决定提示读取失败还是保存失败。
     */
    async function requestBlacklist(options) {
      const response = await fetch(BLACKLIST_PATH, options)
      const data = await response.json().catch(() => null)
      if (!response.ok || data === null || data.ok !== true) {
        throw new Error(data !== null && typeof data.error === 'string' ? data.error : `HTTP ${response.status}`)
      }
      return Array.isArray(data.paths) ? data.paths : []
    }

    const zh = {
      summary: '工作区黑名单：开关打开的工作区不会自动收尾',
      navLabel: '收尾黑名单',
      intro: '打开开关的工作区不会自动启动收尾。列表实时取自 DSH：新增、改名、删除会立刻反映；开关保存后立即生效。',
      workspacesTitle: 'DSH 的工作区',
      workspacesLoading: '正在读取工作区…',
      empty: 'DSH 里还没有工作区。',
      loadingBlacklist: '正在读取黑名单…',
      blocked: '已拉黑',
      allowed: '自动收尾',
      toggleLabel: '自动收尾黑名单',
      loadFailed: '读取黑名单失败，请重试。',
      saveFailed: '保存失败，请重试。',
      retry: '重试',
      manualNote: '手动 /finish 不受黑名单影响。',
      staleTitle: '已不在 DSH 工作区列表中的记录（关掉开关即可移除）',
      staleItemTitle: '已删除的工作区',
    }

    const en = {
      summary: 'Workspace blacklist: switched-on workspaces never auto-finish',
      navLabel: 'Auto-finish blacklist',
      intro: 'Workspaces switched on here never start the finish line automatically. The list follows DSH live: additions, renames, and deletions appear at once, and a switch takes effect as soon as it is saved.',
      workspacesTitle: 'DSH workspaces',
      workspacesLoading: 'Reading workspaces…',
      empty: 'DSH has no workspaces yet.',
      loadingBlacklist: 'Reading the blacklist…',
      blocked: 'Excluded',
      allowed: 'Auto-finish',
      toggleLabel: 'Auto-finish blacklist',
      loadFailed: 'Could not read the blacklist. Try again.',
      saveFailed: 'Could not save. Try again.',
      retry: 'Retry',
      manualNote: 'A manual /finish is not affected by the blacklist.',
      staleTitle: 'Entries no longer in the DSH workspace list (switch off to remove)',
      staleItemTitle: 'Deleted workspace',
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

    function WorkspaceRow({ title, path, blocked, saving, t, onToggle }) {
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
          h('span', { style: mutedText }, blocked ? t('blocked') : t('allowed')),
          h(Switch, {
            checked: blocked,
            disabled: saving,
            label: `${t('toggleLabel')} ${title}`,
            title: path,
            onChange: (next) => onToggle(path, next),
          }),
        ),
      )
    }

    function Settings(props) {
      const { t, view, workspaces } = props
      const [snapshot, setSnapshot] = React.useState(() => workspaces.list.getSnapshot())
      const [paths, setPaths] = React.useState([])
      const [loaded, setLoaded] = React.useState(false)
      const [error, setError] = React.useState('')
      const [saving, setSaving] = React.useState(() => new Set())

      React.useEffect(() => {
        const source = workspaces.list
        const update = () => setSnapshot(source.getSnapshot())
        update()
        return source.subscribe(update)
      }, [workspaces])

      const load = React.useCallback(async () => {
        try {
          setPaths(await requestBlacklist({ headers: { accept: 'application/json' } }))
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

      const toggle = React.useCallback(async (workspacePath, next) => {
        setSaving((previous) => {
          const copy = new Set(previous)
          copy.add(workspacePath)
          return copy
        })
        try {
          setPaths(await requestBlacklist({
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: workspacePath, blocked: next }),
          }))
          setError('')
        } catch {
          setError('saveFailed')
        } finally {
          setSaving((previous) => {
            const copy = new Set(previous)
            copy.delete(workspacePath)
            return copy
          })
        }
      }, [])

      if (view === 'summary') return h('span', null, t('summary'))

      const items = Array.isArray(snapshot?.items) ? snapshot.items : []
      const blockedPaths = new Set(paths)
      const currentPaths = new Set(items.map((item) => item.path))
      const stalePaths = paths.filter((itemPath) => !currentPaths.has(itemPath))
      const workspacesReady = snapshot?.phase === 'ready'
      const busy = saving.size > 0

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', maxWidth: '760px' } },
        h('p', { style: { ...mutedText, fontSize: '13px', lineHeight: '1.6' } }, t('intro')),
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px' } },
          h('span', {
            style: {
              fontSize: '13px',
              fontWeight: 500,
              color: 'var(--dsw-alias-label-primary)',
            },
          }, t('workspacesTitle')),
          h('span', { style: mutedText }, String(items.length)),
        ),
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
            blocked: blockedPaths.has(workspace.path),
            saving: !loaded || busy,
            t,
            onToggle: toggle,
          })))
          : null,
        !loaded ? h('p', { style: mutedText }, t('loadingBlacklist')) : null,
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
              blocked: true,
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
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'finish-line: blacklist locale')
        const injected = { workspaces: ctx.workspaces }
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
          label: () => ctx.locale.bind(NS)('navLabel'),
          locale: NS,
          inject: () => injected,
        }, Settings))
      },
    }
  },
})
