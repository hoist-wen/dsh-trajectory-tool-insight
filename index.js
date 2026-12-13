/**
 * 轨迹工具调用解读 · 宿主半部分.
 *
 * A read-only interpretation surface for one trajectory turn's tool calls. It
 * contributes exactly two authenticated HTTP routes and never writes to the
 * session log:
 *
 * - `POST /api/trajectory-tool-insight.turns`   `{ sessionId }` → `{ turns, totalTurns, truncatedTurns, route, limits }`
 * - `POST /api/trajectory-tool-insight.analyze` `{ sessionId, turn }` → `{ text, route, usage, finish, truncated }`
 *
 * Both are **exact Fetch routes under the shared `/api` channel** rather than a
 * private `connection.rpc.handle` channel. That is deliberate:
 * `HostConnectionRpc.handle` mounts its route with
 * `owner.effect(() => owner.webServer.register(route))`, and the context Cordis
 * binds as `owner` there is *not* the plugin's own inject scope — declaring
 * `webServer` in this plugin's `inject` does not satisfy it, and the load fails
 * with `cannot get property "webServer" without inject`. The shared `/api`
 * channel is mounted by the connection plugin itself (with its own
 * `ctx.inject(['webServer'])` scope), and its exact-route registry touches no
 * such property, which is why `file-upload`, `deliverables`, `session-log-export`
 * and the session controller all register this way.
 *
 * The session log stays the single source of truth: every turn and tool call
 * the panel shows is folded out of it on demand, and the model that interprets
 * a turn is resolved from that same session's own durable model selection.
 *
 * @module @hoist-wen/dsh-trajectory-tool-insight
 */
import { configuredFallbackRoute, normalizeConfig, turnLimits } from './src/config.mjs'
import { ToolInsightError } from './src/errors.mjs'
import { runInterpretation } from './src/llm.mjs'
import { buildAnalysisPrompt, buildSystemPrompt } from './src/prompt.mjs'
import { resolveRoute } from './src/route.mjs'
import { collectTurns } from './src/turns.mjs'

export const name = 'trajectory-tool-insight'

/**
 * The routes live on the shared `/api` channel, which the connection plugin
 * mounts itself, so no `webServer` dependency is declared here.
 */
export const inject = ['connection', 'sessionQuery', 'llm']

/** Exact Fetch routes, absolute below `/api`, single segment, dots allowed. */
const TURNS_PATH = '/api/trajectory-tool-insight.turns'
const ANALYZE_PATH = '/api/trajectory-tool-insight.analyze'

function ok(value) {
  return { ok: true, value }
}

function failure(code, message, details = {}) {
  return { ok: false, error: { code, message, details } }
}

/**
 * Read an optional Cordis service without making it a hard dependency.
 * @param ctx - the plugin context.
 * @param serviceName - registry key to look up.
 * @returns the service, or `null` when this deployment does not provide it.
 */
function optionalService(ctx, serviceName) {
  try {
    return (typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined) ?? null
  } catch {
    return null
  }
}

/** Parse the request body, rejecting anything that is not a JSON object. */
async function readJson(request) {
  try {
    const value = await request.json()
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // fall through to the explicit failure below
  }
  throw new ToolInsightError('bad-request', 'The request body must be a JSON object.')
}

function readSessionId(payload) {
  const sessionId = payload.sessionId
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new ToolInsightError('bad-request', 'payload.sessionId must be a non-empty string.')
  }
  return sessionId.trim()
}

function readTurn(payload) {
  const turn = payload.turn
  if (!Number.isSafeInteger(turn) || turn < 0) {
    throw new ToolInsightError('bad-request', 'payload.turn must be a non-negative integer.')
  }
  return turn
}

/**
 * Read the panel's replacement system prompt.
 *
 * Absent, null, and whitespace-only all mean "use the default prompt", which is
 * what keeps an untouched box byte-identical to the pre-override behaviour.
 *
 * @param payload - the decoded request body.
 * @param settings - validated configuration supplying the length cap.
 * @returns the trimmed override, or `''`.
 * @throws {ToolInsightError} when the value is not a string or exceeds the cap.
 */
