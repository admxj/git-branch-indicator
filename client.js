/**
 * Client half of the git-branch indicator.
 *
 * Registers one strip in `conversation.input.dock`, directly above the
 * composer, so the branch of the selected workspace is visible before the
 * first message of a Session as well as during one. Everything is driven by
 * the Host channel: this module never touches the filesystem.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-git-branch',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    /** Locale namespace owned by this plugin. */
    const NS = 'git-branch'
    /** Host channel that answers branch questions. */
    const CHANNEL = '/local-git-branch'
    /** Background refresh cadence while the page is visible. */
    const POLL_MS = 15000
    /** Child chips shown before the "show more" control. */
    const INLINE = 3
    /** Minimum spin time for a click, because local Git probes are often instant. */
    const MIN_SPIN_MS = 550

    const ZH = {
      refresh: '刷新分支',
      expand: '展开其余 {count} 个',
      collapse: '收起',
      detached: '分离',
      unknown: '未知',
    }

    const EN = {
      refresh: 'Refresh branches',
      expand: 'Show {count} more',
      collapse: 'Collapse',
      detached: 'detached',
      unknown: 'unknown',
    }

    const CSS = `
.dgb-line{box-sizing:border-box;width:calc(100% - (var(--dsh-composer-side-clearance, 16px) * 2) - (var(--dsh-composer-dock-inset, 8px) * 2));max-width:calc(var(--dsh-composer-card-max-width, 952px) - (var(--dsh-composer-dock-inset, 8px) * 2));margin:0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:0 var(--dsh-composer-dock-inset, 8px) 2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);font-family:inherit;}
.dgb-repo{display:inline-flex;align-items:center;gap:5px;min-width:0;max-width:100%;color:var(--dsw-alias-label-primary);}
.dgb-repo svg{flex:none;color:var(--dsw-alias-label-tertiary);}
.dgb-child{display:inline-flex;align-items:center;gap:4px;min-width:0;padding:1px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-base);}
.dgb-folder{max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dgb-branch{max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-primary);}
.dgb-tag{flex:none;padding:0 4px;border-radius:4px;background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-label-secondary);font-size:10px;line-height:14px;}
.dgb-more,.dgb-refresh{display:inline-flex;align-items:center;justify-content:center;height:18px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11px;cursor:pointer;}
.dgb-more:hover,.dgb-refresh:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
.dgb-refresh{width:18px;padding:0;}
.dgb-refresh[data-busy='1'] svg{animation:dgb-spin .55s linear infinite;}
@keyframes dgb-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.dgb-refresh[data-busy='1'] svg{animation:none;}}
`

    /** Git branch glyph. */
    function BranchIcon() {
      return h('svg', {
        width: 12, height: 12, viewBox: '0 0 16 16', 'aria-hidden': true,
      },
      h('circle', { cx: 4, cy: 3.2, r: 1.8, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
      h('circle', { cx: 4, cy: 12.8, r: 1.8, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
      h('circle', { cx: 12, cy: 3.2, r: 1.8, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
      h('path', {
        d: 'M4 5v6M12 5v1.6c0 2.3-1.9 4.2-4.2 4.2H4',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
      }))
    }

    /** Refresh glyph. */
    function RefreshIcon() {
      return h('svg', {
        width: 11, height: 11, viewBox: '0 0 16 16', 'aria-hidden': true,
      },
      h('path', {
        d: 'M13 8a5 5 0 1 1-1.6-3.7M13 3v3.2H9.8',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /**
     * Render the branch strip for one Session.
     * @param props - injected sessionId, loader, and locale translator.
     */
    function BranchBar(props) {
      const sessionId = props.sessionId
      const t = typeof props.t === 'function' ? props.t : key => key
      const [data, setData] = useState(null)
      const [expanded, setExpanded] = useState(false)
      const [busy, setBusy] = useState(false)
      const sequence = useRef(0)
      const refresh = useRef(() => {})

      useEffect(() => {
        setData(null)
        setExpanded(false)

        const run = (manual = false) => {
          const token = sequence.current + 1
          sequence.current = token
          setBusy(true)

          const request = Promise.resolve()
            .then(() => props.load())
            .then(value => {
              if (token === sequence.current) setData(value)
            })
            .catch(() => {})
          const minimumSpin = manual
            ? new Promise(resolve => setTimeout(resolve, MIN_SPIN_MS))
            : Promise.resolve()

          Promise.all([request, minimumSpin]).then(() => {
            if (token === sequence.current) setBusy(false)
          })
        }

        refresh.current = run
        run()

        const timer = setInterval(() => {
          if (document.visibilityState === 'visible') run()
        }, POLL_MS)
        const onFocus = () => run()
        window.addEventListener('focus', onFocus)

        return () => {
          sequence.current += 1
          clearInterval(timer)
          window.removeEventListener('focus', onFocus)
        }
      }, [sessionId])

      const repo = data !== null && data.repo !== null ? data.repo : null
      const children = data !== null && Array.isArray(data.children) ? data.children : []
      if (repo === null && children.length === 0) return null

      const visible = expanded ? children : children.slice(0, INLINE)
      const hidden = children.length - visible.length

      const parts = []
      if (repo !== null) {
        parts.push(h('span', {
          className: 'dgb-repo',
          key: 'repo',
          title: data.cwd,
        },
        h(BranchIcon),
        h('span', { className: 'dgb-folder' }, repo.name),
        h('span', { className: 'dgb-branch' }, repo.branch === null ? t('unknown') : repo.branch),
        repo.detached ? h('span', { className: 'dgb-tag' }, t('detached')) : null))
      }
      for (const child of visible) {
        parts.push(h('span', {
          className: 'dgb-child',
          key: `child:${child.name}`,
          title: child.name,
        },
        h('span', { className: 'dgb-folder' }, child.name),
        h('span', { className: 'dgb-branch' }, child.branch === null ? t('unknown') : child.branch),
        child.detached ? h('span', { className: 'dgb-tag' }, t('detached')) : null))
      }
      if (hidden > 0 || expanded) {
        parts.push(h('button', {
          className: 'dgb-more',
          key: 'more',
          type: 'button',
          onClick: () => setExpanded(value => !value),
        }, expanded ? t('collapse') : t('expand', { count: hidden })))
      }
      parts.push(h('button', {
        className: 'dgb-refresh',
        key: 'refresh',
        type: 'button',
        title: t('refresh'),
        'aria-label': t('refresh'),
        'data-busy': busy ? '1' : '0',
        onClick: () => refresh.current(true),
      }, h(RefreshIcon)))

      return h('div', { className: 'dgb-line' }, parts)
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        const locale = ctx.locale

        ctx.effect(() => locale.register(NS, { zh: ZH, en: EN }), 'git-branch: dictionaries')

        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-plugin', 'git-branch-indicator')
          style.textContent = CSS
          document.head.append(style)
          return () => style.remove()
        }, 'git-branch: styles')

        /**
         * Ask the Host for one Session's branch facts.
         * @param sessionId - Session identity owned by the slot.
         * @returns the probe value.
         */
        async function load(sessionId) {
          const result = await ctx.connection.rpc.call(CHANNEL, 'info', { sessionId })
          if (result === null || typeof result !== 'object' || result.ok !== true) {
            const message = result !== null && typeof result === 'object' && result.error !== undefined
              ? result.error.message
              : 'the Host did not answer'
            throw new Error(message)
          }
          return result.value
        }

        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'git-branch',
          order: 10,
          locale: NS,
          inject: sessionId => ({
            sessionId,
            load: () => load(sessionId),
          }),
        }, BranchBar))
      },
    }
  },
})
