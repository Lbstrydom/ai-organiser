/**
 * Model catalog — single source of truth for model capabilities, defaults, and aliases.
 * When Azure deploys new models, add them here. No other file defines model metadata.
 */

import type { TaskType } from './taskTypes';
import { parseClaudeModel, type ClaudeModelParts } from '../services/adapters/modelCapabilities';

export interface ModelCapabilities {
	vision: boolean;
	tools: boolean;
	reasoning: boolean;
	maxContextK: number;
	dimensions?: number; // for embedding models
}

export type ModelId = string & { __brand?: 'ModelId' };

interface CatalogEntry {
	id: ModelId;
	name: string;
	provider: 'azure-claude' | 'azure-openai';
	capabilities: ModelCapabilities;
	/** Still resolvable (aliases, capability lookup) but no longer offered as a settings preset. */
	superseded?: boolean;
	/** A tenant may have no such deployment, or the model keeps data: a `latest-*` name or a
	 *  speed setting reaches it only once the person has chosen this exact model. */
	optIn?: boolean;
}

/** Catalog version — incremented when models are added/removed/renamed */
export const CATALOG_VERSION = '2026-12-22';

/**
 * Model ID aliases for migration (old → new).
 *
 * NOTE: the `text-embedding-3-small → text-embedding-3-large` alias is
 * deliberately ABSENT (plan §7 / NOTES Q5). Those two embedding models have
 * different vector dimensions (1536 vs 3072); aliasing them would silently
 * invalidate existing Voy indexes. They stay distinct, separately selectable
 * catalog entries.
 */
export const CATALOG_ALIASES: Record<string, ModelId> = {
	'claude-sonnet-4-5': 'claude-sonnet-4-6' as ModelId,
	'claude-opus-4-5': 'claude-opus-4-6' as ModelId,
	'claude-sonnet-45-reasoning': 'claude-sonnet-4-6' as ModelId,
	'whisper-1': 'whisper' as ModelId,
};

export const MODEL_CATALOG: CatalogEntry[] = [
	{
		id: 'claude-sonnet-4-6' as ModelId,
		name: 'Claude Sonnet 4.6',
		provider: 'azure-claude',
		superseded: true,
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-opus-4-6' as ModelId,
		name: 'Claude Opus 4.6',
		provider: 'azure-claude',
		superseded: true,
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-opus-4-7' as ModelId,
		name: 'Claude Opus 4.7',
		provider: 'azure-claude',
		superseded: true,
		// 1M context — deep research/audit over long PDF reports.
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-sonnet-5' as ModelId,
		name: 'Claude Sonnet 5',
		provider: 'azure-claude',
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-opus-5' as ModelId,
		name: 'Claude Opus 5',
		provider: 'azure-claude',
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-sonnet-5-5' as ModelId,
		name: 'Claude Sonnet 5.5',
		provider: 'azure-claude',
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-opus-5-5' as ModelId,
		name: 'Claude Opus 5.5',
		provider: 'azure-claude',
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-sonnet-5-6' as ModelId,
		name: 'Claude Sonnet 5.6',
		provider: 'azure-claude',
		optIn: true,
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-opus-5-6' as ModelId,
		// A Covered Model, hosted by Anthropic only: docs/features/azure-and-llm.md.
		name: 'Claude Opus 5.6 (keeps data at least 30 days)',
		provider: 'azure-claude',
		optIn: true,
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'claude-haiku-4-5' as ModelId,
		name: 'Claude Haiku 4.5',
		provider: 'azure-claude',
		superseded: true,
		capabilities: { vision: true, tools: true, reasoning: false, maxContextK: 200 },
	},
	{
		id: 'claude-haiku-5-5' as ModelId,
		name: 'Claude Haiku 5.5',
		provider: 'azure-claude',
		// The fast tier: a 200K window, unlike the 1M Sonnet and Opus entries.
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 200 },
	},
	{
		id: 'gpt-5.3-chat' as ModelId,
		name: 'GPT-5.3',
		provider: 'azure-openai',
		superseded: true,
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 128 },
	},
	{
		id: 'gpt-5.5' as ModelId,
		name: 'GPT-5.5',
		provider: 'azure-openai',
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 128 },
	},
	{
		id: 'gpt-6.2-sol' as ModelId,
		name: 'GPT-6.2 Sol',
		provider: 'azure-openai',
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'gpt-6.1-sol' as ModelId,
		name: 'GPT-6.1 Sol',
		provider: 'azure-openai',
		// ~1.05M-token context. Foundry retirement date: 2028-03-11.
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'gpt-6-luna' as ModelId,
		name: 'GPT-6 Luna',
		provider: 'azure-openai',
		capabilities: { vision: true, tools: true, reasoning: true, maxContextK: 1024 },
	},
	{
		id: 'gpt-5.4-nano' as ModelId,
		name: 'GPT-5.4 nano',
		provider: 'azure-openai',
		// Fast/cheap triage + classification tier — non-reasoning for speed.
		capabilities: { vision: true, tools: true, reasoning: false, maxContextK: 128 },
	},
	{
		id: 'text-embedding-3-large' as ModelId,
		name: 'Text Embedding 3 Large',
		provider: 'azure-openai',
		capabilities: { vision: false, tools: false, reasoning: false, maxContextK: 8, dimensions: 3072 },
	},
	{
		id: 'text-embedding-3-small' as ModelId,
		name: 'Text Embedding 3 Small',
		provider: 'azure-openai',
		capabilities: { vision: false, tools: false, reasoning: false, maxContextK: 8, dimensions: 1536 },
	},
	{
		id: 'whisper' as ModelId,
		name: 'Whisper',
		provider: 'azure-openai',
		capabilities: { vision: false, tools: false, reasoning: false, maxContextK: 0 },
	},
];