function readOverride(payload, settings) {
  const value = payload.override
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new ToolInsightError('bad-request', 'payload.override must be a string when present.')
  }
  const override = value.trim()
  if (override.length > settings.maxOverrideChars) {
    throw new ToolInsightError(
      'bad-request',
      `payload.override must be at most ${settings.maxOverrideChars} characters.`,
      { maxOverrideChars: settings.maxOverrideChars, received: override.length },
    )
  }
  return override
}

/** The provider/model of the session's last logged request header, when it has one. */
function loggedRequestConfig(ctx, sessionId) {
  const agents = optionalService(ctx, 'agents')
  if (agents === null || typeof agents.get !== 'function') return null
  // Route resolution is a best-effort chain with a documented fallback for every
  // step, so a service that throws must degrade to "this step says nothing"
  // instead of failing the whole panel.
  try {
    const config = agents.get(sessionId)?.session?.requestHeader?.()?.config
    return config !== null && typeof config === 'object' ? config : null
  } catch {
    return null
  }
}

/** The deployment-wide default model selection. */
function defaultSelection(ctx) {
  const service = optionalService(ctx, 'agentDefaultModel')
  if (service === null || typeof service.currentSelection !== 'function') return null
  try {
    return service.currentSelection() ?? null
  } catch {
    return null
  }
}

/**
 * Fold one session into its turns plus the route its interpretation should use.
 *
 * One `observeSession` call serves both needs: it returns the exact event cut
 * and the projection baseline at that cut. The observation is a lease and is
 * always released.
 *
 * @param ctx - plugin context carrying `sessionQuery`.
 * @param settings - validated configuration.
 * @param sessionId - the session to fold.
 * @param signal - the request's cancellation signal.
 * @returns `{ turns, totalTurns, truncatedTurns, route }`.
 */
async function readSession(ctx, settings, sessionId, signal) {
  const observation = await ctx.sessionQuery.observeSession(sessionId, { signal })
  if (observation === null || typeof observation !== 'object') {
    throw new ToolInsightError('SESSION_UNAVAILABLE', `Session ${sessionId} could not be observed.`)
  }
  try {
    const route = resolveRoute({
      projection: observation.projections?.values?.modelSelection,
      loggedConfig: loggedRequestConfig(ctx, sessionId),
      defaultSelection: defaultSelection(ctx),
      fallback: configuredFallbackRoute(settings),
    })
    return { ...collectTurns(observation.events, turnLimits(settings)), route }
  } finally {
    try {
      observation[Symbol.dispose]?.()
    } catch {
      // A failed release must not replace the answer, nor mask the real error
      // that brought us here.
    }
  }
}

/**
 * The panel-side caps the browser cannot otherwise know.
 *
 * `maxOverrideChars` only exists in the host configuration, so without it the
 * panel can only discover the cap by sending an over-long prompt and reading the
 * rejection.
 */
function listingLimits(settings) {
  return { maxOverrideChars: settings.maxOverrideChars }
}

/** One adapter reasoning effort id, or `''` when the value does not carry one. */
function effortId(value) {
  const id = value?.id
  return typeof id === 'string' ? id.trim() : ''
}

/**
 * Refuse a configured reasoning effort the resolved route does not declare.
 *
 * The id vocabulary is adapter-owned (`low | high | max` on one provider,
 * `off | low | high | max` on another), so this asks the llm service rather than
 * carrying a hard-coded list. Every failure of the query itself is ignored: an
 * unknown route, an older host without `resolveModelInfo`, or a route that
 * declares no reasoning control keeps the previous behaviour of forwarding the
 * value and letting DSH decide.
 *
 * @param ctx - plugin context carrying `llm`.
 * @param route - the route the call will use; only provider/model are read.
 * @param effort - the configured effort, or `''` to inherit.
 * @throws {ToolInsightError} when the route lists efforts and excludes this one.
 */
