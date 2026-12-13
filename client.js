/**
 * 轨迹工具调用解读 · 浏览器半部分.
 *
 * Registers one entry in the conversation view ring (`conversation.view`), so
 * the analysis surface renders as a sibling tab of the built-in 对话 / 轨迹
 * tabs. It claims no layout of its own: no shell overlay, no width drag, no
 * DOM injection outside its own subtree.
 *
 * Everything the panel shows comes from this plugin's own exact `/api` routes
 * (`/api/trajectory-tool-insight.turns` and `.analyze`); this bundle never reads
 * the session log directly, so the raw log stays the single source of truth.
 *
 * The bundle body is authored source, not a build artifact: it is one
 * self-contained factory whose only external is React, exactly like the
 * built-in Web Client packages.
 */
window.__ModuleLoader__.load({
  id: '@hoist-wen/dsh-trajectory-tool-insight',
  factory: (require) => {
    const React = require('react')
    const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = React

    const PLUGIN_ID = '@hoist-wen/dsh-trajectory-tool-insight'
    const VIEW_SLOT = 'conversation.view'
    const VIEW_ID = 'trajectory-tool-insight'
    const VIEW_ORDER = 20
    const VIEW_LABEL = '解读'
    // Exact routes on the shared `/api` channel, not a private RPC channel.
    const TURNS_PATH = '/api/trajectory-tool-insight.turns'
    const ANALYZE_PATH = '/api/trajectory-tool-insight.analyze'

    /**
     * Transient per-session system-prompt overrides. Module-level on purpose:
     * the view is unmounted whenever the user switches tabs, and a replacement
     * prompt typed one moment ago should still be there on the way back — but
     * it must not outlive the page, because it is not saved state.
     */
    const overrideNotes = new Map()

    const ROUTE_SOURCE_LABELS = {
      session: '当前会话',
      default: '部署默认',
      config: '插件配置',
    }

    const ERROR_HINTS = {
      MODEL_NOT_CONFIGURED: '无法确定该会话使用的模型。请先在对话框的模型选择器里选一次模型，或在插件配置里设置 defaultProvider 与 defaultModel。',
      LLM_UNAVAILABLE: '本部署没有可用的 llm 服务，无法调用模型。',
      MODEL_TIMEOUT: '模型调用超时。可在插件配置里调大 timeoutMs。',
      MODEL_ABORTED: '模型调用已取消。',
      MODEL_TOOL_CALL: '解读模型尝试调用工具，已中止。',
      MODEL_EMPTY_OUTPUT: '模型没有返回可见文本。',
      MODEL_NO_OUTPUT: '模型把全部输出预算用在了推理上，没有产出正文。预算是「推理 + 正文」的合计上限，无法只算正文；请把 maxOutputTokens 调大，或把 reasoningEffort 调低。',
      REASONING_EFFORT_UNSUPPORTED: '插件配置的 reasoningEffort 这个模型不支持，报错信息里列了可用值；也可以把它设为空字符串以沿用会话自己的强度。',
      SESSION_UNAVAILABLE: '读不到这个会话，可能已被删除或归档，请刷新会话列表后重试。',
      TURN_NOT_FOUND: '该轮次没有可解读的工具调用，请刷新后重试。',
      'bad-request': '请求参数不合法，插件与宿主版本可能不一致。',
      'http-401': '浏览器会话未鉴权，请刷新页面。',
      'http-403': '请求被 Host/Origin 校验拒绝。',
      'http-404': '宿主没有注册该路由，插件可能未加载成功 —— 请检查「设置 → 插件」里 @hoist-wen/dsh-trajectory-tool-insight 的加载状态。',
    }

    const STYLE_TEXT = `
.ttis-root {
  --ttis-line: var(--dsh-border, rgba(128, 138, 158, 0.24));
  --ttis-text: var(--dsh-text, inherit);
  --ttis-muted: var(--dsh-text-secondary, rgba(128, 138, 158, 0.95));
  --ttis-surface: var(--dsh-surface, rgba(128, 138, 158, 0.06));
  --ttis-alert: #b25c05;
  height: 100%;
  min-height: 0;
  overflow: auto;
  padding: 16px 20px 32px;
  font-size: 13px;
  line-height: 1.65;
  color: var(--ttis-text);
}
.ttis-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--ttis-line);
}
.ttis-head-text { flex: 1 1 auto; min-width: 0; }
.ttis-title { margin: 0; font-size: 14px; font-weight: 600; }
.ttis-sub { margin: 4px 0 0; color: var(--ttis-muted); font-size: 12px; }
.ttis-head-side { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
.ttis-route {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 3px 8px;
  border: 1px solid var(--ttis-line);
  border-radius: 999px;
  color: var(--ttis-muted);
  font-size: 11px;
}
.ttis-route-missing { color: var(--ttis-alert); border-color: currentColor; }
.ttis-btn {
  font: inherit;
  font-size: 12px;
  padding: 4px 10px;
  border: 1px solid var(--ttis-line);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.ttis-btn:hover:not(:disabled) { background: var(--ttis-surface); }
.ttis-btn:disabled { opacity: 0.55; cursor: default; }
.ttis-btn-primary { border-color: currentColor; font-weight: 600; }
.ttis-override { padding: 10px 0 2px; }
.ttis-override-label { display: block; font-size: 11px; font-weight: 600; margin-bottom: 4px; }
.ttis-override-input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  font: inherit;
  font-size: 12px;
  line-height: 1.55;
  padding: 6px 8px;
  border: 1px solid var(--ttis-line);
  border-radius: 6px;
  background: transparent;
  color: inherit;
}
.ttis-override-input:focus { outline: none; border-color: currentColor; }
.ttis-override-note { margin: 4px 0 0; color: var(--ttis-muted); font-size: 11px; }
.ttis-body { padding-top: 8px; }
.ttis-empty { color: var(--ttis-muted); padding: 24px 0; }
.ttis-turn { padding: 12px 0; border-bottom: 1px solid var(--ttis-line); }
.ttis-turn-head { display: flex; align-items: center; gap: 10px; }
.ttis-turn-no { font-weight: 600; }
.ttis-turn-count { flex: 1 1 auto; color: var(--ttis-muted); font-size: 12px; }
.ttis-prompt {
  margin: 6px 0 0;
  padding: 6px 10px;
  border-left: 2px solid var(--ttis-line);
  color: var(--ttis-muted);
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ttis-analysis { margin-top: 10px; padding: 10px 12px; border: 1px solid var(--ttis-line); border-radius: 8px; background: var(--ttis-surface); }
.ttis-analysis-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 11px; font-weight: 600; }
.ttis-analysis-head .ttis-muted { font-weight: 400; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ttis-analysis-error { background: transparent; border-color: var(--ttis-alert); }
.ttis-warn { color: var(--ttis-alert); font-weight: 400; }
/* Equal specificity with the ellipsised route label above, declared later on
   purpose: the token counts must keep their width instead of being clipped. */
.ttis-analysis-head .ttis-usage { flex: 0 0 auto; font-variant-numeric: tabular-nums; }
.ttis-muted { color: var(--ttis-muted); }
.ttis-code { margin: 4px 0 0; font-size: 11px; color: var(--ttis-muted); }
.ttis-text p { margin: 0 0 6px; overflow-wrap: anywhere; }
.ttis-text p:last-child { margin-bottom: 0; }
.ttis-h { font-weight: 600; }
.ttis-li { padding-left: 14px; position: relative; }
.ttis-li::before { content: '·'; position: absolute; left: 4px; color: var(--ttis-muted); }
.ttis-gap { height: 4px; }
.ttis-text code {
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(128, 138, 158, 0.18);
  font-size: 11px;
}
`

    function installStyle() {
      const existing = document.querySelector(`style[data-plugin-css="${PLUGIN_ID}"]`)
      if (existing !== null) return () => {}
      const style = document.createElement('style')
      style.dataset.plugin = PLUGIN_ID
      style.dataset.pluginCss = PLUGIN_ID
      style.textContent = STYLE_TEXT
      document.head.appendChild(style)
      return () => style.remove()
    }

    function describe(error) {
      const code = typeof error?.code === 'string' ? error.code : ''
      return {
        code,
        message: typeof error?.message === 'string' && error.message ? error.message : String(error ?? '未知错误'),
        hint: ERROR_HINTS[code] ?? '',
      }
    }

    /**
     * One structured failure, rendered the same way in the listing and in a
     * turn's analysis.
     */
    function errorBlock(error) {
      return h('div', { className: 'ttis-analysis ttis-analysis-error', role: 'alert' },
        h('p', null, error.message),
        error.hint ? h('p', { className: 'ttis-muted' }, error.hint) : null,
        error.code ? h('p', { className: 'ttis-code' }, error.code) : null,
      )
    }

    /** The usage half of an answer, kept only when the provider reported numbers. */
    function usageOf(value) {
      if (value === null || typeof value !== 'object') return null
      const input = Number.isFinite(value.inputTokens) ? value.inputTokens : null
      const output = Number.isFinite(value.outputTokens) ? value.outputTokens : null
      return input === null && output === null ? null : { input, output }
    }

    function formatTokens(count) {
      if (!Number.isFinite(count)) return '?'
      return count >= 1_000 ? `${(count / 1_000).toFixed(1)}k` : String(count)
    }

    /** What one answered turn cost, as reported by the provider. */
    function usageLabel(usage) {
      return `输入 ${formatTokens(usage.input)} / 输出 ${formatTokens(usage.output)} tokens`
    }

    function makeApi(sessionId) {
      // Same-origin POST to an exact `/api` route. Admission (Host/Origin
      // fence + browser auth) is applied by the shared `/api` carrier before
      // this route runs, so a 401/403 here means the browser session, not the
      // plugin. A business failure arrives as HTTP 200 with `{ ok: false }`.
      const call = async (path, payload, signal) => {
        const response = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          credentials: 'same-origin',
          signal,
        })
        if (!response.ok) {
          const failure = new Error(`轨迹工具调用解读请求失败（HTTP ${response.status}）`)
          failure.code = `http-${response.status}`
          throw failure
        }
        const body = await response.json().catch(() => null)
        if (body?.ok === true) return body.value
        const error = body?.error ?? {}
        const failure = new Error(error.message || '轨迹工具调用解读请求失败')
        failure.code = typeof error.code === 'string' ? error.code : ''
        failure.details = error.details ?? {}
        throw failure
      }
      return {
        listTurns: signal => call(TURNS_PATH, { sessionId }, signal),
        // An empty override is omitted entirely, so an untouched box produces
        // exactly the request the plugin made before the box existed.
        analyzeTurn: (turn, override, signal) => call(
          ANALYZE_PATH,
          { sessionId, turn, ...(override ? { override } : {}) },
          signal,
        ),
      }
    }

    function inline(text, keyPrefix) {
      return String(text)
        .split(/(\*\*[^*]+\*\*|`[^`]+`)/gu)
        .filter(part => part !== '')
        .map((part, index) => {
          if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
            return h('strong', { key: `${keyPrefix}-${index}` }, part.slice(2, -2))
          }
          if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
            return h('code', { key: `${keyPrefix}-${index}` }, part.slice(1, -1))
          }
          return part
        })
    }

    /** Minimal Markdown pass: headings, bullets, bold, inline code, paragraphs. */
    function renderText(text) {
      const lines = String(text).split(/\r?\n/u)
      return h('div', { className: 'ttis-text' }, lines.map((line, index) => {
        const trimmed = line.trim()
        if (trimmed === '') return h('div', { className: 'ttis-gap', key: `gap-${index}` })
        const heading = /^#{1,6}\s+(.*)$/u.exec(trimmed)
        if (heading !== null) return h('p', { className: 'ttis-h', key: `h-${index}` }, inline(heading[1], `h${index}`))
        const bullet = /^(?:[-*]|\d+\.)\s+(.*)$/u.exec(trimmed)
        if (bullet !== null) return h('p', { className: 'ttis-li', key: `li-${index}` }, inline(bullet[1], `li${index}`))
        return h('p', { key: `p-${index}` }, inline(trimmed, `p${index}`))
      }))
    }

    function subtitle(listing) {
      if (listing.status === 'loading') return '正在读取会话轨迹…'
      if (listing.status === 'error') return '读取失败'
      // The window is a cap on what this surface keeps, not a property of the
      // session: saying so is the difference between "there are 50" and "only
      // the newest 50 are here".
      const hidden = Number.isSafeInteger(listing.truncatedTurns) && listing.truncatedTurns > 0
        ? `（更早的 ${listing.truncatedTurns} 轮未显示）`
        : ''
      return `共 ${listing.totalTurns} 轮轨迹 · 可解读 ${listing.turns.length} 轮${hidden}`
    }

    function turnCard(entry, analysis, onAnalyze) {
      const running = analysis?.status === 'running'
      const failed = entry.toolCalls.filter(call => call.isError).length
      // Counts only: the panel deliberately does not enumerate tool names,
      // arguments, or results — the interpretation is the whole point.
      const summary = [
        `${entry.toolCalls.length} 次工具调用`,
        failed > 0 ? `${failed} 次失败` : '',
        entry.droppedToolCalls > 0 ? `另有 ${entry.droppedToolCalls} 次未纳入` : '',
      ].filter(Boolean).join(' · ')
      return h('section', { className: 'ttis-turn', key: entry.turn, 'aria-busy': running || undefined },
        h('div', { className: 'ttis-turn-head' },
          h('span', { className: 'ttis-turn-no' }, `第 ${entry.turn} 轮`),
          h('span', { className: 'ttis-turn-count' }, summary),
          h('button', {
            className: 'ttis-btn ttis-btn-primary',
            type: 'button',
            disabled: running,
            onClick: () => onAnalyze(entry.turn),
          }, running ? '分析中…' : analysis ? '重新分析' : '分析'),
        ),
        entry.prompt ? h('p', { className: 'ttis-prompt' }, entry.prompt) : null,
        analysis ? analysisPanel(analysis) : null,
      )
    }

    function analysisPanel(analysis) {
      if (analysis.status === 'running') {
        return h('div', { className: 'ttis-analysis', role: 'status', 'aria-live': 'polite' },
          h('p', { className: 'ttis-muted' }, '正在调用模型解读这一轮…'))
      }
      if (analysis.status === 'error') return errorBlock(analysis.error)
      return h('div', { className: 'ttis-analysis', role: 'status', 'aria-live': 'polite' },
        h('div', { className: 'ttis-analysis-head' },
          h('span', null, '解读'),
          analysis.route
            ? h('span', { className: 'ttis-muted' }, `${analysis.route.provider} / ${analysis.route.model}`)
            : null,
          analysis.truncated ? h('span', { className: 'ttis-warn' }, '输出被 maxTokens 截断') : null,
          analysis.usage ? h('span', { className: 'ttis-muted ttis-usage' }, usageLabel(analysis.usage)) : null,
        ),
        renderText(analysis.text),
      )
    }

    function ToolInsightView(props) {
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      // The injected face is rebuilt per binding, so it is held in a ref: the
      // listing effect must depend on the session alone, never on a function
      // identity that changes every render.
      const apiRef = useRef(props.api)
      apiRef.current = props.api

      const [listing, setListing] = useState({
        status: 'loading', turns: [], totalTurns: 0, truncatedTurns: 0, route: null, limits: null, error: null,
      })
      const [analyses, setAnalyses] = useState(() => new Map())
      const [reloadToken, setReloadToken] = useState(0)
      // Identifies the newest listing request. A response is applied only while
      // its request is still the newest, so a slow reply can never overwrite
      // fresher state — including the quiet sync an analysis triggers.
      const listingRequest = useRef(0)
      /** The listing read currently in flight, so a newer one can abort it. */
      const listingAbort = useRef(null)
      /** In-flight analyses by turn, so leaving the panel can cancel them. */
      const analyzeAborts = useRef(new Map())
      // Seeded from the module-level store so the override survives this view
      // being unmounted and remounted, while still dying with the page: it is
      // transient instruction text, not saved state.
      const [override, setOverride] = useState(() => overrideNotes.get(sessionId) ?? '')
      const overrideRef = useRef(override)
      overrideRef.current = override

      const updateOverride = useCallback(value => {
        setOverride(value)
        if (value.trim() === '') overrideNotes.delete(sessionId)
        else overrideNotes.set(sessionId, value)
      }, [sessionId])

      /**
       * Read the turn listing once.
       *
       * A `quiet` read is the post-analysis sync: it exists only to replace the
       * counts and prompt excerpts with the log as the host folded it a moment
       * ago, so it must never flash the header into 「刷新中…」 and, on failure,
       * must leave the rendered snapshot alone instead of turning the whole
       * panel into an error.
       *
       * At most one listing read is in flight: starting a new one supersedes
       * the previous, which is then ignored and aborted.
       *
       * @param quiet - true for the silent post-analysis sync.
       */
      const pullListing = useCallback(quiet => {
        listingRequest.current += 1
        const request = listingRequest.current
        const isCurrent = () => listingRequest.current === request
        listingAbort.current?.abort()
        const controller = new AbortController()
        listingAbort.current = controller
        if (!quiet) {
          setListing(previous => ({ ...previous, status: previous.turns.length > 0 ? 'refreshing' : 'loading', error: null }))
        }
        apiRef.current.listTurns(controller.signal).then(value => {
          if (!isCurrent()) return
          setListing({
            status: 'ready',
            turns: Array.isArray(value?.turns) ? value.turns : [],
            totalTurns: Number.isSafeInteger(value?.totalTurns) ? value.totalTurns : 0,
            truncatedTurns: Number.isSafeInteger(value?.truncatedTurns) ? value.truncatedTurns : 0,
            route: value?.route ?? null,
            limits: value?.limits ?? null,
            error: null,
          })
        }).catch(error => {
          if (!isCurrent()) return
          if (quiet) {
            // Leave the snapshot alone, but never let a silent failure strand
            // the header on 「刷新中…」 when this sync superseded a manual read.
            setListing(previous => (previous.status === 'refreshing' ? { ...previous, status: 'ready' } : previous))
            return
          }
          setListing(previous => ({ ...previous, status: 'error', error: describe(error) }))
        })
      }, [])

      useEffect(() => {
        if (sessionId === '' || typeof apiRef.current?.listTurns !== 'function') return undefined
        pullListing(false)
        return () => {
          // Supersede everything started before this cleanup — the aborted read
          // and any quiet sync an in-flight analysis is about to trigger — so
          // only requests of the current generation may touch state.
          listingRequest.current += 1
          listingAbort.current?.abort()
        }
      }, [sessionId, reloadToken, pullListing])

      /**
       * Both bits of state below belong to exactly one session.
       *
       * The framework remounts the view on a session switch today, so this is
       * defence in depth: if an instance were ever reused, turn 3 of one session
       * must not show another session's interpretation under it.
       */
      useEffect(() => {
        setAnalyses(new Map())
        setOverride(overrideNotes.get(sessionId) ?? '')
      }, [sessionId])

      /**
       * A model call may run for minutes; it must not outlive the panel that
       * asked for it, and the host can only stop it if the request is aborted.
       */
      useEffect(() => () => {
        for (const controller of analyzeAborts.current.values()) controller.abort()
        analyzeAborts.current.clear()
      }, [sessionId])

      const analyze = useCallback(turn => {
        // One request per turn: re-clicking replaces the request instead of
        // racing it, while analyses of other turns stay independent.
        const aborts = analyzeAborts.current
        aborts.get(turn)?.abort()
        const controller = new AbortController()
        aborts.set(turn, controller)
        setAnalyses(previous => new Map(previous).set(turn, { status: 'running' }))
        apiRef.current.analyzeTurn(turn, overrideRef.current.trim(), controller.signal).then(value => {
          setAnalyses(previous => new Map(previous).set(turn, {
            status: 'ready',
            text: typeof value?.text === 'string' ? value.text : '',
            route: value?.route ?? null,
            truncated: value?.truncated === true,
            usage: usageOf(value?.usage),
          }))
          // The host re-folds the log for every analyze, so the evidence it just
          // interpreted can be newer than the counts this card was rendered
          // from. Sync them back without disturbing what the panel shows.
          pullListing(true)
        }).catch(error => {
          // An aborted request was cancelled on purpose (unmount, session
          // switch, or a newer click); it is not a failure to show.
          if (error?.name === 'AbortError') return
          setAnalyses(previous => new Map(previous).set(turn, { status: 'error', error: describe(error) }))
          // A stale card is the one failure a fresh listing explains: the turn
          // is still listed, but the host no longer finds tool calls in it.
          if (error?.code === 'TURN_NOT_FOUND') pullListing(true)
        }).finally(() => {
          if (aborts.get(turn) === controller) aborts.delete(turn)
        })
      }, [pullListing])

      /**
       * The turn list is memoized on its own inputs so typing in the override box
       * does not re-render every card and re-parse every interpretation.
       */
      const body = useMemo(() => {
        if (listing.status === 'error') return errorBlock(listing.error)
        if (listing.status === 'loading') return h('p', { className: 'ttis-empty' }, '正在读取会话轨迹…')
        if (listing.turns.length === 0) return h('p', { className: 'ttis-empty' }, '这个会话还没有带工具调用的轮次。')
        return listing.turns.map(entry => turnCard(entry, analyses.get(entry.turn), analyze))
      }, [listing, analyses, analyze])

      if (sessionId === '') {
        return h('div', { className: 'ttis-root' }, h('p', { className: 'ttis-empty' }, '请先打开一个会话。'))
      }

      const route = listing.route
      const busy = listing.status === 'loading' || listing.status === 'refreshing'
      // Whether an override is in effect, not how long it is: the note below
      // says which prompt the next analysis will use, never a live character
      // count.
      const overrideActive = override.trim() !== ''
      // `null` means this host did not report the cap (an older plugin version),
      // which keeps the browser-side behaviour exactly as it was.
      const maxOverrideChars = Number.isSafeInteger(listing.limits?.maxOverrideChars)
        ? listing.limits.maxOverrideChars
        : null
      const overrideDisabled = maxOverrideChars === 0
      return h('div', { className: 'ttis-root' },
        h('header', { className: 'ttis-head' },
          h('div', { className: 'ttis-head-text' },
            h('h2', { className: 'ttis-title' }, '轨迹工具调用解读'),
            h('p', { className: 'ttis-sub' }, subtitle(listing)),
          ),
          h('div', { className: 'ttis-head-side' },
            route
              ? h('span', { className: 'ttis-route', title: `${route.provider} / ${route.model}` },
                `${ROUTE_SOURCE_LABELS[route.source] ?? route.source} · ${route.model}`)
              : h('span', { className: 'ttis-route ttis-route-missing' }, '未确定模型'),
            h('button', {
              className: 'ttis-btn',
              type: 'button',
              disabled: busy,
              onClick: () => setReloadToken(token => token + 1),
            }, busy ? '刷新中…' : '刷新'),
          ),
        ),
        h('div', { className: 'ttis-override' },
          h('label', { className: 'ttis-override-label', htmlFor: 'ttis-override-input' }, '覆盖提示词（可选）'),
          h('textarea', {
            id: 'ttis-override-input',
            className: 'ttis-override-input',
            rows: 2,
            value: override,
            // The cap is configuration, so the box enforces the host's number
            // instead of letting an over-long prompt be rejected only on click.
            maxLength: maxOverrideChars === null ? undefined : maxOverrideChars,
            disabled: overrideDisabled,
            placeholder: overrideDisabled
              ? '本部署已禁用提示词覆盖。'
              : '非空时完全替换默认系统提示词，例如：只关注风险，不要复述过程。留空则使用默认提示词。',
            onChange: event => updateOverride(event.target.value),
          }),
          h('p', { className: 'ttis-override-note' }, overrideDisabled
            ? '本部署已禁用提示词覆盖（maxOverrideChars = 0），始终使用默认提示词。'
            : overrideActive
              ? '将用这段自定义提示词覆盖默认解读提示词（对所有轮次的「分析」生效，不写入会话日志）。默认提示词的安全边界也会被一并替换。'
              : '留空 = 使用默认提示词；填写后将完全替换系统提示词。只影响后续的「分析」，不写入会话日志。'),
        ),
        h('div', { className: 'ttis-body' }, body),
      )
    }

    return {
      name: 'trajectory-tool-insight',
      // Only the view ring: the routes are plain same-origin `fetch` calls, so
      // no client Connection service is involved.
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => installStyle(), 'trajectory-tool-insight: styles')
        ctx.slots.inject(VIEW_SLOT, () => ctx.slots.register({
          name: VIEW_SLOT,
          id: VIEW_ID,
          order: VIEW_ORDER,
          label: () => VIEW_LABEL,
          inject: sessionId => ({ api: makeApi(sessionId) }),
        }, ToolInsightView))
      },
    }
  },
})
