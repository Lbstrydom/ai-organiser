/**
 * Feature registry — the single source of truth (SSOT) for feature gating (FT-1/FT-4).
 *
 * Every gating site (command registration, settings tab, command picker, owned
 * surfaces, chat-mode entries, background-service init) reads the SAME `FeatureId`
 * union + the ownership maps below. Adding a feature = one `FEATURE_REGISTRY` entry +
 * one i18n label/description + tagging its register-fn / section / leaf / surface with
 * the `id`. Display copy lives ONLY in i18n (the registry holds `labelKey`/`descKey`
 * paths, never literal strings — L1 dedup).
 *
 * Pure data module: no Obsidian/runtime imports beyond the `ChatMode` type. Gating
 * logic lives in `services/featureService.ts`.
 *
 * NOTE: `teardown` (FT-12 stop-on-toggle-off) is intentionally NOT a registry field — it
 * would couple this pure data module to the plugin runtime. It lives as `teardownFeature`
 * on `AIOrganiserPlugin`, invoked by `applyFeatureFlags` on toggle-off (Cluster B), mirroring
 * how command/surface wiring lives in sibling maps (REGISTER_BY_FEATURE) rather than here.
 */

import type { ChatMode } from '../ui/chat/ChatModeHandler';
import type { AIOrganiserSettings } from './settings';
import type { WorkflowStage, FeatureBoundary } from './workflowStages';

/** The exhaustive set of gateable features. Fail-closed: an id absent here is disabled. */
export type FeatureId =
    | 'provider'
    | 'tagging'
    | 'chat'
    | 'summarize'
    | 'translate'
    | 'smart-note'
    | 'presentation'
    | 'minutes'
    | 'audio-narration'
    | 'semantic-search'
    | 'visual-search'
    | 'research'
    | 'web-reader'
    | 'quick-peek'
    | 'canvas'
    | 'mermaid-chat'
    | 'flashcards'
    | 'digitisation'
    | 'sketch'
    | 'kindle'
    | 'newsletter'
    | 'notebooklm'
    | 'bases'
    | 'export'
    | 'embed-scan'
    | 'onedrive-link'
    | 'agent-index'
    | 'cloud-inventory'
    | 'cloud-offload'
    | 'inbox-sweep'
    | 'capture-inbox'
    | 'google-tasks-export'
    | 'ai-workspaces'
    | 'vault-upkeep'
    | 'folder-holds'
    | 'agent-connectors'
    | 'claude-import'
    | 'plaud-import';

export interface FeatureDef {
    id: FeatureId;
    /** i18n path into `t.features.*` — the SSOT for the toggle label (resolved by the Features UI). */
    labelKey: string;
    /** i18n path into `t.features.*` — the one-line "what it does" description. */
    descKey: string;
    /**
     * Primary workflow stage (shared taxonomy SSOT — `workflowStages.ts`). Drives the
     * feature's home for the settings projection (unless `core` wins, or `boundary`
     * floats it to Integrations). For `core` features the stage only ever feeds the
     * picker leaves they own (settings groups them under Core via the flag).
     */
    stage: WorkflowStage;
    /**
     * Declared trust/setup attributes (v1: `'external-account'` only). The presence of
     * `'external-account'` is the SOLE trigger for the settings "Integrations" float —
     * never an ad-hoc list. A local tool carries no boundary even if it relates to an
     * external product (Bases, NotebookLM). `readonly` — the registry is frozen (M6).
     */
    boundary?: readonly FeatureBoundary[];
    /** Features that must also be enabled (transitive). Acyclic — enforced by test. */
    requires: FeatureId[];
    /** Core features can't be disabled (toggle locked + "always on"). */
    core?: boolean;
    /** Default ON/OFF for the Lean default set (§5). */
    defaultOn: boolean;
    /**
     * A legacy `enable*` master switch this feature absorbs into `featureFlags` on
     * migration (FT-11). The flag then becomes the sole switch; the legacy field is
     * kept only as a back-compat read during migration.
     */
    absorbsLegacyFlag?: keyof AIOrganiserSettings;
}

/** Deep-freeze a feature definition (+ its `requires`/`boundary` arrays) so the SSOT can't be mutated. */
function freezeDef(f: FeatureDef): Readonly<FeatureDef> {
    return Object.freeze({
        ...f,
        requires: Object.freeze([...f.requires]) as FeatureId[],
        boundary: f.boundary ? Object.freeze([...f.boundary]) : undefined,
    });
}

/**
 * The registry (SSOT). Order within a cluster is the display order (heavy-use trio —
 * chat/research/presentation — sit first in their groups per §6, surfaced by the UI).
 * Deep-frozen — a static immutable source; no runtime code mutates it.
 */
