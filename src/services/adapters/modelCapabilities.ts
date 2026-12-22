/**
 * Model Capability Classifier
 *
 * Single source of truth for "what can this model do?" — pattern-matches on
 * model-family + version rather than hardcoded IDs, so new releases in
 * known families (e.g. `claude-opus-4-8`, `claude-opus-5`) pick up the
 * right capabilities automatically without code edits.
 *
 * Adding a new family: extend the parser + the corresponding helper.
 * Promoting a minimum version (e.g. new capability lands in 5.x but not
 * 4.x): bump the threshold inline.
 */

// ── Claude ──────────────────────────────────────────────────────────────────

export interface ClaudeModelParts {
    tier: 'opus' | 'sonnet' | 'haiku';
    major: number;
    minor: number;
}

/**
 * Parse Anthropic's `claude-{tier}-{major}[-{minor}][-{date-suffix}]` pattern.
 * The minor segment is OPTIONAL — the 5th generation dropped it entirely
 * (`claude-opus-5`, not `claude-opus-5-0`), unlike 4.x's two-number scheme.
 * Returns null for non-Claude or malformed IDs. Examples parsed:
 *   - claude-opus-4-7            → { opus, 4, 7 }
 *   - claude-opus-4-6            → { opus, 4, 6 }
 *   - claude-sonnet-4-5-20250929 → { sonnet, 4, 5 }
 *   - claude-haiku-4-5-20251001  → { haiku, 4, 5 }
 *   - claude-opus-5              → { opus, 5, 0 }
 *   - claude-sonnet-5            → { sonnet, 5, 0 }
 */
export function parseClaudeModel(id: string | undefined | null): ClaudeModelParts | null {
    if (!id) return null;
    // Minor is one or two digits: an 8-digit date (`claude-sonnet-4-20250514`) is not a minor version.
    const m = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(id);
    if (!m) return null;
    return {
        tier: m[1] as 'opus' | 'sonnet' | 'haiku',
        major: Number(m[2]),
        minor: m[3] ? Number(m[3]) : 0,
    };
}

/** True if v is equal to OR newer than (major.minor). */
function versionAtLeast(v: { major: number; minor: number }, major: number, minor: number): boolean {
    if (v.major !== major) return v.major > major;
    return v.minor >= minor;
}

/**
 * Does this Claude model support the `thinking: { type: 'adaptive' }` request
 * parameter? Introduced in Opus 4.6 / Sonnet 4.6; future 4.x / 5.x / 6.x
 * Opus + Sonnet inherit automatically. Haiku does not.
 */
export interface RequestModels {
    /** Sent as `model` in the request body (on Azure, the deployment name). */
    bodyModel: string;
    /** What capability and limit rules read. */
    capabilityModel: string;
}

/**
 * The two identities of a request's model. A resolved per-call override (blank or
 * unresolved ones are already dropped) governs both; otherwise the configured
 * model is sent, and an optional capability model describes it when its name is
 * not a model name.
 */
export function resolveRequestModels(
    config: { modelName?: string; capabilityModel?: string },
    resolvedOverride?: string,
): RequestModels {
    if (resolvedOverride) return { bodyModel: resolvedOverride, capabilityModel: resolvedOverride };
    const bodyModel = config.modelName || '';
    return { bodyModel, capabilityModel: config.capabilityModel?.trim() || bodyModel };
}

export function claudeSupportsAdaptiveThinking(modelId: string | undefined | null): boolean {
    const p = parseClaudeModel(modelId);
    if (!p) return false;
    if (p.tier === 'opus' || p.tier === 'sonnet') return versionAtLeast(p, 4, 6);
    return false; // haiku: no adaptive thinking
}

/**
 * Is thinking permanently ON for this Claude model — i.e. can it NOT be turned
 * off? Opus from 5.5 and Sonnet from 5.6: `thinking: {type:'disabled'}` returns
 * 400 at every effort level. Sonnet 5.5 rejects `disabled` too but accepts
 * `between_tools`, so it is not listed here; see claudeThinksByDefault for
 * the wider set that thinks when `thinking` is omitted.
 */
export function claudeThinkingAlwaysOn(modelId: string | undefined | null): boolean {
    const p = parseClaudeModel(modelId);
    if (p?.tier === 'opus') return versionAtLeast(p, 5, 5);
    return p?.tier === 'sonnet' && versionAtLeast(p, 5, 6);
}