/** Synthetic fallback capabilities for unknown model IDs */
const UNKNOWN_MODEL_CAPABILITIES: ModelCapabilities = {
	vision: false,
	tools: false,
	reasoning: false,
	maxContextK: 8,
};

/** Pre-built Map for O(1) lookups by model ID */
const CATALOG_MAP = new Map<string, CatalogEntry>(MODEL_CATALOG.map(m => [m.id, m]));

/**
 * Get capabilities for a model ID. Returns synthetic fallback for unknown models.
 */
export function getCapabilities(modelId: string): ModelCapabilities {
	const entry = CATALOG_MAP.get(modelId);
	if (entry) return entry.capabilities;

	// Check aliases
	const aliased = CATALOG_ALIASES[modelId];
	if (aliased) {
		const aliasedEntry = CATALOG_MAP.get(aliased);
		if (aliasedEntry) return aliasedEntry.capabilities;
	}

	return { ...UNKNOWN_MODEL_CAPABILITIES };
}

/**
 * Get the provider type for a model ID.
 */
export function getProviderForModel(modelId: string): 'azure-claude' | 'azure-openai' | null {
	const entry = CATALOG_MAP.get(modelId);
	if (entry) return entry.provider;

	const aliased = CATALOG_ALIASES[modelId];
	if (aliased) {
		const aliasedEntry = MODEL_CATALOG.find(m => m.id === aliased);
		if (aliasedEntry) return aliasedEntry.provider;
	}

	return null;
}

/**
 * Check if a model ID is known in the catalog (including aliases).
 */
export function isKnownModel(modelId: string): boolean {
	return CATALOG_MAP.has(modelId) || modelId in CATALOG_ALIASES;
}

/**
 * Resolve a model ID through aliases. Returns the canonical ID.
 */
export function resolveModelId(modelId: string): ModelId {
	if (CATALOG_MAP.has(modelId)) return modelId as ModelId;
	return CATALOG_ALIASES[modelId] ?? modelId as ModelId;
}

/** Required capabilities per task type */
export const TASK_CAPABILITY_REQUIREMENTS: Record<TaskType, Partial<ModelCapabilities>> = {
	tagging: {},
	summarization: {},
	audit: { reasoning: true },
	research: { tools: true },
	chat: {},
	mermaid: {},
	embeddings: {},
	transcription: {},
};

/**
 * Settings-dropdown presets for an Azure model field, derived from the catalog
 * SSOT (a new model is a catalog edit). `chat` = azure-openai completion models,
 * `embedding` = azure-openai models with a vector dimension, `claude` = current
 * azure-claude models. Superseded entries are omitted. Azure deployment names are
 * tenant-chosen, so callers must still offer a custom/passthrough option.
 */
export function getAzureModelPresets(kind: 'chat' | 'embedding' | 'claude'): Array<{ id: string; name: string }> {
	if (kind === 'claude') return azureClaudeNewestFirst().filter(m => !m.superseded).map(toPreset);
	return MODEL_CATALOG
		.filter(m => m.provider === 'azure-openai' && !m.superseded)
		.filter(m => kind === 'embedding'
			? m.capabilities.dimensions !== undefined
			: m.capabilities.dimensions === undefined && m.capabilities.maxContextK > 0)
		.map(toPreset);
}

/**
 * Every Claude model the catalog knows, older ones included: what the "Claude
 * model" field offers, since a deployment may still serve an earlier model.
 */
export function getAzureClaudeModels(): Array<{ id: string; name: string }> {
	return azureClaudeNewestFirst().map(toPreset);
}