export const FEATURE_REGISTRY: readonly Readonly<FeatureDef>[] = Object.freeze(([
    // ── Core (always on, locked — settings groups these under "Core" via the flag; the
    //    `stage` only feeds the picker leaves they own) ─────────────────────────────────
    { id: 'provider', labelKey: 'features.provider.label', descKey: 'features.provider.desc', stage: 'maintain', requires: [], core: true, defaultOn: true },
    { id: 'tagging', labelKey: 'features.tagging.label', descKey: 'features.tagging.desc', stage: 'refine', requires: [], core: true, defaultOn: true },
    { id: 'chat', labelKey: 'features.chat.label', descKey: 'features.chat.desc', stage: 'find', requires: [], core: true, defaultOn: true },
    // ── Capture (pull NEW content in) ─────────────────────────────────────────────────
    { id: 'research', labelKey: 'features.research.label', descKey: 'features.research.desc', stage: 'capture', requires: ['provider'], defaultOn: true },
    { id: 'web-reader', labelKey: 'features.web-reader.label', descKey: 'features.web-reader.desc', stage: 'capture', requires: ['provider'], defaultOn: false },
    // ── Create (produce a NEW artifact) ───────────────────────────────────────────────
    { id: 'summarize', labelKey: 'features.summarize.label', descKey: 'features.summarize.desc', stage: 'create', requires: ['provider'], defaultOn: true },
    { id: 'translate', labelKey: 'features.translate.label', descKey: 'features.translate.desc', stage: 'create', requires: ['provider'], defaultOn: true },
    { id: 'presentation', labelKey: 'features.presentation.label', descKey: 'features.presentation.desc', stage: 'create', requires: ['provider'], defaultOn: true },
    { id: 'minutes', labelKey: 'features.minutes.label', descKey: 'features.minutes.desc', stage: 'create', requires: ['provider'], defaultOn: true },
    { id: 'audio-narration', labelKey: 'features.audio-narration.label', descKey: 'features.audio-narration.desc', stage: 'create', requires: ['provider'], defaultOn: false },
    { id: 'canvas', labelKey: 'features.canvas.label', descKey: 'features.canvas.desc', stage: 'create', requires: ['provider'], defaultOn: false },
    { id: 'mermaid-chat', labelKey: 'features.mermaid-chat.label', descKey: 'features.mermaid-chat.desc', stage: 'create', requires: ['provider'], defaultOn: false },
    { id: 'flashcards', labelKey: 'features.flashcards.label', descKey: 'features.flashcards.desc', stage: 'create', requires: ['provider'], defaultOn: false },
    { id: 'sketch', labelKey: 'features.sketch.label', descKey: 'features.sketch.desc', stage: 'create', requires: [], defaultOn: false },
    { id: 'export', labelKey: 'features.export.label', descKey: 'features.export.desc', stage: 'create', requires: [], defaultOn: true },
    // ── Refine (mutate an EXISTING note) ──────────────────────────────────────────────
    { id: 'smart-note', labelKey: 'features.smart-note.label', descKey: 'features.smart-note.desc', stage: 'refine', requires: ['provider'], defaultOn: true },
    { id: 'digitisation', labelKey: 'features.digitisation.label', descKey: 'features.digitisation.desc', stage: 'refine', requires: ['provider'], defaultOn: false },
    // ── Find (retrieve / understand existing vault content) ───────────────────────────
    { id: 'semantic-search', labelKey: 'features.semantic-search.label', descKey: 'features.semantic-search.desc', stage: 'find', requires: ['provider'], defaultOn: true, absorbsLegacyFlag: 'enableSemanticSearch' },
    // Visual search is OPT-IN (D10): enabling is informed consent for page-image
    // transmission to the embedding backend (C18). Its consent/enable panel renders
    // inside the Semantic Search section UNGATED on this flag (C17) — only indexing,
    // retrieval, and teardown gate on it.
    { id: 'visual-search', labelKey: 'features.visual-search.label', descKey: 'features.visual-search.desc', stage: 'find', requires: ['semantic-search'], defaultOn: false },
    { id: 'quick-peek', labelKey: 'features.quick-peek.label', descKey: 'features.quick-peek.desc', stage: 'find', requires: ['provider'], defaultOn: false },
    // ── Maintain (vault hygiene + admin; local tools, no external account) ────────────
    { id: 'bases', labelKey: 'features.bases.label', descKey: 'features.bases.desc', stage: 'maintain', requires: [], defaultOn: false },
    { id: 'notebooklm', labelKey: 'features.notebooklm.label', descKey: 'features.notebooklm.desc', stage: 'maintain', requires: [], defaultOn: false },
    { id: 'embed-scan', labelKey: 'features.embed-scan.label', descKey: 'features.embed-scan.desc', stage: 'maintain', requires: [], defaultOn: false },
    // Agent index: a deterministic, privacy-scoped note index for AI coding tools. No LLM, no network.
    { id: 'agent-index', labelKey: 'features.agent-index.label', descKey: 'features.agent-index.desc', stage: 'find', requires: [], defaultOn: false },
    // ── Integrations float (external-account boundary → settings "Integrations"; stage
    //    'capture' keeps them under Capture in the picker — the declared divergence) ─────
    { id: 'kindle', labelKey: 'features.kindle.label', descKey: 'features.kindle.desc', stage: 'capture', boundary: ['external-account'], requires: [], defaultOn: false },
    { id: 'newsletter', labelKey: 'features.newsletter.label', descKey: 'features.newsletter.desc', stage: 'capture', boundary: ['external-account'], requires: ['provider'], defaultOn: false, absorbsLegacyFlag: 'newsletterEnabled' },
    // OneDrive link is a LOCAL tool (reads the local OneDrive-synced folder, optionally
    // accepts a manually-pasted share URL) — never authenticates to a remote Microsoft
    // account, so it carries no `boundary` despite the name (mirrors bases/notebooklm).
    { id: 'onedrive-link', labelKey: 'features.onedrive-link.label', descKey: 'features.onedrive-link.desc', stage: 'capture', requires: [], defaultOn: false },
    // Drive folder inventory talks to the user's own Apps Script (external account) and only reads file names.
    { id: 'cloud-inventory', labelKey: 'features.cloud-inventory.label', descKey: 'features.cloud-inventory.desc', stage: 'capture', boundary: ['external-account'], requires: [], defaultOn: false },
    // Drive offload moves a large vault file into the user's Drive for desktop folder and rewrites its references; it needs the inventory's pairs and script.
    // Inbox sweep sends note text to the user's AI provider after an exclusion guard; every item is reviewed before anything is written.
    { id: 'inbox-sweep', labelKey: 'features.inbox-sweep.label', descKey: 'features.inbox-sweep.desc', stage: 'refine', requires: ['provider'], defaultOn: false },
    // Capture inbox: the clarify step before the sweep. Makes raw captures readable (text first), proposes a title, tags and folder; the original is touched only after you accept.
    { id: 'capture-inbox', labelKey: 'features.capture-inbox.label', descKey: 'features.capture-inbox.desc', stage: 'refine', requires: ['provider'], defaultOn: false },
    // One-way export of approved sweep tasks to the user's own Google Tasks list through their own Apps Script.
    { id: 'google-tasks-export', labelKey: 'features.google-tasks-export.label', descKey: 'features.google-tasks-export.desc', stage: 'refine', boundary: ['external-account'], requires: ['inbox-sweep'], defaultOn: false },
    // Vault upkeep: an optional scheduler that PROPOSES (index, Drive inventories, attachments) and never changes your notes.
    // Connect an AI app: guided help for Claude Desktop, Codex and command-line agents, plus a vault map for chat projects.
    { id: 'agent-connectors', labelKey: 'features.agent-connectors.label', descKey: 'features.agent-connectors.desc', stage: 'find', requires: ['agent-index'], defaultOn: false },
    // AI workspaces: per-project sharing allow-list, instructions and context packs for a Claude or ChatGPT project. Nothing is sent by the plugin.
    { id: 'ai-workspaces', labelKey: 'features.ai-workspaces.label', descKey: 'features.ai-workspaces.desc', stage: 'create', requires: ['agent-index'], defaultOn: false },
    // Import from Claude: copies new Markdown and text files from a Google Drive for desktop folder into a vault inbox folder (desktop only, reads the folder, never changes it).
    { id: 'claude-import', labelKey: 'features.claude-import.label', descKey: 'features.claude-import.desc', stage: 'capture', requires: [], defaultOn: false },
    // Import Plaud meetings: pick new recordings from the Plaud CLI and import the raw transcript into the inbox, or link one to an existing inbox note (desktop only).
    { id: 'plaud-import', labelKey: 'features.plaud-import.label', descKey: 'features.plaud-import.desc', stage: 'capture', requires: [], defaultOn: false },
    { id: 'vault-upkeep', labelKey: 'features.vault-upkeep.label', descKey: 'features.vault-upkeep.desc', stage: 'maintain', requires: [], defaultOn: false },
    // Releasable holds: an optional end (date or finished project) on a protected folder, and a "still needed?" review.
    { id: 'folder-holds', labelKey: 'features.folder-holds.label', descKey: 'features.folder-holds.desc', stage: 'maintain', requires: [], defaultOn: false },
    { id: 'cloud-offload', labelKey: 'features.cloud-offload.label', descKey: 'features.cloud-offload.desc', stage: 'maintain', requires: ['cloud-inventory'], defaultOn: false },
] as FeatureDef[]).map(freezeDef));