/**
 * Does this Claude model think when the request omits `thinking`? Opus and
 * Sonnet from 5.0 and Haiku from 5.5 run adaptive thinking by default, and that
 * thinking counts against `max_tokens`. A request sized for a no-thinking model
 * (the 1024-token tag request, a `disableThinking` summarize) can then spend its
 * whole budget reasoning and return no text. 4.x models and Haiku 4.5 do not.
 */
export function claudeThinksByDefault(modelId: string | undefined | null): boolean {
    const p = parseClaudeModel(modelId);
    // A tier this parser does not know (`claude-fable-5-2`, or one not released yet):
    // from generation 5 assume it thinks, because the cost of assuming it does not
    // is an empty reply.
    if (!p) return Number(/^claude-[a-z]+-(\d{1,2})(?!\d)/.exec(modelId ?? '')?.[1] ?? 0) >= 5;
    if (p.tier === 'haiku') return versionAtLeast(p, 5, 5);
    return versionAtLeast(p, 5, 0);
}

/**
 * Request fields for a Claude call that did NOT ask for thinking: empty for a
 * model that does not think by default (4.x, Haiku 4.5), so those requests are
 * byte-identical; for one that does, low effort plus a `max_tokens` floor so
 * thinking cannot consume the whole reply budget. Low effort is the one control
 * every such model accepts (`disabled` is a 400 on Opus 5.5 and Sonnet 5.5).
 */
export function claudeAlwaysThinkingParams(
    modelId: string | undefined | null,
    currentMaxTokens: number,
): { output_config?: { effort: 'low' }; max_tokens?: number } {
    if (!claudeThinksByDefault(modelId)) return {};
    return { output_config: { effort: 'low' }, max_tokens: Math.max(currentMaxTokens, 4096) };
}

/**
 * Is this a Claude model id, under any provider's spelling (`claude-…`,
 * OpenRouter `anthropic/claude-…`, Bedrock `anthropic.claude-…`, a proxy alias)?
 * Claude rejects `temperature` / `top_p` / `top_k`: non-default values 400 on
 * Opus 4.7+ and every 5.x model, and on API version 2026-10-21 any value does.
 * OpenAI-shaped request builders use this to leave sampling fields out.
 */
export function isClaudeModelId(modelId: string | undefined | null): boolean {
    return !!modelId && /claude/i.test(modelId);
}

/**
 * Minimum cacheable prompt prefix, in tokens, per Anthropic's prompt-caching
 * docs (checked 2026-12-22). Keyed exactly by (tier, major, minor): the minimum
 * is NOT monotonic across generations (512 on the newest models, 4096 on Opus
 * 4.5/4.6 and Haiku 4.5), so a newer version must not inherit an older row.
 * Add a row when Anthropic publishes one. Below the minimum a `cache_control`
 * marker is ignored at no charge.
 */
const CLAUDE_CACHE_MIN_TOKENS: Readonly<Record<string, number>> = {
    'opus-4-0': 1024, 'opus-4-1': 1024, 'opus-4-5': 4096, 'opus-4-6': 4096,
    'opus-4-7': 2048, 'opus-4-8': 1024, 'opus-5-0': 512, 'opus-5-5': 512, 'opus-5-6': 512,
    'sonnet-4-0': 1024, 'sonnet-4-5': 1024, 'sonnet-4-6': 1024, 'sonnet-5-0': 1024, 'sonnet-5-5': 512, 'sonnet-5-6': 512,
    'haiku-4-5': 4096, 'haiku-5-5': 512,
    'fable-5-0': 512, 'fable-5-1': 512,
    'mythos-5-0': 512, 'mythos-5-1': 512,
};

/**
 * Documented models that predate the `claude-{tier}-{major}` id scheme (2048 tokens each per
 * Anthropic's prompt-caching docs): Haiku 3.5 and the invitation-only Mythos Preview. Keyed by the
 * id with any trailing `-yyyymmdd` removed. Haiku 3.5 is retired on the first-party API but still
 * served on Google Cloud, so it keeps a row.
 */
const CLAUDE_CACHE_MIN_TOKENS_LEGACY: Readonly<Record<string, number>> = {
    'claude-3-5-haiku': 2048,
    'claude-mythos-preview': 2048,
};