/** The ids a `latest-*` name may resolve to on Azure: an opt-in entry only when it was chosen. */
export function getAzureAutoClaudeIds(chosenModels: readonly string[] = []): string[] {
	return azureClaudeNewestFirst().filter(m => !m.optIn || chosenModels.includes(m.id)).map(m => m.id as string);
}

/** The opt-in models the person has put in the Azure Claude main model or a task model, by exact id. */
export function chosenAzureClaudeIds(settings: {
	cloudServiceType: string;
	cloudModel: string;
	taskModels?: Partial<Record<string, string>>;
}): string[] {
	const main = settings.cloudServiceType === 'azure-claude' ? [settings.cloudModel] : [];
	const named = new Set([...main, ...Object.values(settings.taskModels ?? {})]);
	return MODEL_CATALOG.filter(m => m.optIn && named.has(m.id)).map(m => m.id as string);
}

const toPreset = (m: CatalogEntry): { id: string; name: string } => ({ id: m.id as string, name: m.name });

/** Newest version first; Sonnet, then Opus, then Haiku within a version. */
function azureClaudeNewestFirst(): CatalogEntry[] {
	const rank = (m: CatalogEntry): [number, number, number] => {
		const parts = parseClaudeModel(m.id);
		const tier = parts?.tier === 'sonnet' ? 2 : parts?.tier === 'opus' ? 1 : 0;
		return [parts?.major ?? 0, parts?.minor ?? 0, tier];
	};
	return MODEL_CATALOG
		.filter(m => m.provider === 'azure-claude')
		.sort((a, b) => {
			const [x, y] = [rank(a), rank(b)];
			return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
		});
}

/**
 * Get the display name for a model ID.
 */
export function getModelDisplayName(modelId: string): string {
	const entry = CATALOG_MAP.get(modelId);
	return entry?.name ?? modelId;
}

/** Catalog `azure-claude` Opus ids, newest version first — derived from the
 *  MODEL_CATALOG SSOT (no loose hardcoding). An Opus version bump is a catalog
 *  edit, picked up here automatically. */
function azureClaudeOpusIdsNewestFirst(chosenModels: readonly string[]): string[] {
	return getAzureAutoClaudeIds(chosenModels).filter(id => parseClaudeModel(id)?.tier === 'opus');
}

/**
 * Depth-tier model resolver for the presentation Speed pill
 * (presentation-depth-controls D4). Returns a CONCRETE model id to use as a
 * per-call `modelOverride`, or `''` meaning "no upgrade — use the configured main
 * model". The returned id is the INPUT to `resolveModelOverride`, never sent raw.
 *
 *  - tier `'fast'` → `''` (always; Fast = your main model, no upgrade).
 *  - tier `'quality'`:
 *      - direct `claude` → `'latest-opus'` (the idiomatic sentinel;
 *        `resolveModelOverride` resolves it to the newest concrete claude-opus
 *        against the live/static pool — never dropped, a concrete opus always exists).
 *      - `azure-claude` → the newest catalog Opus PRESENT in `availableIds` (the
 *        tenant's actual deployments), so a tenant on opus-4-6 still gets Deep.
 *        `availableIds` non-empty but NO Opus → `''` (graceful Fast). `availableIds`
 *        EMPTY (live cache never refreshed — static catalog is NOT tenant truth) →
 *        the newest catalog Opus as an ATTEMPT (a genuinely-missing deployment then
 *        surfaces as a clear API error, not a silent downgrade).
 *      - other providers → `''`.
 */
export function resolveDepthModel(args: {
	adapterType: string;
	tier: 'fast' | 'quality';
	availableIds: string[];
	/** The model the main service runs, when known. */
	mainModel?: string;
	/** Opt-in models the person has chosen (`chosenAzureClaudeIds`). */
	chosenModels?: readonly string[];
}): string {
	const { adapterType, tier, availableIds, mainModel } = args;
	if (tier === 'fast') return '';
	// A chosen opt-in Opus is already the strongest; do not swap it for an older one.
	const main = CATALOG_MAP.get(mainModel ?? '');
	if (main?.optIn && parseClaudeModel(main.id)?.tier === 'opus') return '';
	if (adapterType === 'claude') return 'latest-opus';
	if (adapterType === 'azure-claude') {
		const opusNewestFirst = azureClaudeOpusIdsNewestFirst(args.chosenModels ?? []);
		if (availableIds.length === 0) return opusNewestFirst[0] ?? '';
		for (const id of opusNewestFirst) {
			if (availableIds.includes(id)) return id;
		}
		return '';
	}
	return '';
}
