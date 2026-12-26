/**
 * Content Size Policy — single source of truth for chunking/truncation
 * decisions across the plugin.
 *
 * Replaces scattered `isContentTooLarge` checks + inline char comparisons
 * in `summarizeCommands`, `DocumentHandlingController`, multi-source truncation.
 *
 * Thresholds here are QUALITY limits — the point at which one-shot LLM
 * output quality degrades — not provider HARD limits (those still belong in
 * `tokenLimits.ts` and are used for actual API safety).
 *
 * See docs/plans/large-content-ingestion.md for rationale.
 */

import { getMaxContentChars, getMaxContentCharsForModel, knownInputTokens } from './tokenLimits';

/** Auto-chunk at 40K chars (≈ 10-page dense Latin article) for summarization.
 *  Below this, one-shot summaries are comparable to chunked quality. Above,
 *  measurable degradation — the model loses middle-of-content detail. */
export const QUALITY_CHUNK_THRESHOLD_SUMMARIZATION = 40_000;

/** The longest text read in one call for a summary. Reading whole was measured up to 149K characters. */
export const WHOLE_READ_MAX_CHARS = 200_000;

/** The companies whose models all have a known large window. Others (a router, a local server) may run a small one. */
const WHOLE_READ_SURFACES: ReadonlySet<string> = new Set(['claude', 'openai', 'gemini', 'azure-claude', 'azure-openai']);

/** Tokens a summary call needs beside the source: the instructions and the answer. */
const WHOLE_READ_OVERHEAD_TOKENS = 10_000;

/** Minutes gets a higher threshold — transcripts are looser content and
 *  the minutes pipeline already has structured extraction per chunk. */
export const QUALITY_CHUNK_THRESHOLD_MINUTES = 48_000;

/** Attached documents (Minutes context docs, multi-source docs). */
export const QUALITY_CHUNK_THRESHOLD_DOCUMENT = 40_000;

/** Hierarchical reduction fires above this chunk count. 4 chunks can be
 *  combined in a single reduce call; more than 4 benefits from an
 *  intermediate merge layer. Matches existing `HIERARCHICAL_THRESHOLD` in
 *  minutesService (kept in sync). */
export const HIERARCHICAL_CHUNK_THRESHOLD = 4;

/** Hierarchical threshold (in chars) for each content type — the point
 *  above which the flat map-reduce must use intermediate merge passes. */
export const QUALITY_HIERARCHICAL_THRESHOLD_SUMMARIZATION = 120_000;
export const QUALITY_HIERARCHICAL_THRESHOLD_MINUTES = 192_000;

/** When content exceeds this, we warn the user before kicking off the
 *  pipeline — cost/time concern warrants a heads-up. Not a blocking check. */
export const CHUNKING_WARNING_THRESHOLD = 500_000;

/** Tokens reserved for system + prompt + output per LLM call. Used to
 *  decide whether the fast model's context window can accommodate a given
 *  chunk size plus prompt overhead. */
export const PROMPT_BUDGET_TOKENS = 2_000;

export type ContentType = 'summarization' | 'minutes' | 'document' | 'translation';
export type ChunkStrategy = 'direct' | 'chunk' | 'hierarchical';

export interface ContentAssessment {
    strategy: ChunkStrategy;
    estimatedChunks: number;
    qualityChunkChars: number;
    /** Set only when a fast model is available + its context window can
     *  accommodate qualityChunkChars + PROMPT_BUDGET_TOKENS. Callers pass
     *  this as SummarizeOptions.modelOverride on map-phase calls. */
    mapModelOverride?: string;
    /** Set when content.length > CHUNKING_WARNING_THRESHOLD — caller should
     *  surface a pre-flight Notice about cost/time. */
    warningMessage?: string;
}

/**
 * Resolve the effective quality chunk threshold (in chars) for a content
 * type. Priority: user override (future setting) → content-type default.
 */
export function getQualityChunkThreshold(
    contentType: ContentType,
    settings: { qualityChunkThresholdChars?: number } = {},
): number {
    if (typeof settings.qualityChunkThresholdChars === 'number'
        && settings.qualityChunkThresholdChars >= 10_000
        && settings.qualityChunkThresholdChars <= 200_000) {
        return settings.qualityChunkThresholdChars;
    }
    switch (contentType) {
        case 'minutes': return QUALITY_CHUNK_THRESHOLD_MINUTES;
        case 'document': return QUALITY_CHUNK_THRESHOLD_DOCUMENT;
        case 'summarization':
        case 'translation':
        default:
            return QUALITY_CHUNK_THRESHOLD_SUMMARIZATION;
    }
}