/** `claude-{tier}-{major}[-{minor}][-{yyyymmdd}]` — nothing else is a documented id. */
const CLAUDE_CACHE_ID_RE = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/;

/**
 * Documented minimum cacheable prefix (tokens) for a Claude model id, or
 * `undefined` when it is not documented — an unparseable id (e.g. a renamed
 * Azure deployment), a non-Claude id, or a version outside the table. Callers
 * treat `undefined` as "do not cache" and leave the prompt unchanged.
 */
export function claudeMinCacheableTokens(modelId: string | undefined | null): number | undefined {
    if (!modelId) return undefined;
    const legacyKey = modelId.replace(/-\d{8}$/, '');
    // Own-property check: `constructor`, `__proto__`, `toString` etc. must not resolve to an inherited value.
    if (Object.hasOwn(CLAUDE_CACHE_MIN_TOKENS_LEGACY, legacyKey)) return CLAUDE_CACHE_MIN_TOKENS_LEGACY[legacyKey];
    const m = CLAUDE_CACHE_ID_RE.exec(modelId);
    if (!m) return undefined;
    return CLAUDE_CACHE_MIN_TOKENS[`${m[1]}-${m[2]}-${m[3] ?? '0'}`];
}

/** USD per million tokens. `longContext` applies when the prompt exceeds `longContextAbove` input tokens. */
export interface ClaudePrice {
    input: number;
    output: number;
    longContext?: { above: number; input: number; output: number };
}

/**
 * First-party Claude API list prices, USD per million tokens (checked 2026-12-22 against
 * Anthropic's model table). Keyed like CLAUDE_CACHE_MIN_TOKENS, by (tier, major, minor);
 * a version outside the table has no price. Bedrock and Vertex are partner-priced and are
 * not covered. Add a row when Anthropic publishes one.
 */
const CLAUDE_PRICE_PER_MTOK: Readonly<Record<string, ClaudePrice>> = {
    'fable-5-0': { input: 10, output: 50 }, 'fable-5-1': { input: 10, output: 50 },
    'opus-4-6': { input: 5, output: 25 }, 'opus-4-7': { input: 5, output: 25 },
    'opus-4-8': { input: 5, output: 25 }, 'opus-5-0': { input: 5, output: 25 },
    'opus-5-5': { input: 4, output: 20 }, 'opus-5-6': { input: 4, output: 20 },
    'sonnet-4-6': { input: 3, output: 15 }, 'sonnet-5-0': { input: 2, output: 10 },
    'sonnet-5-5': { input: 2, output: 10 }, 'sonnet-5-6': { input: 2, output: 10 },
    'haiku-4-5': { input: 1, output: 5 },
    'haiku-5-5': { input: 0.10, output: 0.50, longContext: { above: 100_000, input: 0.50, output: 2.50 } },
};

/** Pre-scheme ids, keyed with any `-yyyymmdd` removed (same rule as the cache table). */
const CLAUDE_PRICE_PER_MTOK_LEGACY: Readonly<Record<string, ClaudePrice>> = {
    'claude-3-5-haiku': { input: 0.80, output: 4 },
};

/** List price for a Claude model id, or `undefined` when it is not documented. */
export function claudePricePerMTok(modelId: string | undefined | null): ClaudePrice | undefined {
    if (!modelId) return undefined;
    const legacyKey = modelId.replace(/-\d{8}$/, '');
    if (Object.hasOwn(CLAUDE_PRICE_PER_MTOK_LEGACY, legacyKey)) return CLAUDE_PRICE_PER_MTOK_LEGACY[legacyKey];
    const m = CLAUDE_CACHE_ID_RE.exec(modelId);
    if (!m) return undefined;
    const key = `${m[1]}-${m[2]}-${m[3] ?? '0'}`;
    return Object.hasOwn(CLAUDE_PRICE_PER_MTOK, key) ? CLAUDE_PRICE_PER_MTOK[key] : undefined;
}

/** Price of the newest documented model in a tier — the estimate when the concrete model is not known yet. */
export function newestClaudePrice(tier: ClaudeTier): ClaudePrice {
    const ids = Object.keys(CLAUDE_PRICE_PER_MTOK).map(k => `claude-${k}`);
    const newest = pickNewestClaude(ids, tier);
    // Every tier has at least one row, so `newest` is never null for a ClaudeTier.
    return CLAUDE_PRICE_PER_MTOK[newest!.slice('claude-'.length)];
}