/** O(1) lookup by id. */
export const FEATURE_BY_ID: Readonly<Record<FeatureId, FeatureDef>> = Object.freeze(
    Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, f])) as Record<FeatureId, FeatureDef>,
);

/**
 * Settings-tab section id → owning FeatureId (FT-4, 1:1 sections only). Keys are the
 * `createCollapsibleSection`/`createSubCollapsibleSection` ids in `AIOrganiserSettingTab`.
 * Shared-host sections (translate→Interface, smart-note/presentation→AI Chat,
 * flashcards→Export) are intentionally ABSENT — those features gate via leaves/commands,
 * not section ownership (FT-9). A feature may own >1 section (provider, minutes, export).
 */
export const SECTION_FEATURE: Readonly<Partial<Record<string, FeatureId>>> = Object.freeze({
    'your-ai': 'provider',
    'ai-provider': 'provider',
    'specialist-providers': 'provider',
    'tagging': 'tagging',
    'summarization': 'summarize',
    'meeting-minutes': 'minutes',
    'sub-audio': 'minutes',
    'ai-chat': 'chat',
    'sub-audio-narration': 'audio-narration',
    'sub-digitisation': 'digitisation',
    'sub-sketch': 'sketch',
    'sub-kindle': 'kindle',
    'sub-semantic-search': 'semantic-search',
    'sub-canvas': 'canvas',
    'sub-mermaid': 'mermaid-chat',
    'sub-research': 'research',
    'sub-bases': 'bases',
    'sub-notebooklm': 'notebooklm',
    'sub-newsletter': 'newsletter',
    'sub-export': 'export',
    'sub-brand': 'export',
    'sub-agent-index': 'agent-index',
    'sub-cloud-inventory': 'cloud-inventory',
    'sub-inbox-sweep': 'inbox-sweep',
    'sub-capture-inbox': 'capture-inbox',
    'sub-google-tasks': 'google-tasks-export',
    'sub-projects': 'google-tasks-export',
    'sub-ai-workspaces': 'ai-workspaces',
    'sub-vault-upkeep': 'vault-upkeep',
    'sub-find-embeds': 'embed-scan',
    'sub-agent-connectors': 'agent-connectors',
    'sub-claude-import': 'claude-import',
    'sub-plaud-import': 'plaud-import',
});

