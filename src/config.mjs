/**
 * Validated plugin configuration.
 *
 * Every value below is deployment-tunable and therefore arrives from
 * `cordis.yml`; nothing here is hard-coded at a call site. Validation is
 * explicit and total: an unknown key, a wrong type, or an out-of-range number
 * throws during `apply()`, so a typo fails the plugin load loudly instead of
 * silently falling back to a default.
 *
 * This package deliberately ships no `Config` schema and no runtime
 * dependencies: the surface is small enough that total hand-written validation
 * is clearer than importing the Schemastery package, and a dependency-free
 * plugin cannot fail to resolve at load time.
 */

/** Field defaults; also the exact set of keys this plugin accepts. */
export const CONFIG_DEFAULTS = Object.freeze({
  /** Fallback route for a session whose own model selection cannot be read. */
  defaultProvider: '',
  defaultModel: '',
  /**
   * Reasoning effort for the auxiliary call. Empty inherits whatever the
   * session's own route specifies.
   *
   * The default is `low` on purpose: `maxOutputTokens` is a single cap that
   * covers reasoning **and** visible text, so a deep-thinking auxiliary call
   * can spend the whole allowance before writing anything. There is no way to
   * exempt reasoning from the cap — DSH's request carries only `maxTokens` and
   * `reasoningEffort`, and this deployment's provider forwards exactly those.
   * `low` is therefore the lever that makes a small budget usable.
   *
   * The id vocabulary belongs to the adapter, not to this plugin, so validation
   * happens in two places rather than against a hard-coded list here:
   *
   * 1. **Load time** — the value must look like one identifier (`low`, `high`,
   *    `max`, ...). A typo such as `high effort` or `HIGH` fails the plugin load
   *    like every other malformed field.
   * 2. **Analyze time** — the analyze route asks the llm service which efforts
   *    the resolved route declares and refuses an undeclared one with the list
   *    of accepted ids, instead of letting the provider reject it opaquely.
   *
   * To go back to inheriting the session's effort, set this to ''.
   */
  reasoningEffort: 'low',
  /** How many of the newest analyzable turns the `.turns` route returns. */
  maxTurns: 50,
  /** Tool calls kept per turn; overflow is reported as `droppedToolCalls`. */
  maxToolCallsPerTurn: 40,
  /** Character caps applied to the evidence handed to the model. */
  maxArgsChars: 1_200,
  maxResultChars: 1_600,
  /** Character cap applied to a turn's own prompt (panel excerpt and evidence). */
  maxPromptChars: 400,
  /**
   * Cap on the **whole** evidence JSON of one interpretation, in characters.
   *
   * The per-field caps above bound one call; this bounds the request. Without
   * it, `maxToolCallsPerTurn × (maxArgsChars + maxResultChars)` = 112 000
   * characters could be sent to produce a 150-character answer, which is pure
   * input cost. The budget is distributed by weighted water-filling: short texts
   * are sent whole, long ones are clipped, failing results keep twice the share
   * of a successful one and, when they do get clipped, the prompt says so.
   *
   * `0` disables the budget and restores the unbounded (per-field only) form.
   */
  maxEvidenceChars: 12_000,
  /**
   * Output cap and wall-clock cap for one interpretation call.
   *
   * Read this as "reasoning + answer", not "answer length": reasoning tokens
   * count against it. `deepseek/deepseek-v4.1-flash` through the Command Code
   * provider thinks unconditionally and offers only `low | high | max` — there
   * is no `off`, and `reasoning_effort` is the only request field that controls
   * depth. A budget that only covers the answer can therefore be consumed
   * entirely by thinking and produce no text at all.
   */
  maxOutputTokens: 1_500,
  timeoutMs: 120_000,
  /**
   * Longest operator-supplied system prompt the panel may send. A non-empty
   * value replaces the default prompt entirely for that analyze call, so the
   * cap applies to a full system instruction rather than to a steering note.
   */
  maxOverrideChars: 2_000,
})

const NUMBER_BOUNDS = Object.freeze({
  maxTurns: [1, 500],
  maxToolCallsPerTurn: [1, 200],
  maxArgsChars: [80, 20_000],
  maxResultChars: [80, 40_000],
  maxPromptChars: [80, 4_000],
  maxEvidenceChars: [0, 200_000],
  maxOutputTokens: [64, 32_000],
  timeoutMs: [1_000, 900_000],
  maxOverrideChars: [0, 20_000],
})

const STRING_KEYS = Object.freeze(['defaultProvider', 'defaultModel', 'reasoningEffort'])

/** One adapter effort id: lowercase identifier, empty means "inherit". */
const REASONING_EFFORT_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u

function readString(key, value) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new TypeError(`trajectory-tool-insight: config.${key} must be a string`)
  }
  const trimmed = value.trim()
  if (trimmed.length > 200) {
    throw new TypeError(`trajectory-tool-insight: config.${key} must be at most 200 characters`)
  }
  return trimmed
}

function readNumber(key, value) {
  if (value === undefined || value === null) return undefined
  const [min, max] = NUMBER_BOUNDS[key]
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(`trajectory-tool-insight: config.${key} must be an integer between ${min} and ${max}`)
  }
  return value
}

/**
 * Validate one raw configuration mapping.
 * @param raw - the mapping Cordis read from `cordis.yml`; omitted means defaults.
 * @returns a frozen configuration whose every field is present and validated.
 * @throws TypeError on a malformed mapping, an unknown key, or an invalid value.
 */
export function normalizeConfig(raw = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('trajectory-tool-insight: plugin config must be a mapping')
  }
  const unknown = Object.keys(raw).filter(key => !Object.hasOwn(CONFIG_DEFAULTS, key))
  if (unknown.length > 0) {
    throw new TypeError(`trajectory-tool-insight: unknown config ${unknown.map(key => `"${key}"`).join(', ')}`)
  }
  const config = { ...CONFIG_DEFAULTS }
  for (const key of STRING_KEYS) {
    const value = readString(key, raw[key])
    if (value !== undefined) config[key] = value
  }
  if (config.reasoningEffort !== '' && !REASONING_EFFORT_PATTERN.test(config.reasoningEffort)) {
    // Adapter-owned ids cannot be enumerated here, but "one lowercase
    // identifier" is universal — and it is what catches a pasted sentence or a
    // capitalized level before the operator sees a provider failure.
    throw new TypeError(
      'trajectory-tool-insight: config.reasoningEffort must be one lowercase effort id '
      + '(for example low, high, max) or an empty string to inherit the session\'s effort',
    )
  }
  for (const key of Object.keys(NUMBER_BOUNDS)) {
    const value = readNumber(key, raw[key])
    if (value !== undefined) config[key] = value
  }
  return Object.freeze(config)
}

/**
 * The projection caps derived from one validated configuration.
 * @param config - a normalized configuration.
 * @returns the limits object {@link import('./turns.mjs').collectTurns} expects.
 */
export function turnLimits(config) {
  return {
    maxTurns: config.maxTurns,
    maxToolCallsPerTurn: config.maxToolCallsPerTurn,
    maxArgsChars: config.maxArgsChars,
    maxResultChars: config.maxResultChars,
    promptChars: config.maxPromptChars,
  }
}

/**
 * The configured fallback route, or `null` when the operator configured none.
 * @param config - a normalized configuration.
 * @returns `{ provider, model }`, or `null` when either half is empty.
 */
export function configuredFallbackRoute(config) {
  const provider = config.defaultProvider
  const model = config.defaultModel
  if (!provider || !model) return null
  return { provider, model }
}