/** USD cost of one call from its usage counts; the long-context rate applies to the whole call. */
export function claudeCallCostUsd(price: ClaudePrice, inputTokens: number, outputTokens: number): number {
    const rate = price.longContext && inputTokens > price.longContext.above ? price.longContext : price;
    return (inputTokens * rate.input + outputTokens * rate.output) / 1_000_000;
}

/**
 * First-party Claude id for an Amazon Bedrock model id, so capability checks
 * (thinking, default thinking, cache minimum) apply to it: strips a cross-region
 * prefix (`global.`, `us.`, `eu.`, `jp.`, `apac.`…), the `anthropic.` provider
 * prefix and a `-v1` / `-v1:0` version suffix. `us.anthropic.claude-haiku-4-5-20251001-v1:0`
 * → `claude-haiku-4-5-20251001`. An inference-profile ARN is read by its last path
 * segment. Ids that are not Bedrock Claude ids come back unchanged.
 */
export function bedrockToClaudeModelId(modelId: string): string {
    const tail = modelId.startsWith('arn:') ? modelId.slice(modelId.lastIndexOf('/') + 1) : modelId;
    const m = /^(?:[a-z]+\.)?anthropic\.(claude-.+?)(?:-v\d+(?::\d+)?)?$/.exec(tail);
    return m ? m[1] : modelId;
}

/**
 * Does this Claude model ship with a 1M input context window? Opus/Sonnet 4.6+
 * have it; older Claude models cap at ~200K per Anthropic defaults.
 *
 * Happens to track the same capability gate as adaptive thinking today —
 * if Anthropic releases a new feature that ships in Opus/Sonnet 4.6+ but
 * NOT the older 4.x line, this helper will match. If a future release
 * decouples these (e.g. 2M context in 5.0 only), split into its own
 * body at that time.
 */
export function claudeHas1MContext(modelId: string | undefined | null): boolean {
    return claudeSupportsAdaptiveThinking(modelId);
}

/**
 * Does the Claude Web Search tool's dynamic-filter variant
 * (`web_search_20260209`) work against this model? Same gate as
 * adaptive thinking — both are 4.5+/4.6+ features.
 */
export function claudeSupportsDynamicWebSearch(modelId: string | undefined | null): boolean {
    return claudeSupportsAdaptiveThinking(modelId);
}

// ── OpenAI ──────────────────────────────────────────────────────────────────

export interface OpenAIModelParts {
    /** 'gpt' for chat completion models; 'o' for reasoning models (o1, o3 …) */
    family: 'gpt' | 'o';
    major: number;
    minor: number;
    variant?: string;  // e.g. 'mini', 'pro', 'nano', 'deep-research'
}

/**
 * Parse OpenAI model IDs covering both GPT and o-series:
 *   - gpt-5.2            → { gpt, 5, 2 }
 *   - gpt-5.2-pro        → { gpt, 5, 2, pro }
 *   - gpt-5-mini         → { gpt, 5, 0, mini }
 *   - gpt-4o             → { gpt, 4, 0, o }
 *   - gpt-4o-mini        → { gpt, 4, 0, o-mini }
 *   - o3                 → { o, 3, 0 }
 *   - o3-deep-research   → { o, 3, 0, deep-research }
 *   - o1-mini            → { o, 1, 0, mini }
 */
export function parseOpenAIModel(id: string | undefined | null): OpenAIModelParts | null {
    if (!id) return null;
    // GPT pattern: gpt-{major}[.{minor}][-{variant}]
    let m = /^gpt-(\d+)(?:\.(\d+))?(?:-(.+))?$/.exec(id);
    if (m) {
        return {
            family: 'gpt',
            major: Number(m[1]),
            minor: m[2] ? Number(m[2]) : 0,
            variant: m[3],
        };
    }
    // o-series pattern: o{major}[-{variant}]
    m = /^o(\d+)(?:-(.+))?$/.exec(id);
    if (m) {
        return {
            family: 'o',
            major: Number(m[1]),
            minor: 0,
            variant: m[2],
        };
    }
    return null;
}

/**
 * Does this model take the reasoning request shape on Chat Completions:
 * `max_completion_tokens` instead of `max_tokens`, and no `temperature`?
 * True for GPT-5 and EVERY later major version, and for the o-series, so a new
 * release needs no code change. Reads the leading number only, not
 * `parseOpenAIModel`, because Azure deployment names are tenant-chosen (`gpt-6_eu`).
 */