/** Hierarchical reduce threshold (in chars) for a content type. */
export function getHierarchicalThreshold(contentType: ContentType): number {
    return contentType === 'minutes'
        ? QUALITY_HIERARCHICAL_THRESHOLD_MINUTES
        : QUALITY_HIERARCHICAL_THRESHOLD_SUMMARIZATION;
}

/**
 * Estimate characters per token for a given model + optional content sample.
 * Keyed by model family (Claude/GPT/LLaMA) — tokenization differences are
 * model-family-specific, not provider-specific. CJK ≈ 2, code ≈ 3,
 * Latin ≈ 4 (default).
 */
export function estimateCharsPerToken(modelId: string, sampleText?: string): number {
    if (sampleText && sampleText.length > 200) {
        const sample = sampleText.slice(0, 2000);
        const cjkCount = (sample.match(/[一-鿿぀-ゟ゠-ヿ가-힯]/g) || []).length;
        if (cjkCount / sample.length > 0.2) return 2;
        // Code-heavy heuristic: many braces + semicolons relative to length
        const codeCount = (sample.match(/[{};()[\]<>]/g) || []).length;
        if (codeCount / sample.length > 0.05) return 3;
    }
    // Default Latin approximation — consistent with getMaxContentChars()
    void modelId; // reserved for future family-specific overrides
    return 4;
}

/**
 * True when a long text to summarise can go to the model in one call: the company and its room are known and the text
 * fits. Its prompt then asks for coverage of the whole text (`isLongSource`), which is what made whole reading better
 * than the split. Anything unknown is split.
 */
export function readsWhole(text: string, provider: string, model?: string): boolean {
    if (text.length > WHOLE_READ_MAX_CHARS || !WHOLE_READ_SURFACES.has(provider)) return false;
    const tokens = knownInputTokens(provider, model);
    return tokens !== null && text.length <= (tokens - WHOLE_READ_OVERHEAD_TOKENS) * estimateCharsPerToken(provider, text);
}

/** A source long enough that its summary prompt must ask for coverage from beginning to end. */
export function isLongSource(text: string): boolean {
    return text.length > QUALITY_CHUNK_THRESHOLD_SUMMARIZATION;
}

/**
 * Core assessment — decides direct / chunk / hierarchical strategy + whether
 * a fast model can cover the map phase.
 *
 * @param text       content to be processed
 * @param contentType which thresholds apply
 * @param provider    main LLM provider (for fallback)
 * @param settings    plugin settings subset (fast-model preference, overrides)
 */
export function assessContent(
    text: string,
    contentType: ContentType,
    provider: string,
    settings: {
        useHaikuForFastTasks?: boolean;
        cloudServiceType?: string;
        cloudModel?: string;
        qualityChunkThresholdChars?: number;
        azureFastModel?: { openai?: string; claude?: string };
    } = {},
): ContentAssessment {
    const charsPerToken = estimateCharsPerToken(provider, text);
    const qualityChunkChars = getQualityChunkThreshold(contentType, settings);
    const hierarchicalChars = getHierarchicalThreshold(contentType);

    let strategy: ChunkStrategy = 'direct';
    let estimatedChunks = 1;
    const whole = contentType === 'summarization' && settings.qualityChunkThresholdChars === undefined
        && readsWhole(text, provider, settings.cloudModel);
    if (!whole && text.length > hierarchicalChars) {
        strategy = 'hierarchical';
        estimatedChunks = Math.ceil(text.length / qualityChunkChars);
    } else if (!whole && text.length > qualityChunkChars) {
        strategy = 'chunk';
        estimatedChunks = Math.ceil(text.length / qualityChunkChars);
    }

    const mapModelOverride = resolveFastModel(provider, settings, qualityChunkChars, charsPerToken);

    const warningMessage = text.length > CHUNKING_WARNING_THRESHOLD
        ? `Large content (${(text.length / 1000).toFixed(0)}K chars, ~${estimatedChunks} sections) — this may take several minutes and incur higher API cost.`
        : undefined;

    return {
        strategy,
        estimatedChunks,
        qualityChunkChars,
        mapModelOverride,
        warningMessage,
    };
}