async function assertReasoningEffort(ctx, route, effort) {
  if (!effort) return
  // No resolved route is not this check's business: `runInterpretation` reports
  // MODEL_NOT_CONFIGURED for it, with the right code for the panel.
  if (!route?.provider || !route?.model) return
  const llm = ctx.llm
  if (llm === null || typeof llm !== 'object' || typeof llm.resolveModelInfo !== 'function') return
  let info
  try {
    info = await llm.resolveModelInfo(route.provider, route.model)
  } catch {
    return
  }
  const efforts = Array.isArray(info?.reasoning?.efforts)
    ? info.reasoning.efforts.map(effortId).filter(id => id !== '')
    : []
  if (efforts.length === 0 || efforts.includes(effort)) return
  throw new ToolInsightError(
    'REASONING_EFFORT_UNSUPPORTED',
    `模型 ${route.provider}/${route.model} 不接受 reasoningEffort="${effort}"。`
    + `可用值：${efforts.join(' | ')}；或把配置里的 reasoningEffort 设为空字符串，以沿用会话自己的强度。`,
    { requested: effort, efforts },
  )
}

/**
 * Register the two interpretation routes.
 *
 * @param ctx - plugin context; `connection`, `sessionQuery`, and `llm` are
 *   guaranteed present by {@link inject}.
 * @param rawConfig - configuration read from `cordis.yml`.
 * @throws TypeError when the configuration is invalid or the exact-route
 *   registry is unavailable.
 */
export function apply(ctx, rawConfig = {}) {
  const settings = normalizeConfig(rawConfig)
  if (typeof ctx.connection?.fetch?.register !== 'function') {
    throw new TypeError('trajectory-tool-insight: ctx.connection.fetch is unavailable in this deployment')
  }

  // A business failure stays a 200 with a structured body so the panel can
  // explain it; only the transport (admission, malformed request) is non-200.
  const respond = (body) => Response.json(body, { headers: { 'cache-control': 'no-store' } })
  const guard = async (task) => {
    try {
      return respond(ok(await task()))
    } catch (error) {
      if (error instanceof ToolInsightError) return respond(failure(error.code, error.message, error.details))
      return respond(failure('internal', error instanceof Error ? error.message : String(error), {}))
    }
  }

  // `fetch.register` scopes its own lifetime to the calling fiber; no extra
  // effect owner is needed.
  ctx.connection.fetch.register({
    path: TURNS_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => guard(async () => {
      const payload = await readJson(request)
      const sessionId = readSessionId(payload)
      const { turns, totalTurns, truncatedTurns, route } =
        await readSession(ctx, settings, sessionId, request.signal)
      return { sessionId, totalTurns, truncatedTurns, turns, route, limits: listingLimits(settings) }
    }),
  })

  ctx.connection.fetch.register({
    path: ANALYZE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => guard(async () => {
      const payload = await readJson(request)
      const sessionId = readSessionId(payload)
      const turn = readTurn(payload)
      const override = readOverride(payload, settings)
      const { turns, route } = await readSession(ctx, settings, sessionId, request.signal)
      const target = turns.find(item => item.turn === turn)
      if (target === undefined) {
        throw new ToolInsightError('TURN_NOT_FOUND', `Turn ${turn} has no recorded tool calls in this session.`)
      }
      // The configured effort, when set, wins over the inherited session route:
      // it is the documented lever for a model that burns the whole output
      // budget on reasoning. It is also checked against what the route declares,
      // so a typo fails here with the accepted ids instead of at the provider.
      const effectiveRoute = settings.reasoningEffort
        ? { ...route, reasoningEffort: settings.reasoningEffort }
        : route
      await assertReasoningEffort(ctx, route, settings.reasoningEffort)
      const result = await runInterpretation(ctx.llm, {
        route: effectiveRoute,
        system: buildSystemPrompt(override),
        user: buildAnalysisPrompt(target, { maxEvidenceChars: settings.maxEvidenceChars }),
        maxOutputTokens: settings.maxOutputTokens,
        timeoutMs: settings.timeoutMs,
        signal: request.signal,
      })
      return { sessionId, turn, route: effectiveRoute, overrideApplied: override !== '', ...result }
    }),
  })
}