export function openaiUsesReasoningParams(modelId: string | undefined | null): boolean {
    const id = modelId ?? '';
    if (/^o\d/.test(id)) return true;
    const major = /^gpt-(\d+)/.exec(id)?.[1];
    // `gpt-35-turbo` is Azure's spelling of GPT-3.5, not major version 35.
    return major !== undefined && major !== '35' && Number(major) >= 5;
}

/** Does the model take `max_completion_tokens`? The reasoning shape, plus gpt-4o. */
export function openaiUsesMaxCompletionTokens(modelId: string | undefined | null): boolean {
    return openaiUsesReasoningParams(modelId) || !!modelId?.startsWith('gpt-4o');
}

/** o-series models use a dedicated reasoning endpoint. */
export function openaiIsReasoningModel(modelId: string | undefined | null): boolean {
    const p = parseOpenAIModel(modelId);
    return p?.family === 'o';
}

// ── Gemini ──────────────────────────────────────────────────────────────────

export interface GeminiModelParts {
    major: number;
    minor: number;
    tier: 'pro' | 'flash' | 'ultra' | 'nano' | 'unknown';
    isPreview: boolean;
    isTts: boolean;
    /** True for `-flash-lite`, `-pro-lite`, etc. — weaker than the base
     *  tier, so `latest-flash` should prefer non-lite when both exist. */
    isLite: boolean;
}

/**
 * Parse Gemini model IDs. Google's naming has drifted over versions —
 * we canonicalize here:
 *   - gemini-3.1-pro-preview               → { 3, 1, pro, preview }
 *   - gemini-3-flash-preview               → { 3, 0, flash, preview }
 *   - gemini-3.1-flash-lite-preview        → { 3, 1, flash, preview, lite }
 *   - gemini-2.5-flash-preview-tts         → { 2, 5, flash, preview, tts }
 *   - gemini-3.1-flash-tts-preview         → { 3, 1, flash, preview, tts }
 *   - gemini-2.5-flash                     → { 2, 5, flash, ga }
 *   - gemini-2.5-flash-lite                → { 2, 5, flash, ga, lite }
 *
 * Google's own `-latest` aliases (`gemini-flash-latest`, `gemini-pro-latest`)
 * don't have a digit after `gemini-`, so they return null here — they're
 * handled as a short-circuit in `resolveLatestModel`.
 */
export function parseGeminiModel(id: string | undefined | null): GeminiModelParts | null {
    if (!id) return null;
    const m = /^gemini-(\d+)(?:\.(\d+))?(?:-(pro|flash|ultra|nano))?/.exec(id);
    if (!m) return null;
    const rest = id.slice(m[0].length);
    return {
        major: Number(m[1]),
        minor: m[2] ? Number(m[2]) : 0,
        tier: (m[3] ?? 'unknown') as GeminiModelParts['tier'],
        isPreview: /preview/.test(id),
        isTts: /tts/.test(rest) || /tts/.test(id),
        isLite: /\blite\b/.test(rest),
    };
}

/** Gemini 2.5+ supports extended thinking / reasoning (varies by tier). */
export function geminiSupportsThinking(modelId: string | undefined | null): boolean {
    const p = parseGeminiModel(modelId);
    if (!p) return false;
    // 2.5+ Pro/Flash have thinking. Older versions + nano/unknown tiers: no.
    if (p.tier !== 'pro' && p.tier !== 'flash') return false;
    return p.major > 2 || (p.major === 2 && p.minor >= 5);
}

// ── "Latest-tier" resolver ──────────────────────────────────────────────────
//
// Rather than hardcoding specific model IDs in settings ("claude-opus-4-7"),
// users can pick a symbolic tier ("latest-opus") and the resolver picks the
// newest model of that tier from the available list at runtime. When the
// provider ships a new release and the registry gets updated, users on
// "latest-*" automatically follow — no re-selection needed.
//
// The available-ids list is typically the hardcoded PROVIDER_MODELS entry
// for the provider, but can also be a live-fetched list from the provider's
// /models endpoint (see dynamicModelService when we add it).

export type ClaudeTier = 'opus' | 'sonnet' | 'haiku';
export type GeminiTier = 'pro' | 'flash' | 'ultra' | 'nano';
export type OpenAITier = 'gpt' | 'gpt-mini' | 'gpt-nano' | 'o';