/**
 * Returns a fast-model ID suitable for the map phase, or undefined if no
 * fast model is safely usable.
 *
 * Currently only Claude has a cheap/fast variant (Haiku) with significant
 * cost/latency improvement vs the main Sonnet. Non-Claude providers use
 * their configured model for both map and reduce (no-op).
 *
 * Capability check: the fast model's context window must be >= chunk size
 * + prompt overhead. If not (e.g. a future 64K-window fast model), falls
 * back to undefined (orchestrator uses main model for map — no failure).
 */
function resolveFastModel(
    provider: string,
    settings: {
        useHaikuForFastTasks?: boolean;
        cloudServiceType?: string;
        azureFastModel?: { openai?: string; claude?: string };
    },
    chunkChars: number,
    charsPerToken: number,
): string | undefined {
    const surface = settings.cloudServiceType ?? provider;

    // Azure surfaces (Phase 3): the fast/triage model is a CONCRETE tenant
    // deployment NAME the user enters (never a `latest-*` sentinel — Azure
    // deployments don't resolve sentinels). Surface-matched: azure-openai →
    // `azureFastModel.openai`, azure-claude → `azureFastModel.claude`. Empty
    // (H4) → undefined: no fast routing, no regression. NOTE: the chunk
    // map-phase passes this as `modelOverride`; on azure-openai
    // *deployment-based* routing `blockOverride` drops it (the URL is
    // deployment-pinned), so the map phase still uses the main deployment
    // there — graceful, no error. The high-volume TAGGING path routes through
    // a dedicated triage service (azureTriageRouting) that works in BOTH modes.
    if (surface === 'azure-openai' || surface === 'azure-claude') {
        const dep = resolveAzureFastDeployment(surface, settings.azureFastModel);
        if (!dep) return undefined;
        const fastContextTokens = getMaxContentCharsForModel(provider, dep) / charsPerToken;
        const requiredTokens = (chunkChars / charsPerToken) + PROMPT_BUDGET_TOKENS;
        if (fastContextTokens < requiredTokens) return undefined;
        return dep;
    }

    if (!settings.useHaikuForFastTasks) return undefined;
    if (surface !== 'claude') return undefined;

    // Haiku latest sentinel — resolved at adapter-build time via modelRegistry.
    // We don't hardcode the concrete version here.
    const fastModel = 'latest-haiku';

    // Capability check: claude haiku's 200K window should handle our chunk
    // size easily but guard against future model changes.
    const fastContextTokens = getMaxContentCharsForModel(provider, fastModel) / charsPerToken;
    const requiredTokens = (chunkChars / charsPerToken) + PROMPT_BUDGET_TOKENS;
    if (fastContextTokens < requiredTokens) return undefined;

    return fastModel;
}

/**
 * Surface-matched Azure fast/triage deployment name (Phase 3).
 *
 * Pure helper (no context-window guard) used by both `resolveFastModel` (chunk
 * map phase, with guard) and the tagging triage route (`azureTriageRouting`).
 * azure-openai → `openai`, azure-claude → `claude`; any other surface or an
 * unset/blank value → `undefined` (no fast routing).
 */
export function resolveAzureFastDeployment(
    cloudServiceType: string | undefined,
    azureFastModel: { openai?: string; claude?: string } | undefined,
): string | undefined {
    if (!azureFastModel) return undefined;
    const dep = cloudServiceType === 'azure-openai'
        ? azureFastModel.openai
        : cloudServiceType === 'azure-claude'
            ? azureFastModel.claude
            : undefined;
    const trimmed = (dep ?? '').trim();
    return trimmed || undefined;
}

/**
 * True when content definitely exceeds the provider's hard limit and
 * MUST be chunked (vs quality-threshold chunking which is a preference).
 * This is the original semantics of `isContentTooLarge()` — kept as a
 * thin re-export for call sites that explicitly need the hard-limit check.
 */
export function exceedsProviderHardLimit(content: string, provider: string): boolean {
    return content.length > getMaxContentChars(provider);
}