/**
 * Features with NO picker command whose settings panel is deliberately HOSTED inside
 * another feature's section (so it has no SECTION_FEATURE entry of its own). The
 * completeness tests treat these as reachable. `visual-search` (C17,
 * azure-capability-completion-v2): its consent/enable panel must be visible BEFORE the
 * feature is enabled, so it renders ungated inside the semantic-search section — an own
 * SECTION_FEATURE mapping would hide the consent UI whenever the feature is off.
 */
export const SECTION_HOSTED_FEATURES: readonly FeatureId[] = Object.freeze(['visual-search', 'folder-holds']);

/** Always-rendered, ungated child sections owned by no feature (R3-H4). */
export const INFRA_SECTIONS: readonly string[] = Object.freeze([
    'advanced',           // Configuration
    'sub-quick-commands', // Quick commands (configurable picker Pinned)
    'sub-interface',      // Language & Interface
    'sub-mobile',         // Mobile
    'sub-protected-folders', // Protected folders (F1; a safety setting, not a feature toggle)
]);

/**
 * Concrete owned-surface registration id → FeatureId (FT-4). View types + the editor
 * gutter only. The editor context-menu is NOT here (Gemini-G2): `registerContextMenu`
 * stays unconditionally registered and gates each contributed item inline.
 */
export const SURFACE_FEATURE: Readonly<Partial<Record<string, FeatureId>>> = Object.freeze({
    'tag-network': 'tagging',
    'related-notes': 'semantic-search',
    'mermaid-staleness': 'mermaid-chat',
});

/**
 * Chat-mode → owning FeatureId (FT-4 / R3-H3). `note`/`vault`/`free` are core and
 * unmapped (always present); `research`/`presentation`/`highlight` are gated.
 */
export const CHATMODE_FEATURE: Readonly<Partial<Record<ChatMode, FeatureId>>> = Object.freeze({
    research: 'research',
    presentation: 'presentation',
    highlight: 'smart-note',
});