/** Pick the newest Claude model of the given tier from a pool of IDs. */
export function pickNewestClaude(availableIds: string[], tier: ClaudeTier): string | null {
    const ranked = availableIds
        .map(id => ({ id, parts: parseClaudeModel(id) }))
        .filter((x): x is { id: string; parts: ClaudeModelParts } =>
            x.parts !== null && x.parts.tier === tier)
        .sort((a, b) => {
            if (a.parts.major !== b.parts.major) return b.parts.major - a.parts.major;
            return b.parts.minor - a.parts.minor;
        });
    return ranked[0]?.id ?? null;
}

/** Pick the newest Gemini model of the given tier from a pool of IDs.
 *  Excludes TTS + lite variants (lite is weaker than the base tier — users
 *  asking for `latest-flash` shouldn't silently get flash-lite just because
 *  it has a higher version number). */
export function pickNewestGemini(availableIds: string[], tier: GeminiTier): string | null {
    const ranked = availableIds
        .map(id => ({ id, parts: parseGeminiModel(id) }))
        .filter((x): x is { id: string; parts: GeminiModelParts } =>
            x.parts !== null && x.parts.tier === tier && !x.parts.isTts && !x.parts.isLite)
        .sort((a, b) => {
            if (a.parts.major !== b.parts.major) return b.parts.major - a.parts.major;
            if (a.parts.minor !== b.parts.minor) return b.parts.minor - a.parts.minor;
            // Prefer GA over preview at the same version
            if (a.parts.isPreview !== b.parts.isPreview) return a.parts.isPreview ? 1 : -1;
            return 0;
        });
    return ranked[0]?.id ?? null;
}

/** Pick the newest TTS-tagged Gemini model of the given tier — the inverse filter of
 *  `pickNewestGemini` (TTS-only). Google ships NO `*-tts-latest` server alias, so the
 *  narration path ranks the TTS previews locally instead (e.g. a future
 *  `gemini-3.5-flash-tts` auto-wins over `gemini-3.1-flash-tts-preview`). */
export function pickNewestGeminiTts(availableIds: string[], tier: 'pro' | 'flash'): string | null {
    const ranked = availableIds
        .map(id => ({ id, parts: parseGeminiModel(id) }))
        .filter((x): x is { id: string; parts: GeminiModelParts } =>
            x.parts !== null && x.parts.tier === tier && x.parts.isTts)
        .sort((a, b) => {
            if (a.parts.major !== b.parts.major) return b.parts.major - a.parts.major;
            if (a.parts.minor !== b.parts.minor) return b.parts.minor - a.parts.minor;
            if (a.parts.isPreview !== b.parts.isPreview) return a.parts.isPreview ? 1 : -1;
            return 0;
        });
    return ranked[0]?.id ?? null;
}

/** Pick the newest OpenAI model of the given tier from a pool of IDs. */
export function pickNewestOpenAI(availableIds: string[], tier: OpenAITier): string | null {
    const ranked = availableIds
        .map(id => ({ id, parts: parseOpenAIModel(id) }))
        .filter((x): x is { id: string; parts: OpenAIModelParts } => {
            if (!x.parts) return false;
            // Map requested tier to (family, variant-predicate)
            switch (tier) {
                case 'o': return x.parts.family === 'o' && !x.parts.variant;
                case 'gpt': return x.parts.family === 'gpt' && !x.parts.variant;
                case 'gpt-mini': return x.parts.family === 'gpt' && x.parts.variant === 'mini';
                case 'gpt-nano': return x.parts.family === 'gpt' && x.parts.variant === 'nano';
            }
        })
        .sort((a, b) => {
            if (a.parts.major !== b.parts.major) return b.parts.major - a.parts.major;
            return b.parts.minor - a.parts.minor;
        });
    return ranked[0]?.id ?? null;
}

/**
 * Resolve a symbolic `latest-*` model ID to the concrete newest model in
 * its tier from `availableIds`. Non-symbolic IDs pass through unchanged.
 * Returns `null` if a `latest-*` sentinel can't be resolved (caller should
 * fall back to a provider default).
 *
 * Examples:
 *   resolveLatestModel('claude', 'latest-opus', ['claude-opus-4-7', 'claude-opus-4-6'])
 *     → 'claude-opus-4-7'
 *   resolveLatestModel('claude', 'claude-opus-4-6', [...])
 *     → 'claude-opus-4-6' (passthrough)
 */
export function resolveLatestModel(
    provider: string,
    modelId: string | undefined | null,
    availableIds: string[],
): string | null {
    if (!modelId) return null;
    if (!modelId.startsWith('latest-')) return modelId;
    const tier = modelId.slice('latest-'.length);
    switch (provider.toLowerCase()) {
        case 'claude':
            if (tier === 'opus' || tier === 'sonnet' || tier === 'haiku') {
                return pickNewestClaude(availableIds, tier);
            }
            return null;
        case 'gemini':
            // TTS tiers (latest-flash-tts / latest-pro-tts): Google ships no
            // `*-tts-latest` server alias, so rank the TTS-tagged models locally.
            if (tier === 'flash-tts' || tier === 'pro-tts') {
                return pickNewestGeminiTts(availableIds, tier === 'pro-tts' ? 'pro' : 'flash');
            }
            if (tier === 'pro' || tier === 'flash' || tier === 'ultra' || tier === 'nano') {
                // Prefer Google's official `gemini-{tier}-latest` alias
                // when it appears in the pool — Google hot-swaps these with
                // 2-week notice as new releases land, which is strictly
                // better than our major/minor heuristic that guesses from
                // a static registry. Fall back to picking by parsed version
                // only when Google's alias isn't present (e.g. user's live
                // catalog didn't surface it).
                const googleAlias = `gemini-${tier}-latest`;
                if (availableIds.includes(googleAlias)) return googleAlias;
                return pickNewestGemini(availableIds, tier);
            }
            return null;
        case 'openai':
            if (tier === 'gpt' || tier === 'gpt-mini' || tier === 'gpt-nano' || tier === 'o') {
                return pickNewestOpenAI(availableIds, tier);
            }
            return null;
        default:
            return null;
    }
}

/**
 * Specialist-path helper: resolve a (possibly `latest-*`) model id to a
 * concrete one at call time. Mirrors the logic in CloudLLMService
 * constructor for specialists that construct their own HTTP requests
 * (YouTube video analysis, PDF multimodal, direct Gemini calls outside
 * the adapter). Returns the input unchanged when it's already concrete or
 * the sentinel can't be resolved (e.g. empty live cache + no matching
 * registry entry).
 *
 * Import from this module rather than duplicating the pool-selection
 * logic — keeps the "pick latest" contract unified across all Gemini /
 * Claude / OpenAI specialist surfaces.
 */
export function resolveSpecialistModel(
    provider: string,
    modelId: string,
    pools: { liveIds: string[] | null; staticIds: string[] },
): string {
    if (!modelId.startsWith('latest-')) return modelId;
    const available = pools.liveIds && pools.liveIds.length > 0
        ? pools.liveIds
        : pools.staticIds;
    return resolveLatestModel(provider, modelId, available) ?? modelId;
}

// ── Audio transcription (Azure OpenAI file upload) ──────────────────────────

/** Azure OpenAI Whisper retires on this date (checked 2026-11-29). */
export const AZURE_WHISPER_RETIREMENT_DATE = '2026-12-15';

export type TranscriptionModelFamily = 'whisper' | 'gpt-transcribe' | 'unknown';

/**
 * Family of a transcription model id or Azure deployment name. Deployment names are
 * user-chosen, so a custom name that says neither reads as `unknown`.
 */
export function transcriptionModelFamily(id: string | undefined | null): TranscriptionModelFamily {
    const name = (id ?? '').toLowerCase();
    // Checked first: `gpt-4o-transcribe-was-whisper` is the replacement, not Whisper.
    if (/gpt.*transcribe/.test(name)) return 'gpt-transcribe';
    return name.includes('whisper') ? 'whisper' : 'unknown';
}

/** Retirement facts for an Azure transcription deployment that is Whisper, else null. */
export function azureWhisperRetirement(
    deployment: string | undefined | null,
    now: Date = new Date(),
): { date: string; retired: boolean } | null {
    if (transcriptionModelFamily(deployment) !== 'whisper') return null;
    const date = AZURE_WHISPER_RETIREMENT_DATE;
    return { date, retired: now.getTime() >= Date.parse(`${date}T00:00:00Z`) };
}
