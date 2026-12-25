import { logger } from '../utils/logger';
import { normaliseAutoFetchMins } from './intervalOptions';
import { normaliseFolderHolds, type FolderHolds } from './folderHolds';
import { isMeetingConsent, type MeetingConsent } from '../services/meetingPipeline/meetingConsent';
import { AZURE_DEFAULT_CLAUDE_HEAVY_MODEL, AZURE_DEFAULT_CLAUDE_MODEL, AZURE_DEFAULT_GPT_MODEL } from './azureDefaults';
import { LanguageCode } from '../services/types';
import { AdapterType } from '../services/adapters';
import { SupportedLanguage, DEFAULT_LANGUAGE } from '../i18n';
import { DEFAULT_MAX_DOCUMENT_CHARS, DEFAULT_MULTI_SOURCE_MAX_DOCUMENT_CHARS, OversizedBehavior, MinutesStyle, DEFAULT_MINUTES_STYLE, MEDIA_SIZE_WARN_BYTES, DEFAULT_RECORDING_FOLDER, AZURE_SPEECH_MAX_SPEAKERS_MIN, AZURE_SPEECH_MAX_SPEAKERS_MAX } from './constants';
import type { KindleSyncState } from '../services/kindle/kindleTypes';
import type { AiStatusProperty } from './aiStatus';
import { FEATURE_REGISTRY, type FeatureId } from './features';
import { isResumeIntent, type ResumeIntent } from './resumeIntent';
import { normaliseContexts } from '../services/inboxSweep/sweepContexts';
import { isFeatureEnabled } from '../services/featureService';
import { isInsideOrEqual, normalisePath, resolveProtectedFolders } from './protectedPaths';
import { normaliseShareFolders } from '../services/aiWorkspaces/aiShareScope';
import { normaliseHandbacks, type HandbackRecord } from '../services/aiWorkspaces/handbackJournal';
import { normaliseChatMap } from '../services/aiWorkspaces/handoffMatch';
import { normaliseLive, normaliseRevocations, normaliseWorkspaces, readableDestination, type PendingRevocation, type WorkspaceRecord } from '../services/aiWorkspaces/workspaceRecord';
import { normaliseLiveStatus, type LiveStatus } from '../services/aiWorkspaces/liveStatus';
import { normaliseParaRoots, type ParaRoot } from '../services/projects/paraRoots';
import { isValidDue, normaliseRoutingRules, normaliseTasksLists, type RoutingRule, type TasksListConfig } from '../services/inboxSweep/tasksRouting';
import type { SweepItemKind } from '../services/prompts/sweepPrompts';
import type { AzureCapabilityId, AzureCapabilityChoice } from '../services/azure/azureCapabilities';
import type { VisualProbeResult } from '../services/visualEmbedding/azureCohereV4ImageProbe';
import type { ApprovalRecord, Disposition, Filing, SweepLedger } from '../services/inboxSweep/sweepLedger';
import type { ReportedItems } from '../services/inboxSweep/sweepItemIdentity';
import type { Proposal, RunSummary } from '../services/upkeep/upkeepTasks';
import { DEFAULT_AUDIO_MODE, deriveAudioMode, type NewsletterAudioMode } from '../services/newsletter/newsletterAudioMode';
import { parseTemplateProfile, type TemplateProfile } from '../services/slideTemplate/templateTypes';
import { DEFAULT_READ_MODE, isReadMode, type NewsletterReadMode } from '../services/newsletter/newsletterReadMode';
import { normaliseCleanupDays, normaliseWhenBehind, type WhenBehind } from '../services/newsletter/catchUp/catchUpTypes';

// Per-provider settings storage - API keys and models persist when switching providers
export interface ProviderSettings {
    apiKey?: string;
    model?: string;
}

export interface ProviderSettingsMap {
    openai?: ProviderSettings;
    gemini?: ProviderSettings;
    deepseek?: ProviderSettings;
    aliyun?: ProviderSettings;
    claude?: ProviderSettings;
    groq?: ProviderSettings;
    vertex?: ProviderSettings;
    openrouter?: ProviderSettings;
    bedrock?: ProviderSettings;
    requesty?: ProviderSettings;
    cohere?: ProviderSettings;
    grok?: ProviderSettings;
    mistral?: ProviderSettings;
    'openai-compatible'?: ProviderSettings;
    'azure-claude'?: ProviderSettings;
    'azure-openai'?: ProviderSettings;

}

// Legacy interface kept for backward compatibility during migration
export interface ProviderApiKeys {
    openai?: string;
    gemini?: string;
    deepseek?: string;
    aliyun?: string;
    claude?: string;
    groq?: string;
    vertex?: string;
    openrouter?: string;
    bedrock?: string;
    requesty?: string;
    cohere?: string;
    grok?: string;
    mistral?: string;
    'openai-compatible'?: string;
}

/** One vault folder paired with one Drive folder. */
export interface CloudInventoryPair {
    id: string;
    /** Vault folder the hub note belongs to ('' = the vault root) */
    vaultFolder: string;
    /** Drive folder ID (not a link) */
    driveFolderId: string;
    label?: string;
    /** Where the hub note goes: beside the folder (default) or inside it */
    placement: 'beside' | 'inside';
    /** Desktop only: the matching folder inside Drive for desktop (used by large-file offload) */
    localMountFolder?: string;
}

/** What the last connection test learned. */
export interface CloudInventoryTestResult {
    ok: boolean;
    /** Hash of the configuration that was tested; a changed configuration makes the result stale */
    configHash: string;
    at: string;
    scriptVersion?: number;
    rootsHash?: string;
}

export interface AIOrganiserSettings {
    serviceType: 'local' | 'cloud';
    localEndpoint: string;
    localModel: string;
    localServiceType?: 'ollama' | 'lm_studio' | 'localai' | 'openai_compatible';
    cloudEndpoint: string;
    cloudApiKey: string;
    cloudModel: string;
    cloudServiceType: AdapterType;
    // Per-provider settings storage - keys and models persist when switching providers
    providerSettings: ProviderSettingsMap;
    // Legacy field - kept for backward compatibility during migration
    providerApiKeys?: ProviderApiKeys;
    excludedFolders: string[];
    language: LanguageCode;
    interfaceLanguage: SupportedLanguage;
    replaceTags: boolean;
    enableTaxonomyGuardrail: boolean;    // Validate theme/discipline against taxonomy after LLM response
    autoAddNovelDisciplines: boolean;    // Auto-add novel disciplines to taxonomy.md
    maxTags: number;                     // Maximum number of tags to generate
    autoEnsureNoteStructure: boolean;    // Ensure References/Pending Integration sections after commands
    debugMode: boolean;
    // Web Summarization Settings
    enableWebSummarization: boolean;
    summaryLength: 'brief' | 'standard' | 'detailed';
    summaryLanguage: string;
    includeSummaryMetadata: boolean;
    defaultSummaryPersona: string;       // Default persona ID for summarization
    enableStudyCompanion: boolean;       // Create study companion notes alongside summaries
    // Transcript Settings
    saveTranscripts: 'none' | 'file';    // Whether to save full transcripts
    transcriptFolder: string;            // Subfolder for transcript files (under pluginFolder)
    // Advanced Summarization Settings
    summarizeTimeoutSeconds: number;     // Timeout for summarization requests (default: 120s)
    // Multi-source document settings
    multiSourceMaxDocumentChars: number; // Default: 100000
    multiSourceOversizedBehavior: 'truncate' | 'full' | 'ask'; // Default: 'full'
    // Meeting Minutes Settings
    minutesOutputFolder: string;         // Folder for meeting minutes notes
    /** Folder for transcript-only notes produced by the Transcribe Audio command (plan F3, R3 H4) */
    transcriptOutputFolder: string;
    minutesDefaultTimezone: string;      // Default timezone for meetings
    minutesStyle: MinutesStyle;          // Minutes output style (Phase 2 TRA)
    minutesObsidianTasksFormat: boolean; // Add actions as Obsidian Tasks
    minutesGTDOverlay: boolean;              // GTD-style action classification overlay
    enableSpeakerLabelling: boolean;          // LLM speaker-labelling pre-pass (Phase 4 TRA)
    audioDiarisationProvider: 'none' | 'assemblyai' | 'deepgram' | 'azure-speech'; // Diarisation provider (v2: 'deepgram'; azure-audio plan adds 'azure-speech'; 'assemblyai' reserved)
    deepgramApiKey?: string;             // Deepgram key — transient; migrated to SecretStorage on save
    maxDocumentChars: number;            // Minutes: max document size before truncation
    oversizedDocumentBehavior: 'truncate' | 'full' | 'ask'; // Minutes: oversized behavior
    // Export Settings (DOCX/PPTX)
    exportOutputFolder: string;          // Folder for exported documents
    exportFontFace: string;              // Font family for PPTX/DOCX exports
    exportFontSize: number;              // Body font size in points (10–18)
    exportColorScheme: string;           // Preset name or 'custom'
    exportPrimaryColor: string;          // Hex (no #) — used when exportColorScheme = 'custom'
    exportAccentColor: string;           // Hex (no #) — used when exportColorScheme = 'custom'
    exportMinFontBody: number;           // Universal min-font floor (pt) for body text on export
    exportMinFontCaption: number;        // Universal min-font floor (pt) for captions on export
    exportMinFontTable: number;          // Universal min-font floor (pt) for table text on export
    // Flashcard Settings
    flashcardFolder: string;             // Subfolder for flashcard exports (under pluginFolder)
    flashcardProvider: 'main' | AdapterType;  // LLM provider for flashcards ('main' = use main provider)
    flashcardModel: string;                    // Model override for flashcard provider (empty = provider default)
    // Plugin Folder Settings (unified structure)
    pluginFolder: string;                // Main plugin folder (contains Config, Transcripts, Flashcards)
    outputRootFolder: string;            // Root folder for generated output (empty = use pluginFolder)
    configFolderPath: string;            // Subfolder for config files (under pluginFolder)
    lastSummarizeSource: 'note' | 'url' | 'pdf' | 'youtube' | 'audio';

    // === CHAT EXPORT SETTINGS ===
    chatExportFolder: string;           // Subfolder under pluginFolder for chat exports
    aichatRefinementPasses: 1 | 2;       // Number of refinement passes in presentation build
    aichatBrandToggleDefault: boolean;   // Whether brand toggle is on by default
    presentationGroundWebSearch: boolean; // LLM-ground presentation web-search queries in attached notes + prompt (sends note-derived terms to the search provider)
    presentationPlanMode: 'storyline' | 'direct'; // The create panel's last Plan choice: 'storyline' drafts an outline to review first, 'direct' makes the slides straight away. Remembered per user.
    // Per-role model selection for the consultant pipeline (plan Cluster B). Each value is a
    // provider id (CloudServiceType) or null = "Main" (use the configured main provider). The
    // concrete model resolves via the capability resolver + latest-* sentinel (so it can't rot).
    presentationModelRoles: { storyboardGenerator: string | null; independentCritic: string | null; slideDesigner?: string | null };
    // Slide designer framework (docs/features/presentation.md): the master switch (default off,
    // byte-identical when off) and optional per-member overrides of its resolved defaults.
    presentationDesignerFramework: boolean;
    presentationDesignerOverrides: Record<string, unknown>;
    presentationOutputFolder: string;    // Subfolder under pluginFolder for presentation exports (HTML/PPTX)
    presentationBrandGuidelinesPath: string; // DEPRECATED (Plan B): read-only migration source for brandFolderPath; no UI
    // === BRAND FIDELITY (Plan B) ===
    brandFolderPath: string;             // Vault folder holding brand-guidelines.md + logo-*.png + icons/
    onBrandByDefault: boolean;           // Apply the brand theme to exports by default
    // Own PowerPoint template (docs/features/presentation.md): default off, byte-identical when off.
    slideTemplateEnabled: boolean;
    slideTemplatePath: string;           // Vault path of the user's .potx / .pptx
    slideTemplateProfile: TemplateProfile | null; // The confirmed layout matching; null until the user confirms it
    presentationExportEngine: 'structured-ir'; // Only the structured-IR engine remains (legacy HTML retired 2026-06; migrateOldSettings coerces stored 'html-legacy')
    // Slides side-rail workspace layout (per-device UI prefs). railWidthPx is the
    // user's RAW chosen width — clamped only at apply time so a large-monitor
    // preference survives a temporary open on a small screen.
    presLayout: {
        railCollapsed: boolean;
        railWidthPx: number;       // raw; default 360 (= PRES_RAIL_DEFAULT_PX)
        filmstripCollapsed: boolean;
    };

    // === CHAT PERSISTENCE & PROJECTS ===
    chatRootFolder: string;              // Root folder for conversations and projects (default: 'AI Chat')
    enableChatPersistence: boolean;      // Auto-save conversations to vault
    chatAutoCompaction: boolean;         // Smart compaction vs hard truncation
    chatRetentionDays: number;           // Auto-prune inbox conversations (0 = never)

    // === CANVAS SETTINGS ===
    canvasOutputFolder: string;         // Subfolder under pluginFolder
    webReaderOutputFolder: string;      // Subfolder under pluginFolder for Web Reader notes
    canvasOpenAfterCreate: boolean;     // Open canvas file after creation
    canvasEnableEdgeLabels: boolean;    // Use LLM for edge labels (Investigation Board)
    canvasUseLLMClustering: boolean;    // Use LLM for cluster grouping (Cluster Board)

    // === MERMAID CHAT SETTINGS (Phase 4) ===
    mermaidChatIncludeNoteContext: boolean;   // Send current note heading path to LLM
    mermaidChatIncludeBacklinks: boolean;     // Include backlink titles in context
    mermaidChatIncludeRAG: boolean;           // Use semantic search context (requires enableSemanticSearch)
    mermaidChatRAGChunks: number;             // Number of RAG chunks to include (1-10)
    mermaidChatStalenessNotice: boolean;      // Show notice when diagram may be stale after note edits
    mermaidChatStalenessGutter: boolean;      // Show gutter indicator next to stale diagrams
    mermaidChatGenerateAltText: boolean;      // Auto-generate alt text on PNG export
    mermaidChatExportTheme: 'default' | 'dark' | 'forest' | 'neutral';  // Theme for SVG/PNG render
    mermaidChatExportScale: number;           // PNG pixel density multiplier (1-4)
    
    // === SEMANTIC SEARCH SETTINGS ===
    enableSemanticSearch: boolean;       // Master toggle for semantic search features
    
    // Embedding Provider Configuration
    // Note: Claude does not offer embedding APIs, so it's not a valid embedding provider
    embeddingProvider: 'openai' | 'gemini' | 'ollama' | 'openrouter' | 'cohere' | 'voyage' | 'local-onnx';
    embeddingModel: string;              // e.g., 'text-embedding-3-small', 'nomic-embed-text'
    embeddingApiKey: string;             // May differ from chat API key
    embeddingEndpoint: string;           // For local providers (Ollama URL)
    /** Opt-in consent for the local ONNX embedding fallback (npm-audit-remediation
     *  plan, Cluster 4). Default false — the @xenova/transformers -> onnxruntime-web
     *  -> protobufjs chain has a critical unpatched RCE-class vulnerability; this
     *  gate narrows exploitability from "silent auto-fallback for anyone without a
     *  cloud key" to "explicit opt-in after a plain-language risk disclosure". Read
     *  ONLY by resolveLocalOnnxEmbeddingService() / classifyEmbeddingAvailability()
     *  — never re-checked ad-hoc elsewhere. See docs/dependency-accepted-risks.md. */
    enableLocalOnnxEmbeddings: boolean;
    
    // Indexing Options
    autoIndexNewNotes: boolean;          // Auto-index notes on create/modify
    useSharedExcludedFolders: boolean;   // Use same excluded folders as tagging
    indexExcludedFolders: string[];      // Folders to skip during indexing (when not using shared)
    maxChunksPerNote: number;            // Limit chunks per note (default: 10)
    askBeforeWholeNotes: boolean;        // Search was on before whole notes were taken in: a new index asks first
    chunkSize: number;                   // Characters per chunk (default: 2000)
    chunkOverlap: number;                // Overlap characters (default: 200)
    /** Index TEXT extracted from a note's Office-XML attachments (docx/xlsx/pptx/txt/rtf/csv/xls)
     *  so they're semantically searchable. Off by default (azure-capability-completion-v2 Phase 1). */
    indexAttachmentText: boolean;
    /** Per-note cumulative cap on attachment text indexed (chars). A WORK cap, not just storage. */
    maxAttachmentCharsPerNote: number;

    // Visual search (azure-capability-completion-v2 Phases 5–7) — the Cohere v4 page-image lane.
    /** Cached image-capability probe result (C3/DP-2). `needs-retry` results are NEVER persisted (CA2). */
    azureVisualImageProbe: VisualProbeResult | null;
    /** Visual index output dimension — PINNED at index creation (D2); changing it = visual rebuild. */
    visualEmbeddingDim: number;
    /** C5 — rendered page images may go to the active VISION LLM at synthesis. Default false (consent). */
    allowVisualSynthesisImages: boolean;
    /** C18 — matching page TEXT snippets may go to the active LLM during RAG. Named in the enable consent. */
    allowVisualPageTextInRag: boolean;
    /** C7/G3 — hard cap on visual pages embedded per attachment (denial-of-wallet bound). */
    maxVisualPagesPerAttachment: number;
    /** C2/M5 — RPM pacing for the Cohere-native backend (Azure backend uses the per-deployment pacer). */
    cohereVisualRpm: number;

    // Search & RAG Settings
    enableVaultChat: boolean;            // Enable Chat with Vault (RAG) - Phase 2
    ragContextChunks: number;            // How many chunks to include in context (default: 5)
    ragIncludeMetadata: boolean;         // Include file path, headings in context
    relatedNotesCount: number;           // How many related notes to show (default: 15)

    // === OBSIDIAN BASES INTEGRATION ===
    enableStructuredMetadata: boolean;   // Use structured frontmatter properties for Bases
    includeModelInMetadata: boolean;     // Track which LLM model was used
    autoDetectContentType: boolean;      // Auto-classify content type
    /** Where the AI's processing mark is kept: the shared `status` (default, unchanged) or the plugin-owned `aio-status` (opt-in) */
    aiStatusProperty: AiStatusProperty;

    // Mobile Settings
    mobileProviderMode: 'auto' | 'cloud-only' | 'custom';
    mobileFallbackProvider: AdapterType;
    mobileFallbackModel: string;
    mobileCustomEndpoint: string;
    mobileIndexingMode: 'disabled' | 'read-only' | 'full';
    mobileIndexSizeLimit: number;        // Max index size (MB) before skipping load

    // === NOTEBOOKLM INTEGRATION ===
    notebooklmSelectionTag: string;      // Tag to mark notes for export (default: 'notebooklm')
    notebooklmExportFolder: string;      // Root folder for pack exports (under pluginFolder)
    /**
     * After export action — what happens to the selection tag once a NotebookLM
     * source pack is exported. UX-09: 'keep' was added in April 2026 because
     * users building persistent collections were having their selection erased
     * on every export. New installs default to 'keep'; existing users keep
     * whatever value they already have stored (passive default-merge migration —
     * no active rewrite of stored 'clear' values).
     */
    notebooklmPostExportTagAction: 'keep' | 'clear' | 'archive';
    notebooklmExportFormat: 'text' | 'pdf';  // 'text' = clean .txt (default); 'pdf' = legacy jsPDF

    // Content settings (apply to both text and PDF formats)
    notebooklmIncludeFrontmatter: boolean;
    notebooklmIncludeTitle: boolean;

    // PDF-specific generation settings (only used when notebooklmExportFormat === 'pdf')
    notebooklmPdfPageSize: 'A4' | 'Letter' | 'Legal';
    notebooklmPdfFontName: string;
    notebooklmPdfFontSize: number;

    // === YOUTUBE SETTINGS ===
    // Gemini-native YouTube processing (more reliable than transcript scraping)
    youtubeGeminiApiKey: string;         // Dedicated Gemini key for YouTube (uses main key if provider is Gemini)
    youtubeGeminiModel: string;          // Gemini model for YouTube (default: latest-flash — auto-tracks newest)

    // === PDF SETTINGS ===
    // PDF processing requires multimodal models (Claude or Gemini only)
    pdfProvider: 'claude' | 'gemini' | 'auto';  // Which provider to use for PDFs
    pdfApiKey: string;                   // Dedicated API key for PDF provider (empty = use main key if compatible)
    pdfModel: string;                    // Model to use for PDF processing

    // === AUDIO TRANSCRIPTION SETTINGS ===
    // Whisper API for audio transcription (OpenAI or Groq)
    audioTranscriptionApiKey: string;    // Dedicated key for transcription (uses main key if provider supports Whisper)
    /** Which transcription provider to use. `openai-gpt-audio` is a bounded short-clip
     *  STT option (wav/mp3 only, NO timestamps — plan D7/G1/G2), private/BYO only. */
    audioTranscriptionProvider: 'openai' | 'groq' | 'openai-gpt-audio';

    // === RECORDING SETTINGS ===
    autoTranscribeRecordings: boolean;    // Auto-transcribe recordings under 25MB
    suggestSpeakerNamesFromConversation: boolean; // Suggest speaker names from the transcript text after acoustic diarization (default off)
    embedAudioInNote: boolean;            // Embed audio file link in note alongside transcript
    recordingQuality: 'speech' | 'high'; // 64kbps (speech) or 128kbps (high quality)
    postRecordingStorage: 'ask' | 'keep-original' | 'keep-compressed' | 'delete'; // What to do with raw audio after transcription

    // === KINDLE SETTINGS ===
    kindleOutputFolder: string;              // Subfolder under pluginFolder (default: 'Kindle')
    kindleAmazonRegion: string;              // Amazon domain suffix (default: 'com')
    kindleAutoTag: boolean;                  // Run AI tagging after import (default: true)
    kindleHighlightStyle: 'blockquote' | 'callout' | 'bullet';  // How highlights render
    kindleGroupByColor: boolean;             // Group highlights by color (default: false)
    kindleIncludeCoverImage: boolean;        // Embed cover image in note (default: true)
    kindleSyncState: KindleSyncState;        // Persisted sync state for differential sync
    // NOTE: Bright Data API key and Amazon cookies stored in SecretStorage, not here

    // === RESEARCH ASSISTANT SETTINGS ===
    researchProvider: 'tavily' | 'brightdata-serp' | 'claude-web-search';
    researchOutputFolder: string;
    researchPreferredSites: string;
    researchExcludedSites: string;
    researchDefaultOutput: 'cursor' | 'section' | 'pending';
    researchIncludeCitations: boolean;
    // Phase 3: Usage guardrails
    enableResearchUsageGuardrails: boolean;
    researchMonthlyBudgetUsd: number;
    researchWarnThresholdPercent: number;
    researchBlockAtLimit: boolean;
    // Phase 3: Quality scoring
    enableResearchQualityScoring: boolean;
    // Phase 3: Academic mode
    researchCitationStyle: 'numeric' | 'author-year';
    // Phase 3: Vault pre-check
    enableResearchVaultPrecheck: boolean;
    researchVaultPrecheckMinSimilarity: number;
    // Phase 3: Multi-perspective
    enableResearchPerspectiveQueries: boolean;
    researchPerspectivePreset: 'balanced' | 'critical' | 'historical' | 'custom';
    researchCustomPerspectives: string;
    // Claude Web Search settings
    researchClaudeMaxSearches: number;              // Max searches per request (cost control)
    researchClaudeUseDynamicFiltering: boolean;     // Dynamic filtering (requires Claude 4.6)
    // Phase 3: Feature-flagged (Track B)
    enableResearchStreamingSynthesis: boolean;
    enableResearchZoteroIntegration: boolean;
    researchZoteroCollection: string;

    // === SMART DIGITISATION SETTINGS (Phase 3) ===
    digitiseDefaultMode: 'auto' | 'handwriting' | 'diagram' | 'whiteboard' | 'mixed';  // Default digitisation mode
    digitiseMaxDimension: number;         // Max image dimension for vision LLM (default: 1536px)
    digitiseImageQuality: number;         // JPEG quality 0.1-1.0 (default: 0.85)

    // === SKETCH PAD SETTINGS (Phase 4) ===
    sketchOutputFolder: string;           // Where sketch PNG files are saved
    sketchAutoDigitise: boolean;          // Auto-run digitise command after saving
    sketchDefaultPenColour: string;       // Default pen color
    sketchDefaultPenWidth: number;        // Default pen width (1-8)

    // === MEDIA COMPRESSION SETTINGS (Phase 5) ===
    offerMediaCompression: 'always' | 'large-files' | 'never';  // When to offer vault replacement after processing
    mediaCompressionThreshold: number;    // Size threshold (bytes) for 'large-files' mode

    // === PERSONA SCHEMA VERSION ===
    // Tracks which generation of default persona config files the user has.
    // Bumped when default personas change — triggers config file migration on next load.
    personaSchemaVersion: number;

    // === REVIEWED EDITS ===
    enableReviewedEdits: boolean;                // Show diff preview before modifying notes (default: true)

    // === LLM AUDIT SETTINGS ===
    enableLLMAudit: boolean;                     // Feature flag for optional LLM audit layer (default: false)
    auditProvider: 'main' | AdapterType;         // Which provider to use for audit calls (default: 'main')
    auditModel: string;                          // Model override for audit provider (empty = provider default)

    // === QUICK PEEK SETTINGS ===
    quickPeekProvider: 'main' | AdapterType;     // Which provider to use for quick peek triage (default: 'main')
    quickPeekModel: string;                      // Model override for quick peek provider (empty = provider default)

    // === CLAUDE THINKING MODE ===
    // Controls adaptive thinking for Claude Opus 4.6
    claudeThinkingMode: 'standard' | 'adaptive';  // standard = no thinking, adaptive = Claude decides when to think
    /** One-time guard (presentation-depth-controls D3): flip a persisted
     *  `claudeThinkingMode === 'adaptive'` (the prior default — overwhelmingly the
     *  persisted-default rather than a deliberate choice) → `'standard'` ONCE, then
     *  set this guard so a later DELIBERATE re-enable (persisted with the guard
     *  already true) is never re-flipped. Defaults to FALSE so the guard can never
     *  persist ahead of the flip via the DEFAULT_SETTINGS merge (mirrors
     *  azureModelDefaultsV3). */
    thinkingDefaultOffV1: boolean;
    /** One-shot: the brand folder has been seeded from the old guidelines path. */
    brandFolderSeededV1: boolean;

    // === FEATURE TOGGLES (outer feature flags — distinct from inner enable* configs) ===
    /** Per-feature on/off. Absent/undefined entries resolve to the registry's defaultOn (FT-3 coalesce). */
    featureFlags: Partial<Record<FeatureId, boolean>>;
    /** Once-only marker for the first-run "new Features section" Notice (L2). */
    featuresIntroShown: boolean;

    // === PROTECTED FOLDERS (F1) ===
    /** Folders the plugin never modifies, renames, trashes or creates inside. Empty = no protection
     *  (byte-identical behaviour). Vault-relative paths chosen by the user; see core/protectedPaths.ts. */
    protectedFolders: string[];
    /** True when a stored protected list could not be read at all: automatic and bulk clean-up pauses until the user reconciles it. */
    protectedListUnreadable: boolean;
    /** The stored protected list as it was, when some of it could not be read (null otherwise). Kept for recovery. */
    protectedListRejected: unknown;
    /** Optional end conditions and review clock per protected folder (feature `folder-holds`). The list above is what is enforced. */
    folderHolds: FolderHolds;
    /** Show a small shield next to protected folders in the file explorer. A read-only indicator of the
     *  user's own protection, so it defaults to on; inert (no observer, no DOM edits) when the list is empty. */
    showProtectedFolderShield: boolean;

    // === ONBOARDING ===
    /** ISO time a feature's setup wizard was finished, keyed by setup id (e.g. 'agent-index').
     *  Separates an untouched default from a deliberately accepted one; health is derived, never stored. */
    featureSetupCompletedAt: Record<string, string>;

    // === ATTACHMENT HELPER (F2, extends Find embeds) ===
    /** Files at or above this size (MB) get the "large" badge and filter chip. */
    attachmentLargeFileMB: number;
    /** Files above this size (MB) are skipped by the opt-in duplicate analysis ("not analysed"). */
    attachmentDuplicateMaxMB: number;
    /** Heading "Link to note" appends the attachment embed under. */
    attachmentLinkHeading: string;
    /** Offer "Remove the link and delete" on kept files. Edits notes (always previewed); default off. */
    attachmentAllowLinkRemoval: boolean;

    // === AGENT INDEX (F3) ===
    /** Where the index is written (vault-relative; a dot-folder Obsidian does not index). */
    agentIndexOutputPath: string;
    /** Folders the index covers. Empty = the whole vault. */
    agentIndexIncludeFolders: string[];
    /** Folders kept out of the index entirely (their names never appear in it). */
    agentIndexExcludeFolders: string[];
    /** `off` = only on demand; `on-change` = rebuild shortly after notes change. */
    agentIndexAutoRebuild: 'off' | 'on-change';
    /** Opt-in free text: note aliases. */
    agentIndexIncludeAliases: boolean;
    /** Opt-in free text: H1 and H2 headings. */
    agentIndexIncludeHeadings: boolean;
    /** Opt-in free text: frontmatter keys the user names (other keys are never exported). */
    agentIndexFrontmatterKeys: string[];
    /** Opt-in: export the text of links to notes that do not exist. */
    agentIndexExportUnresolvedLinks: boolean;
    /** AI sharing allow-list: Area or project folders whose notes may be shared with an AI app. Empty = nothing (default deny). */
    aiShareFolders: string[];
    /** When on, the connector and vault map also honour the allow-list (default off: existing connector users see no change). */
    aiShareRequireOptIn: boolean;
    /** Where context packs are written (a plugin output root, never shared back). */
    aiWorkspacePackFolder: string;
    /** Workspace records by project or Area id (chat projects, context sources, packs made). */
    aiWorkspaces: Record<string, WorkspaceRecord>;
    /** Default folder (absolute, inside Google Drive for desktop, outside the vault) offered when a live pack is turned on. Writes outside the vault. */
    aiWorkspaceLiveFolder: string;
    /** Quiet minutes after the last change before a live pack is rebuilt (1-60). */
    aiWorkspaceLiveDelayMinutes: number;
    /** Import from Claude: the folder (absolute, inside Google Drive for desktop, outside the vault) new files are copied FROM. Read only. */
    claudeImportSourceFolder: string;
    /** Import from Claude: the vault folder the copies are created in (best inside an inbox folder, so the capture inbox sees them). */
    claudeImportDestination: string;
    /** Import from Claude: the largest file copied, in KB (16-4096). A larger file is refused, never cut. */
    claudeImportMaxKB: number;
    /** Import from Claude: seconds a file must stay unchanged before it is copied (5-600). */
    claudeImportStabilitySeconds: number;
    /** Import from Claude: minutes between automatic looks while Obsidian is open (0 = only when you ask; otherwise 2-240). */
    claudeImportAutoMinutes: number;
    /** Import from Claude: the computer that imports (set when the folder is chosen there). Other computers do not import. */
    claudeImportDeviceId: string;
    /** Import Plaud meetings: the vault folder new recordings are imported into (best an inbox folder). */
    plaudImportFolder: string;
    /** Import Plaud meetings: days to look back when nothing has been imported yet (1-365). */
    plaudLookbackDays: number;
    /** Import Plaud meetings: the Node program that runs the Plaud CLI (empty = find it automatically). */
    plaudNodePath: string;
    /** Import Plaud meetings: the Plaud CLI program file, dist/index.js (empty = find it automatically). */
    plaudCliEntry: string;
    /** Import Plaud meetings: the computer that imports (set by the first manual run). Other computers do not import. */
    plaudImportDeviceId: string;
    /** Import Plaud meetings: what a recording is imported as. `transcript` (default) = Plaud's own transcript text; `audio` = the audio file, transcribed by the capture inbox with your own provider; `auto` = Plaud's transcript when it has one, the audio only when it has none. */
    plaudImportAs: 'transcript' | 'audio' | 'auto';
    /** Plaud meeting pipeline: look for new recordings on a timer (listing only, never importing). On by default, but it runs only while Import Plaud meetings is on AND set up (`plaudSetupVerifiedAt`). */
    plaudAutoCheck: boolean;
    /** ISO time the Plaud connection last proved itself (the setup test, a manual check or a list that worked); null = never. The scheduled check waits for it. */
    plaudSetupVerifiedAt: string | null;
    /** Plaud meeting pipeline: minutes between scheduled checks (30, 60, 120, 360, 720 or 1440). */
    plaudAutoCheckIntervalMins: number;
    /** Plaud meeting pipeline: transcribe and write a meeting or voice note for every imported recording. Default off; turning it on is the consent. */
    plaudAutoProcess: boolean;
    /** Plaud meeting pipeline: who the audio and text were approved to go to (provider, host, deployment; never a key). null = not consented. */
    plaudAutoProcessConsent: MeetingConsent | null;
    /** Meeting actions: the names the person appears as in an Actions list. The first is the one written. */
    meetingMyNames: string[];
    /**
     * Plaud meeting pipeline: name `Speaker N` labels from the conversation (grounded, one call to the already-consented LLM) before the
     * minutes are written. Default on: it only acts while the opt-in pipeline runs, and it sends nothing to a new recipient.
     */
    meetingNameSpeakers: boolean;
    /**
     * Meeting pipeline: a transcribed meeting waits until the person says who was there (`people/meetingNamesService.ts`). Default off.
     * Meetings that already wait keep waiting when it is turned off.
     */
    meetingNamesFirst: boolean;
    /** Meeting pipeline: slides and documents can be added to a meeting note as context (`meetingDocs/`). Default off. */
    meetingDocuments: boolean;
    /** Meeting documents: a team's shared task list can be compared with the talk (`meetingDocs/taskListRun.ts`). Default off. */
    meetingTaskList: boolean;
    /** Meeting pipeline: the Teams, Zoom or Meet transcript of a call can be added to the note of its recording (`callTranscripts.ts`). Default off. */
    meetingAddTranscript: boolean;
    /** Meeting pipeline, with meetingReadWhole: say what changed after a meeting (owners, dates, done, new actions, notes to keep). Default off. */
    meetingNoteChanges: boolean;
    /** Meeting pipeline, with meetingNoteChanges: each part of a meeting can be told in full or in brief, chosen in the Update window (`meetingParts.ts`). Default off. */
    meetingPartCoverage: boolean;
    /**
     * Plaud meeting pipeline: use Plaud's own transcript when it has one, and transcribe the audio only when it has none. Default off. The
     * text goes to the already-consented LLM; no speech provider is asked.
     */
    meetingUsePlaudTranscript: boolean;
    meetingTranscriptCorrections: string[]; // Lines of `wrong -> right` fixed in every new meeting transcript, or bare spelling hints; empty = off
    meetingKnownPeople: string[]; // People who are in meetings with you: hints for speaker naming and Azure spelling; grows with named speakers
    /**
     * Meeting pipeline: make meeting notes from transcripts that Teams, Zoom or Meet exported (.vtt, .docx, .txt), one chosen file at a
     * time. Default off. Needs automatic processing and its consent; only the already-consented LLM is asked.
     */
    meetingTranscriptImport: boolean;
    /**
     * Meeting pipeline: every recording and exported transcript placed in `meetingInboxFolder` becomes a meeting note on the importing
     * computer. Default off; turning it on asks first. Needs automatic processing and its consent, not `meetingTranscriptImport`.
     */
    meetingInboxEnabled: boolean;
    /** Meeting pipeline: the folder it watches. Files are read, never moved or deleted; it may not overlap an inbox folder. */
    meetingInboxFolder: string;
    meetingSummaryStyle: 'classic' | 'sections'; // Layout of a newly generated meeting summary; 'classic' (default) is today's glance, unchanged
    /** Meeting pipeline: write the minutes and actions from the whole transcript in one call, with the words behind each action. Default off. */
    meetingReadWhole: boolean;
    /** Meeting pipeline, with meetingReadWhole: the detailed minutes follow what the meeting did (decided, consulted, informed, follow-up), with an agenda line. Default off. */
    meetingNoteFunctions: boolean;
    /** Meeting pipeline, with meetingNoteFunctions: a new meeting note is laid out for a quick read (Bottom line, Decided, Still open, Next steps). Default off; a note keeps its layout in its own `aio-layout` property. */
    meetingExecLayout: boolean;
    /** A meeting note laid out in levels (In short, Decided, Still open, Actions, folded Topics). Off by default; needs what the brief layout needs. */
    meetingLevelsLayout: boolean;
    /** Review meeting actions: the choices Someday and Project… on the person's own actions. Default off. */
    meetingActionChoices: boolean;
    /** Meeting actions: the Google Tasks list for sent actions ('' = the main list). */
    meetingActionsListId: string;
    /** Meeting actions: the Google Tasks list for waiting-for items ('' = the same list). */
    meetingWaitingListId: string;
    /** Meeting actions: put an Obsidian link to the note in each Google task's notes (it shares the vault name and note path with the Google account). */
    meetingActionsNoteLink: boolean;
    /** "Help me file notes": the filing window, the File step on the waiting page and links by id. Off by default; off changes nothing. */
    noteFiling: boolean;
    /** "Suggest a folder" in the filing window: folders of similar notes, and the person's AI on a click. Off by default; off changes nothing. */
    filingAiSuggest: boolean;
    /** "Weekly review, return dates and agendas": a return date on any note, and the page's Back today group. Off by default; off changes nothing. */
    weeklyRhythm: boolean;
    /** The folder with a note for each person (agendas of the weekly rhythm). Empty: no agendas. */
    peopleNotesFolder: string;
    /** Where an inbox note goes while it is set aside ("Later"), and comes back from on its day. Empty: the note stays where it is. Used only while the weekly rhythm is on and the folder is valid. */
    laterFolder: string;
    /** The computer that brings due notes back from the Later folder (compared with this computer's own id). Empty: none yet. */
    laterDeviceId: string;
    /** One folder that holds the newsletter, narration, Kindle and Web Reader folders, instead of the output root. Empty: they stay under the output root. */
    feedsFolder: string;
    /** Meeting actions: the computer that records decisions (set when the person chooses "Review on this device"). */
    meetingActionsDeviceId: string;
    /** What each live pack last did, by project id. Status only: never consulted for consent. */
    aiWorkspaceLiveStatus: Record<string, LiveStatus>;
    /** Live pack files that must be replaced by the "no longer shared" text, kept until that is done. */
    aiWorkspaceLiveRevocations: PendingRevocation[];
    /** Remembered `<app>:<chat project name>` -> project id, so the next hand-back from that chat project matches exactly. */
    aiWorkspaceChatMap: Record<string, string>;
    /** The hand-back journal: items frozen on first review, each with its state. */
    aiHandbacks: Record<string, HandbackRecord>;
    /** Allow the optional "add or update the instructions block" write (default off) */
    agentInstructionsWrite: boolean;
    /** The note that holds the instructions block */
    agentInstructionsPath: string;
    /** Where generated connector files and the chat-project export go. Empty until the person chooses; never assumed. */
    agentConnectorFolder: string;
    /** The last attempt to publish the connector's scope failed, so existing access may be out of date */
    agentConnectorScopeStale: boolean;
    /** Let the connector create NEW notes for review in the Import from Claude source folder (default off; needs Import from Claude). */
    agentConnectorWriteBack: boolean;
    /** While saving back is on, ask in the AI app before each save (default on). */
    agentConnectorWriteBackConfirm: boolean;
    /** Ask in the AI app before the connector serves a context pack (default off). */
    agentConnectorConfirmPacks: boolean;

    // === CLOUD FOLDER INVENTORY (F4) ===
    /** The user's own Apps Script web app link (https://script.google.com/macros/s/<id>/exec). */
    cloudInventoryScriptUrl: string;
    /** Vault folder <-> Drive folder pairs. */
    cloudInventoryPairs: CloudInventoryPair[];
    cloudInventoryMaxFolders: number;
    cloudInventoryMaxFiles: number;
    cloudInventoryDeadlineMinutes: number;
    /** ISO time each pair was last refreshed, kept here and not in the notes. */
    cloudInventoryLastChecked: Record<string, string>;
    /** The last "Test connection" result, tied to the configuration it tested. */
    cloudInventoryLastTest: CloudInventoryTestResult | null;

    // === VAULT UPKEEP ===
    upkeepInterval: 'off' | 'hourly' | 'daily' | 'weekly' | 'custom';
    upkeepCustomMinutes: number;
    upkeepTasks: { agentIndex: boolean; inventories: boolean; attachments: boolean };
    /** Rebuild the agent index automatically when it is stale (the only automatic write) */
    upkeepAutoRefreshIndex: boolean;
    upkeepIncludeDuplicates: boolean;
    /** Folder for the optional saved report note; empty = the vault root */
    upkeepReportFolder: string;
    upkeepRunOnMobile: boolean;
    upkeepRunCapSeconds: number;
    upkeepLastRun: (RunSummary & { endedAt: number }) | null;
    upkeepLastProposals: { items: Proposal[]; omitted: number } | null;
    upkeepFailures: number;
    /** Fingerprint of the last set of proposals announced, so an unchanged backlog is not announced again */
    upkeepLastNotified: string;

    // === INBOX SWEEP (F6) ===
    /** Folders whose notes are swept (notes that changed since they were last swept) */
    sweepInboxFolders: string[];
    sweepExcludedFolders: string[];
    /** Tags (without #); a nested tag is excluded with its parent */
    sweepExcludedTags: string[];
    /** `key: value` pairs, for example `client: acme` */
    sweepExcludedProperties: string[];
    /** Plain words or names that keep a note out of the sweep wherever they appear */
    sweepExcludedTerms: string[];
    /** The user deliberately chose "Nothing to keep out" in the setup */
    sweepNothingToExclude: boolean;
    /** Inbox folders the SWEEP skips (reading, not commitments); the capture inbox still sees them. Not a privacy rule. `[]` = none. */
    sweepSkipFolders: string[];
    /** The sweep skips notes whose `source` / `source_url` property is a web link (clipped articles). Default off. */
    sweepSkipSourceLinked: boolean;
    /** The contexts the sweep offers, as the user wrote them. `[]` means the built-in set (never written into settings). */
    sweepContexts: string[];
    /** The user's PARA folders (inbox, projects, areas, reference, archive). `[]` = none set. */
    paraRoots: ParaRoot[];
    /** The user's other named Google lists, plus the main list's title and "needs a date" flag. `tasksListId` stays the ONE authority for which list is main. */
    tasksLists: TasksListConfig[];
    /** First-match routing rules that pre-select a destination in the review (data, not switches). `[]` = everything to the main list. */
    tasksRoutingRules: RoutingRule[];
    /** Read the completion of exported tasks back (read-only; needs the v2 script). Default off. */
    tasksReadBack: boolean;
    /** Add an obsidian:// link to the note in each task's notes (adds the vault name and note path to the user's own Google account). Default off. */
    tasksIncludeNoteLink: boolean;
    /** The living report note that gets one section per run */
    sweepReportPath: string;
    sweepMaxNotes: number;
    sweepMaxChars: number;
    sweepLedger: SweepLedger;
    sweepApprovals: ApprovalRecord[];
    /** Approval records that no longer validate, kept verbatim (newest last, never trimmed) so a bad field never silently deletes recovery state. Read-only; nothing consumes it yet. */
    sweepApprovalsQuarantine: unknown[];
    /** Identity keys of the items already added to the sweep report, per source note (see sweepLedger `itemKeys`) */
    sweepReportedItems: ReportedItems;

    // === CAPTURE INBOX (clarify step before the sweep) ===
    // The inbox folders and what is kept out are the SWEEP's settings (`sweepInboxFolders`, `sweepExcluded*`): one inbox, one privacy policy.
    /** Also process captures when Obsidian opens or returns to the foreground (bounded, opt-in) */
    captureOnOpen: boolean;
    captureOnOpenMaxPerRun: number;
    captureMaxPerRun: number;
    /** Larger audio or image files are skipped without upload */
    captureMaxAttachmentMB: number;
    /** A note with fewer written words than this counts as having no usable text */
    captureMinWords: number;
    /** Digitise images even when the note already has text */
    captureDigitiseImages: boolean;
    captureMaxImagesPerCapture: number;
    captureMaxTextChars: number;
    /** How long a capture must be unchanged before it is read */
    captureStabilitySeconds: number;
    /** Wait for `capture-complete: true` or a sibling .done file */
    captureRequireMarker: boolean;
    /** Where organised notes may be created ('' = no destination is proposed) */
    captureDestinationRoot: string;
    /** ISO time of the first confirmed manual run; automatic runs never start before it */
    captureConfirmedAt: string;
    /** Epoch ms: only captures created after this are picked up automatically. Set once, never moved */
    captureSince: number;

    // === GOOGLE TASKS EXPORT (F6) ===
    tasksScriptUrl: string;
    tasksListId: string;
    tasksListName: string;
    /** The last connection test, tied to the configuration it tested */
    tasksLastTest: CloudInventoryTestResult | null;
    /** The deployed script keeps its approved lists in its own properties and the plugin sets them. Opt-in: false until setup or the switch finishes on a v3 script. */
    tasksAutoLists: boolean;
    /** The list revision this device last saw from a v3 script, so a change made elsewhere is not silently overwritten */
    tasksListsRevision: number | null;

    // === NEWSLETTER DIGEST ===
    newsletterEnabled: boolean;
    newsletterSource: 'apps-script' | 'gmail-api';
    newsletterScriptUrl: string;
    newsletterOutputFolder: string;
    newsletterAutoTag: boolean;
    newsletterGmailLabel: string;
    newsletterAutoFetch: boolean;
    newsletterAutoFetchIntervalMins: number;  // 30 | 60 | 120 | 360 | 720 | 1440
    newsletterFetchLimit: number;   // threads per fetch (default 20)
    newsletterPreferredLanguage: string; // '' = same as source, else ISO code (e.g., 'en', 'zh-cn')
    newsletterDailyBrief: boolean;       // Synthesise a deduplicated daily brief at top of digest
    newsletterAudioPodcast: boolean;     // Generate TTS audio from the daily brief (requires Gemini)
    newsletterPodcastVoice: string;      // Gemini TTS voice name: 'Charon' | 'Puck' | 'Kore'
    newsletterPodcastMaxMins: number;   // Maximum podcast length in minutes (1-15, default 5)
    newsletterBriefCutoffHour: number;  // Hour (0-23) when "today" rolls over for brief grouping
    newsletterBriefCutoffMinute: number; // Minute (0-59) offset within the cutoff hour, for sub-hour precision (e.g. 7:30)
    newsletterRetentionDays: number;    // Days to keep newsletter notes (0 = keep forever)
    newsletterHomeRegion: string;       // '' = off. Semicolon/comma-separated aliases, e.g. 'Leidschendam; Voorburg; Netherlands'
    newsletterStoryMemory: boolean;     // Cross-day story memory: lead with the delta instead of retelling
    /** How audio is made when `newsletterAudioPodcast` is on: 'on-demand' (catch-up command, the default),
     *  'smart-daily' (automatic only when nothing earlier is unheard) or 'daily' (today's pipeline). */
    newsletterAudioMode: NewsletterAudioMode;
    newsletterCatchUpLookbackDays: number;  // Calendar dates a catch-up looks back over, today included (1-14, default 7)
    newsletterCatchUpMaxMins: number;       // Ceiling for one catch-up episode in minutes (5-20, default 20; 15 until 4+ days are pending)
    newsletterCatchUpStatusBar: boolean;    // Show "N days pending" in the status bar (desktop)
    newsletterCatchUpWhenBehind: WhenBehind;   // Smart daily with an unheard episode and days pending: 'wait' (default) or 'replace' it automatically
    newsletterCatchUpAudioCleanupDays: number; // Remove the audio of HEARD catch-up episodes older than this many days (0 = off, 1-28; the note and transcript stay)
    newsletterAudioModeNoticeShown: boolean; // One-time offer to switch a 'daily' install to on-demand has been shown
    /** What counts as the reader having read a brief, so the written brief stops retelling prior-day stories they read: 'off' (default), 'explicit' (the Mark brief as read command) or 'read-through' (the command plus the Reading-view detector). Needs story memory. */
    newsletterReadMode: NewsletterReadMode;

    // === AUDIO NARRATION ===
    /** User-facing narration provider. `openai-gpt-audio` (gpt-audio-1.5 chat audio-out)
     *  is selectable ONLY when not in Azure mode (plan D5; AudioProviderPolicy enforces).
     *  Azure surfaces (`azure-openai`, `azure-speech`) are internalOnly — capability-resolved,
     *  never stored here. */
    audioNarrationProvider: 'gemini' | 'openai-gpt-audio';
    audioNarrationVoice: string;                                         // Voice id (default 'Charon')
    audioNarrationOutputFolder: string;                                  // Subfolder under output root
    audioNarrationEmbedInNote: boolean;                                  // Embed 🎧 link at top of source note
    audioNarrationCodeBlockMode: 'placeholder' | 'omit' | 'read-inline'; // Transformer behaviour for fenced code
    audioNarrationTableMode: 'row-prose' | 'header-summary' | 'omit';    // Transformer behaviour for tables
    audioNarrationImageMode: 'alt-text' | 'omit';                        // Transformer behaviour for images
    /** Initial playbackRate applied to every enhanced <audio> embed (narration,
     *  newsletter audio, meeting recordings) — one of audioPlayerEnhancer's
     *  PLAYBACK_SPEEDS. Default 1 = byte-identical to pre-existing behavior;
     *  a listener can still override per-clip with the speed buttons. */
    audioDefaultPlaybackSpeed: number;
    // LLM enhancement pre-pass (off by default — zero behaviour change)
    audioNarrationLlmEnhancement: 'off' | 'on';                          // Master toggle for LLM markdown enhancement before TTS
    audioNarrationLlmProvider: 'gemini' | 'haiku';                       // Which LLM provider performs the enhancement
    llmEnhancerGeminiApiKey?: string;                                    // Transient — migrated to SecretStorage on save
    llmEnhancerAnthropicApiKey?: string;                                 // Transient — migrated to SecretStorage on save
    llmEnhancerReuseYoutubeKey: boolean;                                 // Fall back to YouTube Gemini key if no dedicated key configured

    // === COMMAND PICKER ===
    /** User-configurable Pinned list — up to 5 favourite command IDs promoted
     *  to the top "Pinned" category in the picker. Empty array means use the
     *  static default (chat / search / quick-peek). Renamed from the legacy
     *  `pickerEssentialsCommandIds` (migrateOldSettings copies it forward). */
    pickerPinnedCommandIds: string[];
    /** Actions whose "turn on" row the person does not want to see in the menu of a file. */
    menuHiddenOffers: string[];
    /** Persisted set of category IDs the user has expanded in the picker.
     *  Defaults to ['pinned'] only — other categories collapsed.
     *  Updated on toggle so picker remembers preference across opens. */
    pickerExpandedCategoryIds: string[];
    /** The picker's "Available to turn on" group: open until the user closes it once. */
    pickerAvailableExpanded?: boolean;
    /** An action chosen from the picker whose feature was just turned on; offered once after
     *  the reload (src/services/featureActivation.ts). */
    pendingResume?: ResumeIntent;
    /** The first-run welcome was shown (or this install predates it). */
    welcomeSeen?: boolean;
    /** Jobs of the AI that the person leaves out for now (names of `aiJobs.ts`). It only quiets their line on the page Your AI. */
    aiJobsLeftOut?: string[];

    // === SECRET STORAGE ===
    // SecretStorage API integration (Obsidian 1.11+)
    secretStorageMigrated: boolean;      // Whether keys have been migrated to SecretStorage

    // === AZURE AI FOUNDRY (Plan A — Azure providers) ===
    /** Azure-first mode is UX-ONLY (plan AD-6): when true, the settings UI promotes
     *  the Azure section and collapses the other providers. It does NOT route
     *  requests — actual routing stays driven by `cloudServiceType` + per-task
     *  provider selection. Vault-local; default off. */
    azureFirstMode: boolean;
    /** The non-Azure ("personal") provider the user was on before they enabled
     *  Azure-first (corporate) mode — restored on toggle-off so they return to
     *  e.g. direct Anthropic. Empty when not in / never entered Azure-first. */
    preAzureFirstProvider: string;
    /** Write-once migration input; cleared after the SecretStorage write. */
    azureApiKey: string;
    /** Soft indicator that a key lives in SecretStorage. */
    azureKeyStored: boolean;
    /** Max concurrent in-flight Azure requests (rate-limit pacing; default 4). */
    azureMaxConcurrentRequests: number;
    /** Max Azure requests started per rolling 60s (rate-limit pacing; default 60). */
    azureMaxRpm: number;
    /** One-time guard: bump stale low throttle defaults (2/10) to the post-quota-upgrade values (4/60) once, without clobbering user customisations. */
    azureThrottleDefaultsV2: boolean;
    /** One-time guard: bump the superseded Azure default model IDs to their current
     *  equivalents (gpt-5.3-chat→gpt-5.5, claude-opus-4-6→claude-opus-4-7) once. Exact-
     *  match only — never clobbers a custom deployment name. Defaults to FALSE so the
     *  guard can never persist ahead of the bump via the DEFAULT_SETTINGS merge (a
     *  default-true guard could get stuck true-without-bump if data.json is written
     *  out of band) — and so it self-heals any instance left in that state. */
    azureModelDefaultsV3: boolean;
    /** One-time guard (default FALSE) for seeding the standard per-deployment RPM map.
     *  Separate from azureModelDefaultsV3 so vaults that consumed V3 before the seed
     *  existed (map left empty) self-heal on the next load. Only seeds when the map is
     *  empty; never re-seeds after a deliberate clear. */
    azureDeploymentRpmSeededV1: boolean;
    /** Per-deployment RPM overrides keyed by deployment NAME (Phase 2). Defaults to the
     *  standard Azure deployment quotas (DEFAULT_AZURE_DEPLOYMENT_RPM) so pacing is correct
     *  out of the box; a deployment not listed (and not overridden) falls back to azureMaxRpm.
     *  Fully editable in the per-deployment editor. NEVER derived from TPM. */
    azurePerDeploymentRpm: Record<string, number>;
    /** Optional Azure fast/triage deployment names for high-volume tagging (Phase 3).
     *  Surface-matched: openai→azure-openai main, claude→azure-claude main. Empty (H4) →
     *  no fast-model routing (main model used; no regression). The user enters a tenant
     *  deployment name (e.g. { openai: 'gpt-5.4-nano' }); never assumed to exist. */
    azureFastModel: { openai?: string; claude?: string };
    /** Azure AI Foundry endpoint host (Claude) — e.g. https://<your-resource>.services.ai.azure.com */
    azureAIEndpoint: string;
    /** Azure OpenAI endpoint host (GPT/embeddings/transcription) — e.g. https://<your-resource>.openai.azure.com */
    azureOpenAIEndpoint: string;
    /** Azure OpenAI deployment name for audio transcription. Empty by default (Whisper is
     *  retiring); used only while Azure AI Speech is not set up. */
    azureWhisperDeployment: string;
    /** GPT model id used by the Azure OpenAI surface. */
    azureGPTModel: string;
    /** model-based (default; model in body) vs deployment-based (deployment in URL). */
    azureRoutingMode: 'model-based' | 'deployment-based';
    /** Canonical-model-id → deployment-name mapping for deployment-based routing. */
    azureDeployments: { chat?: string; embeddings?: string };
    /** When true, Claude requests route through `azureOpenAIEndpoint` with the
     *  same `api-key` auth header as the OpenAI surface, instead of the native
     *  Anthropic path on `azureAIEndpoint` with `Authorization: Bearer`. Off by
     *  default — byte-identical to the pre-existing direct-Foundry behavior.
     *  Turn this on when your gateway/API-management front-end in front of the
     *  Foundry resource only recognizes the OpenAI-style key header on its
     *  Anthropic passthrough route (some APIM-style setups do). */
    azureClaudeViaOpenAIGateway: boolean;
    /** Optional model behind a custom Azure Claude deployment name (`cloudModel`). Empty = read the name. */
    azureClaudeModel: string;
    /** Azure Claude deployment that reads PDFs. Empty = the main Claude deployment. */
    azurePdfDeployment: string;
    /** User dismissed the API Management gateway advice banner (Azure settings). */
    azureGatewayAdviceDismissed: boolean;
    /** Deployment-qualified paths (whisper + chat/embeddings) carry a DATED api-version;
     *  pin here when the resource is on an older/newer API surface. `embeddings` falls
     *  back to `chat` when unset, so an existing single pin keeps working. */
    azureApiVersionOverride: { whisper?: string; chat?: string; embeddings?: string; speech?: string };
    /** Per-capability Azure routing (flexible Azure config). Stores ONLY the
     *  mode + (for azure) the deployment name SSOT. BYO provider/key/model live
     *  in the existing specialist settings. Consulted ONLY in Azure mode.
     *  See docs/plans/azure-capability-flexibility.md. */
    azureCapabilities: Partial<Record<AzureCapabilityId, AzureCapabilityChoice>>;
    // === AZURE AI SPEECH (azure-audio-adapters plan — the in-region azure-speech surface) ===
    /** Azure AI Speech region (e.g. `swedencentral`) — builds the regional TTS host. Empty = unconfigured. */
    azureSpeechRegion: string;
    /** Azure AI Speech custom domain (`https://<resource>.cognitiveservices.azure.com`) —
     *  REQUIRED for Fast Transcription STT (plan D10; no prefix derivation). Empty = unconfigured. */
    azureSpeechEndpoint: string;
    /** Selected Speech voice (e.g. `en-US-AvaNeural`). NO usable empty default (plan D11):
     *  TTS resolves unavailable(`no-voice`) until a voice is chosen. */
    azureSpeechVoice: string;
    /** Max speakers hint for Fast Transcription diarization (clamp 1–10). */
    azureSpeechMaxSpeakers: number;
    /** Speech model for Azure fast transcription: 'default' (Azure Transcribe, byte-identical to before) or 'mai-transcribe' (opt-in preview). */
    azureSpeechModel: 'default' | 'mai-transcribe';
    /** Extra terms that bias MAI recognition (names, products, jargon), one per entry. Sent only with MAI. */
    azureSpeechGlossary: string[];
    /** Send names and terms to the standard model too, so it spells them right. Off: the request is as it always was. */
    azureSpeechPhraseHints: boolean;
    /** Compliance-strict mode (plan D3): audio capabilities resolve to azure-speech ONLY —
     *  Global-Standard surfaces (Whisper, /audio/speech, gpt-audio) are refused fail-closed,
     *  never a silent fallback. Default false = backward-compatible legacy behaviour. */
    azureSpeechRequired: boolean;
    /** One-time guard: the tts row that an older version filled with 'byo' was moved to 'azure'. Set by the first load of every file. */
    azureTtsSeedV2: boolean;
    /** One-time guard (default FALSE): additively seed the `speech-*` op buckets
     *  into an already-populated per-deployment RPM map (azure-audio follow-up). */
    azureSpeechRpmSeedV1: boolean;
    /** One-time additive seed of the 5.5-generation deployment rows into an already-seeded RPM map. */
    azureDeploymentRpmSeedV2: boolean;
    /** One-time additive seed of the gpt-6.2-sol RPM row. */
    azureDeploymentRpmSeedV3: boolean;
    azureDeploymentRpmSeedV4: boolean;
    /** Azure Speech key — transient; migrated to SecretStorage (AZURE_SPEECH) on save. */
    azureSpeechApiKey?: string;
    /** Per-task model selection (concrete catalog ids; drives modelCatalog lookups). */
    taskModels: {
        tagging: string;
        summarization: string;
        audit: string;
        research: string;
        chat: string;
        mermaid: string;
        embeddings: string;
        transcription: string;
    };
}

// Main plugin folder - all subfolders are relative to this
export const DEFAULT_PLUGIN_FOLDER = 'AI-Organiser';

// Default persona IDs — single source of truth for fallback values
export const DEFAULT_SUMMARY_PERSONA_ID = 'brief';

function getDefaultTimezone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

/** The Azure model that an older version filled in by itself, and what took its place. */
const SUPERSEDED_AZURE_DEFAULTS: Readonly<Record<string, string>> = { 'gpt-5.3-chat': 'gpt-5.5', 'claude-opus-4-6': 'claude-opus-4-7' };

/**
 * Pacing rows that came after the first map; each group is added once to a saved map (`seedRpmRows`) and is part of the map below. 250 requests
 * a minute is a careful figure: the real quota of a deployment is set by its owner, who edits the row.
 */
const RPM_SEED_V2 = { 'claude-sonnet-5-5': 250, 'claude-opus-5-5': 250, 'gpt-6.1-sol': 250 };
const RPM_SEED_V3 = { 'gpt-6.2-sol': 250 };
const RPM_SEED_V4 = { 'claude-sonnet-5-6': 250, 'claude-opus-5-6': 250 };
/**
 * Azure AI Speech: not deployments, the pacer keys on `speech-<op>` per resource. The quotas are far above these, so they keep speech fast
 * (never the careful global figure) and still safe.
 */
const RPM_SEED_SPEECH = { 'speech-tts': 600, 'speech-fast-transcription': 120 };

/**
 * Sensible default per-deployment RPM map keyed by the STANDARD Azure AI Foundry
 * deployment names, reflecting Azure's typical Standard / Global-Standard tier
 * quotas. These are public, non-secret defaults (standard model names + standard
 * tier RPMs) — NOT one tenant's private allocation. They make pacing correct out
 * of the box for a standard Azure deployment set, and are fully overridable in the
 * per-deployment editor (a user with different quotas just edits the rows). A
 * deployment NOT listed here (and not in the user's overrides) falls back to the
 * global `azureMaxRpm`.
 *
 * Whisper (3 RPM) is the one that actually prevents 429s if left at the global
 * default; the high-quota entries (transcribe, embeddings-small) exist so those
 * deployments aren't needlessly throttled down to the global fallback.
 */
export const DEFAULT_AZURE_DEPLOYMENT_RPM: Record<string, number> = {
    // Only deployments the per-deployment PACER actually governs are listed — i.e.
    // chat/completion models + Whisper transcription. Deliberately EXCLUDED:
    //  • embeddings (text-embedding-*) — routed through the cap-1 embedding queue,
    //    not the pacer, so an RPM override here would be a dead no-op;
    //  • gpt-4o-transcribe(-diarize) — user-named deployments, paced at the global fallback;
    //  • embed-v-4-0 — the visual lane isn't implemented yet;
    //  • gpt-5.3-chat / claude-opus-4-6 — superseded (migrated to gpt-5.5 / opus-4-7).
    // nano + haiku are kept as the fast-triage tier so pacing is correct if a user
    // opts into fast triage later. Older sonnet-4-6/opus-4-7 pins are kept
    // alongside the current sonnet-5/opus-5 ones — a tenant's deployment may
    // still be named after either generation (deployment names are user-chosen).
    ...RPM_SEED_V4,
    ...RPM_SEED_V3,
    ...RPM_SEED_V2,
    'claude-sonnet-5': 200,
    'claude-opus-5': 100,
    'claude-sonnet-4-6': 200,
    'claude-opus-4-7': 100,
    'claude-haiku-4-5': 10,
    'gpt-5.5': 100,
    'gpt-5.4-nano': 100,
    'whisper': 3,
    ...RPM_SEED_SPEECH,
};

/**
 * Add default pacing rows to a saved per-deployment map, once per guard. Only into a populated map
 * (an empty one is a deliberate clear) and only where absent (a tuned row is never overwritten; a row
 * deleted later stays deleted, because the guard is consumed). Names are already canonical here.
 */
function seedRpmRows(
    s: Record<string, unknown>, isAzureUser: boolean, guard: string, rows: Readonly<Record<string, number>>,
): void {
    if (isAzureUser && s[guard] !== true) {
        const map = s.azurePerDeploymentRpm as Record<string, number> | undefined;
        if (map && typeof map === 'object' && Object.keys(map).length > 0) {
            for (const [k, rpm] of Object.entries(rows)) if (!(k in map)) map[k] = rpm;
        }
        s[guard] = true;
    }
    if (typeof s[guard] !== 'boolean') s[guard] = false;
}

export const DEFAULT_SETTINGS: AIOrganiserSettings = {
    serviceType: 'cloud',
    localEndpoint: 'http://localhost:11434/v1/chat/completions',
    localModel: 'mistral',
    cloudEndpoint: 'https://api.anthropic.com/v1/messages',
    cloudApiKey: '',
    cloudModel: 'latest-sonnet',
    cloudServiceType: 'claude',
    providerSettings: {},
    excludedFolders: [],
    language: 'default',
    interfaceLanguage: DEFAULT_LANGUAGE,
    replaceTags: true,
    enableTaxonomyGuardrail: true,
    autoAddNovelDisciplines: true,
    maxTags: 5,
    autoEnsureNoteStructure: false,
    debugMode: false,
    enableWebSummarization: true,
    summaryLength: 'standard',
    summaryLanguage: '',
    includeSummaryMetadata: true,
    defaultSummaryPersona: DEFAULT_SUMMARY_PERSONA_ID,
    enableStudyCompanion: false,
    saveTranscripts: 'file',
    transcriptFolder: 'Transcripts',
    summarizeTimeoutSeconds: 120,        // 2 minutes default, power users can increase
    multiSourceMaxDocumentChars: DEFAULT_MULTI_SOURCE_MAX_DOCUMENT_CHARS,
    multiSourceOversizedBehavior: 'full' as OversizedBehavior,
    minutesOutputFolder: 'Meetings',
    // F3 (R3 H4): folder under plugin root for Transcribe-audio output notes.
    transcriptOutputFolder: 'Transcripts',
    minutesDefaultTimezone: getDefaultTimezone(),
    minutesStyle: DEFAULT_MINUTES_STYLE,
    minutesObsidianTasksFormat: false,
    minutesGTDOverlay: false,
    enableSpeakerLabelling: false,
    audioDiarisationProvider: 'none',
    deepgramApiKey: '',
    maxDocumentChars: DEFAULT_MAX_DOCUMENT_CHARS,
    oversizedDocumentBehavior: 'ask' as OversizedBehavior,
    exportOutputFolder: 'Exports',
    exportFontFace: 'Noto Sans',
    exportFontSize: 14,
    exportColorScheme: 'navy-gold',
    exportPrimaryColor: '1A3A5C',
    exportAccentColor: 'F5C842',
    exportMinFontBody: 12,
    exportMinFontCaption: 10,
    exportMinFontTable: 11,
    flashcardFolder: 'Flashcards',
    flashcardProvider: 'main',
    flashcardModel: '',
    pluginFolder: DEFAULT_PLUGIN_FOLDER,
    outputRootFolder: '',                                  // Empty = use pluginFolder (backward compatible)
    configFolderPath: 'Config',
    lastSummarizeSource: 'note',

    // Chat Export Defaults
    chatExportFolder: 'Chats',
    aichatRefinementPasses: 1,
    aichatBrandToggleDefault: false,
    presentationGroundWebSearch: true,   // Automatic per user request; toggle gives privacy-conscious users an off switch
    presentationPlanMode: 'direct',     // New users start Straight to slides; the panel remembers the last choice
    presentationModelRoles: { storyboardGenerator: null, independentCritic: null, slideDesigner: null }, // null = "Main" (designer: the outline writer's model)
    presentationDesignerFramework: false,
    presentationDesignerOverrides: {},
    presentationOutputFolder: 'Presentations',
    presentationBrandGuidelinesPath: '',
    // Brand fidelity (Plan B)
    brandFolderPath: '999_Brand',
    onBrandByDefault: false,
    slideTemplateEnabled: false,
    slideTemplatePath: '',
    slideTemplateProfile: null,
    // Default to the structured-IR engine (faithful PPTX). Falls back to legacy
    // HTML generation if IR generation fails, and to legacy PPTX export for
    // decks edited after generation (stale-IR guard) — so this is safe-by-default.
    presentationExportEngine: 'structured-ir',
    presLayout: { railCollapsed: false, railWidthPx: 360, filmstripCollapsed: false },

    // Chat Persistence & Projects Defaults
    chatRootFolder: 'AI Chat',
    enableChatPersistence: true,
    chatAutoCompaction: true,
    chatRetentionDays: 90,

    // Canvas Defaults
    canvasOutputFolder: 'Canvas',
    webReaderOutputFolder: 'Web Reader',
    canvasOpenAfterCreate: true,
    canvasEnableEdgeLabels: true,
    canvasUseLLMClustering: true,

    // Mermaid Chat Defaults
    mermaidChatIncludeNoteContext: true,
    mermaidChatIncludeBacklinks: false,
    mermaidChatIncludeRAG: false,
    mermaidChatRAGChunks: 3,
    mermaidChatStalenessNotice: false,
    mermaidChatStalenessGutter: false,
    mermaidChatGenerateAltText: false,
    mermaidChatExportTheme: 'default',
    mermaidChatExportScale: 2,
    
    // Semantic Search Defaults
    enableSemanticSearch: false,                        // User must opt-in
    embeddingProvider: 'openai',                        // Cloud-first default
    embeddingModel: 'text-embedding-3-small',           // OpenAI default model
    embeddingApiKey: '',                                // Will use cloudApiKey if empty and provider matches
    embeddingEndpoint: 'http://localhost:11434',       // For Ollama
    enableLocalOnnxEmbeddings: false,                   // User must opt-in (npm-audit-remediation Cluster 4)
    autoIndexNewNotes: true,                            // Auto-index when enabled
    useSharedExcludedFolders: true,                     // Share with tagging by default
    indexExcludedFolders: [],                           // Custom exclusions (when not shared)
    maxChunksPerNote: 10,                               // Reasonable limit
    askBeforeWholeNotes: false,                         // Set once by the migration for people who already used search
    chunkSize: 2000,                                    // ~500 tokens (char/4 approximation)
    chunkOverlap: 200,                                  // ~50 tokens overlap
    indexAttachmentText: false,                         // Opt-in (azure-capability-completion-v2 Phase 1)
    maxAttachmentCharsPerNote: 1_000_000,
    azureVisualImageProbe: null,                        // Probe cache (C3) — null until first probe
    visualEmbeddingDim: 1536,                           // Cohere v4 default output dimension (D2)
    allowVisualSynthesisImages: false,                  // C5 — separate synthesis-image consent
    allowVisualPageTextInRag: true,                     // C18 — named in the enable consent
    maxVisualPagesPerAttachment: 20,                    // C7/G3 work cap
    cohereVisualRpm: 60,                                // Conservative native-backend RPM (C2/M5)
    enableVaultChat: false,                             // Phase 2 feature
    ragContextChunks: 5,                                // Standard context window
    ragIncludeMetadata: true,                           // Include paths/headings
    relatedNotesCount: 15,
    
    // Bases Integration Defaults
    enableStructuredMetadata: true,                     // Enable by default
    includeModelInMetadata: true,                       // Track model usage
    autoDetectContentType: true,                        // Auto-classify content
    aiStatusProperty: 'status',                         // Opt-in only: the mark stays in `status` unless the user moves it
    
    mobileProviderMode: 'auto',
    mobileFallbackProvider: 'claude',
    mobileFallbackModel: 'latest-haiku',
    mobileCustomEndpoint: '',
    mobileIndexingMode: 'read-only',
    mobileIndexSizeLimit: 50,
    
    // NotebookLM Integration Defaults
    notebooklmSelectionTag: 'notebooklm',
    notebooklmExportFolder: 'NotebookLM',
    notebooklmPostExportTagAction: 'keep',
    notebooklmExportFormat: 'text' as const,            // text = clean .txt (default)

    // Content defaults (apply to both formats)
    notebooklmIncludeFrontmatter: false,
    notebooklmIncludeTitle: true,

    // PDF-specific defaults (only used when exportFormat === 'pdf')
    notebooklmPdfPageSize: 'A4' as const,
    notebooklmPdfFontName: 'helvetica',
    notebooklmPdfFontSize: 11,

    // YouTube Defaults (Gemini-native processing)
    youtubeGeminiApiKey: '',                            // Empty = use main Gemini key if available
    youtubeGeminiModel: 'latest-flash',                  // Auto-tracks newest Flash tier

    // PDF Defaults (requires multimodal: Claude or Gemini)
    pdfProvider: 'auto',                                // Auto = use main provider if compatible, else prompt
    pdfApiKey: '',                                      // Empty = use main key if provider compatible
    pdfModel: '',                                       // Empty = use provider default

    // Audio Transcription Defaults (Whisper API)
    audioTranscriptionApiKey: '',                       // Empty = use main OpenAI/Groq key if available
    audioTranscriptionProvider: 'openai',              // OpenAI Whisper by default

    // Recording Defaults
    autoTranscribeRecordings: true,                    // Auto-transcribe under 25MB
    suggestSpeakerNamesFromConversation: false,        // Voice memory phase 1: opt-in, text only
    embedAudioInNote: true,                            // Embed audio link in note
    recordingQuality: 'speech' as const,               // Speech optimized (64kbps)
    postRecordingStorage: 'ask' as const,              // Ask user after transcription

    // Kindle Defaults
    kindleOutputFolder: 'Kindle',
    kindleAmazonRegion: 'com',
    kindleAutoTag: true,
    kindleHighlightStyle: 'blockquote' as const,
    kindleGroupByColor: false,
    kindleIncludeCoverImage: true,
    kindleSyncState: { importedHighlights: {} },

    // Research Assistant Defaults
    researchProvider: 'claude-web-search' as const,
    researchOutputFolder: 'Research',
    researchPreferredSites: '',
    researchExcludedSites: 'pinterest.com, quora.com',
    researchDefaultOutput: 'cursor' as const,
    researchIncludeCitations: true,
    // Phase 3: Usage guardrails
    enableResearchUsageGuardrails: true,
    researchMonthlyBudgetUsd: 10,
    researchWarnThresholdPercent: 80,
    researchBlockAtLimit: true,
    // Phase 3: Quality scoring
    enableResearchQualityScoring: true,
    // Phase 3: Academic mode
    researchCitationStyle: 'numeric' as const,
    // Phase 3: Vault pre-check
    enableResearchVaultPrecheck: true,
    researchVaultPrecheckMinSimilarity: 0.65,
    // Phase 3: Multi-perspective
    enableResearchPerspectiveQueries: true,
    researchPerspectivePreset: 'balanced' as const,
    researchCustomPerspectives: '',
    // Claude Web Search defaults
    researchClaudeMaxSearches: 5,
    researchClaudeUseDynamicFiltering: true,
    // Phase 3: Feature-flagged (Track B)
    enableResearchStreamingSynthesis: false,
    enableResearchZoteroIntegration: false,
    researchZoteroCollection: 'AI Organiser Research',

    // Smart Digitisation Defaults (Phase 3)
    digitiseDefaultMode: 'auto' as const,              // Auto-detect content type
    digitiseMaxDimension: 1536,                        // 1536px longest edge (good OCR quality)
    digitiseImageQuality: 0.85,                        // 85% JPEG quality

    // Sketch Pad Defaults (Phase 4)
    sketchOutputFolder: 'Sketches',
    sketchAutoDigitise: false,
    sketchDefaultPenColour: '#000000',
    sketchDefaultPenWidth: 3,

    // Media Compression Defaults (Phase 5)
    offerMediaCompression: 'large-files' as const,
    mediaCompressionThreshold: MEDIA_SIZE_WARN_BYTES,

    // Persona Schema Version
    personaSchemaVersion: 1,                             // Intentionally 1 (not CURRENT): existing users start here so migration fires on first load after upgrade

    // Reviewed Edits
    enableReviewedEdits: true,                          // Show diff before applying changes

    // LLM Audit Defaults
    enableLLMAudit: false,                              // Disabled by default (DD-5)
    auditProvider: 'main' as const,                     // Use main provider
    auditModel: '',                                     // Use provider default

    // Quick Peek Defaults
    quickPeekProvider: 'main' as const,                 // Use main provider
    quickPeekModel: '',                                 // Use provider default

    // Claude Thinking Mode Defaults
    claudeThinkingMode: 'standard' as const,            // Thinking is opt-in (D3); Research's Deep-thinking toggle restores it
    brandFolderSeededV1: false,
    thinkingDefaultOffV1: false,                        // One-time migration guard (D3) — see interface doc

    // Feature toggles — empty map; isFeatureEnabled coalesces unset → registry.defaultOn
    // (fresh installs get the Lean set via the coalesce; migration seeds explicit flags).
    featureFlags: {},
    featuresIntroShown: false,

    // Protected folders — empty list = feature unused, behaviour byte-identical
    protectedFolders: [],
    protectedListUnreadable: false,
    protectedListRejected: null,
    folderHolds: {},
    showProtectedFolderShield: true,

    // Onboarding — no setup finished yet
    featureSetupCompletedAt: {},

    // Attachment helper
    attachmentLargeFileMB: 20,
    attachmentDuplicateMaxMB: 50,
    attachmentLinkHeading: 'Attachments',
    attachmentAllowLinkRemoval: false,

    // Agent index — off until the user turns the feature on; no free text is exported by default
    agentIndexOutputPath: '.ai-organiser/agent-index.jsonl',
    agentIndexIncludeFolders: [],
    agentIndexExcludeFolders: [],
    agentIndexAutoRebuild: 'off',
    agentIndexIncludeAliases: false,
    agentIndexIncludeHeadings: false,
    agentIndexFrontmatterKeys: [],
    agentIndexExportUnresolvedLinks: false,
    aiShareFolders: [],
    aiShareRequireOptIn: false,
    aiWorkspacePackFolder: 'AI-Organiser/Workspace packs',
    aiWorkspaces: {},
    aiWorkspaceChatMap: {},
    aiWorkspaceLiveFolder: '',
    aiWorkspaceLiveDelayMinutes: 5,
    claudeImportSourceFolder: '',
    claudeImportDestination: '0 Inbox/From Claude',
    claudeImportMaxKB: 512,
    claudeImportStabilitySeconds: 30,
    claudeImportAutoMinutes: 10,
    claudeImportDeviceId: '',
    plaudImportFolder: '0 Inbox',
    plaudLookbackDays: 14,
    plaudNodePath: '',
    plaudCliEntry: '',
    plaudImportDeviceId: '',
    plaudImportAs: 'transcript',
    plaudAutoCheck: true,
    plaudSetupVerifiedAt: null,
    plaudAutoCheckIntervalMins: 60,
    plaudAutoProcess: false,
    plaudAutoProcessConsent: null,
    meetingMyNames: [],
    meetingNameSpeakers: true,
    meetingNamesFirst: false,
    meetingDocuments: false,
    meetingTaskList: false,
    meetingAddTranscript: false,
    meetingNoteChanges: false,
    meetingPartCoverage: false,
    meetingKnownPeople: [],
    meetingTranscriptCorrections: [],
    meetingTranscriptImport: false,
    meetingInboxEnabled: false,
    meetingInboxFolder: 'Meeting inbox',
    meetingUsePlaudTranscript: false,
    meetingSummaryStyle: 'classic',                    // New capability ships off: the sections layout is an explicit choice
    meetingReadWhole: false,
    meetingNoteFunctions: false,
    meetingExecLayout: false,
    meetingLevelsLayout: false,
    meetingActionChoices: false,
    meetingActionsListId: '',
    meetingWaitingListId: '',
    meetingActionsNoteLink: true,
    noteFiling: false,
    filingAiSuggest: false,
    weeklyRhythm: false,
    peopleNotesFolder: '',
    laterFolder: '',
    laterDeviceId: '',
    feedsFolder: '',
    meetingActionsDeviceId: '',
    aiWorkspaceLiveStatus: {},
    aiWorkspaceLiveRevocations: [],
    aiHandbacks: {},
    agentInstructionsWrite: false,
    agentInstructionsPath: 'AGENTS.md',
    agentConnectorFolder: '',
    agentConnectorScopeStale: false,
    agentConnectorWriteBack: false,
    agentConnectorWriteBackConfirm: true,
    agentConnectorConfirmPacks: false,

    // Cloud folder inventory
    cloudInventoryScriptUrl: '',
    cloudInventoryPairs: [],
    cloudInventoryMaxFolders: 300,
    cloudInventoryMaxFiles: 3000,
    cloudInventoryDeadlineMinutes: 3,
    cloudInventoryLastChecked: {},
    cloudInventoryLastTest: null,
    upkeepInterval: 'off',
    upkeepCustomMinutes: 1440,
    upkeepTasks: { agentIndex: false, inventories: false, attachments: false },
    upkeepAutoRefreshIndex: false,
    upkeepIncludeDuplicates: false,
    upkeepReportFolder: '',
    upkeepRunOnMobile: false,
    upkeepRunCapSeconds: 120,
    upkeepLastRun: null,
    upkeepLastProposals: null,
    upkeepFailures: 0,
    upkeepLastNotified: '',
    sweepInboxFolders: [],
    sweepExcludedFolders: [],
    sweepSkipFolders: [],
    sweepSkipSourceLinked: false,
    sweepExcludedTags: [],
    sweepExcludedProperties: [],
    sweepExcludedTerms: [],
    sweepNothingToExclude: false,
    sweepContexts: [],
    paraRoots: [],
    tasksLists: [],
    tasksRoutingRules: [],
    tasksReadBack: false,
    tasksIncludeNoteLink: false,
    sweepReportPath: 'Inbox sweep report.md',
    sweepMaxNotes: 20,
    sweepMaxChars: 12000,
    sweepLedger: {},
    sweepApprovals: [],
    sweepApprovalsQuarantine: [],
    sweepReportedItems: {},
    captureOnOpen: false,
    captureOnOpenMaxPerRun: 3,
    captureMaxPerRun: 10,
    captureMaxAttachmentMB: 10,
    captureMinWords: 3,
    captureDigitiseImages: false,
    captureMaxImagesPerCapture: 3,
    captureMaxTextChars: 12000,
    captureStabilitySeconds: 8,
    captureRequireMarker: false,
    captureDestinationRoot: '',
    captureConfirmedAt: '',
    captureSince: 0,
    tasksScriptUrl: '',
    tasksListId: '',
    tasksListName: '',
    tasksLastTest: null,
    tasksAutoLists: false,
    tasksListsRevision: null,

    // Newsletter Digest Defaults
    newsletterEnabled: false,
    newsletterSource: 'apps-script' as const,
    newsletterScriptUrl: '',
    newsletterOutputFolder: 'Newsletter Inbox',
    newsletterAutoTag: true,
    newsletterGmailLabel: 'Newsletters',
    newsletterAutoFetch: false,
    newsletterAutoFetchIntervalMins: 60,
    newsletterFetchLimit: 20,
    newsletterPreferredLanguage: 'en',
    newsletterDailyBrief: true,
    newsletterAudioPodcast: false,
    newsletterPodcastVoice: 'Charon',
    newsletterPodcastMaxMins: 5,
    newsletterBriefCutoffHour: 6,
    newsletterBriefCutoffMinute: 0,
    newsletterRetentionDays: 30,
    newsletterHomeRegion: '',
    newsletterStoryMemory: true,
    newsletterAudioMode: DEFAULT_AUDIO_MODE,
    newsletterCatchUpLookbackDays: 7,
    newsletterCatchUpMaxMins: 20,
    newsletterCatchUpStatusBar: true,
    newsletterCatchUpWhenBehind: 'wait',
    newsletterCatchUpAudioCleanupDays: 0,
    newsletterReadMode: DEFAULT_READ_MODE,
    newsletterAudioModeNoticeShown: false,

    // Audio Narration Defaults
    audioNarrationProvider: 'gemini',
    audioNarrationVoice: 'Charon',
    audioNarrationOutputFolder: 'Narrations',
    audioNarrationEmbedInNote: true,
    audioNarrationCodeBlockMode: 'placeholder',
    audioNarrationTableMode: 'row-prose',
    audioNarrationImageMode: 'alt-text',
    audioDefaultPlaybackSpeed: 1,
    audioNarrationLlmEnhancement: 'off',
    audioNarrationLlmProvider: 'gemini',
    llmEnhancerGeminiApiKey: '',
    llmEnhancerAnthropicApiKey: '',
    llmEnhancerReuseYoutubeKey: false,

    // Command picker — Pinned defaults to empty array (picker falls
    // back to static chat / search / quick-peek defaults).
    pickerPinnedCommandIds: [],
    menuHiddenOffers: [],
    // Only Pinned expanded by default; other categories collapsed.
    pickerExpandedCategoryIds: ['pinned'],

    // Secret Storage Defaults
    secretStorageMigrated: false,                       // Not migrated yet

    // Azure AI Foundry Defaults — ALL endpoints empty in the public store.
    // No corporate value ships in DEFAULT_SETTINGS (plan §2/§8).
    azureFirstMode: false,
    preAzureFirstProvider: '',
    azureApiKey: '',
    azureKeyStored: false,
    azureMaxConcurrentRequests: 4,
    azureMaxRpm: 60,
    azureThrottleDefaultsV2: true,
    azureModelDefaultsV3: false,
    azureDeploymentRpmSeededV1: false,
    azurePerDeploymentRpm: { ...DEFAULT_AZURE_DEPLOYMENT_RPM },
    azureFastModel: {},
    azureAIEndpoint: '',
    azureOpenAIEndpoint: '',
    azureWhisperDeployment: '',
    azureGPTModel: AZURE_DEFAULT_GPT_MODEL,
    azureRoutingMode: 'model-based',
    azureDeployments: {},
    azureClaudeViaOpenAIGateway: false,
    azureClaudeModel: '',
    azurePdfDeployment: '',
    azureGatewayAdviceDismissed: false,
    azureApiVersionOverride: {},
    azureCapabilities: {},   // seeded from observable state by migrateOldSettings; empty → defaultModeFor at resolve time
    // Azure AI Speech — public-safe empty defaults; no behaviour change when unset (plan #18).
    azureSpeechRegion: '',
    azureSpeechEndpoint: '',
    azureSpeechVoice: '',
    azureSpeechMaxSpeakers: 4,
    azureSpeechModel: 'default',
    azureSpeechGlossary: [],
    azureSpeechPhraseHints: false,
    azureSpeechRequired: false,
    azureTtsSeedV2: true, // a new install has no old row; an older file is changed once in migrateAzureSettings
    azureSpeechRpmSeedV1: false,
    azureDeploymentRpmSeedV2: false,
    azureDeploymentRpmSeedV3: false,
    azureDeploymentRpmSeedV4: false,
    taskModels: {
        tagging: AZURE_DEFAULT_CLAUDE_MODEL,
        summarization: AZURE_DEFAULT_CLAUDE_MODEL,
        audit: AZURE_DEFAULT_CLAUDE_HEAVY_MODEL,
        research: AZURE_DEFAULT_CLAUDE_HEAVY_MODEL,
        chat: AZURE_DEFAULT_CLAUDE_MODEL,
        mermaid: AZURE_DEFAULT_CLAUDE_MODEL,
        embeddings: 'text-embedding-3-large',
        transcription: '',
    },
};

/**
 * Get the full path for a subfolder within the plugin folder
 */
export function getPluginSubfolderPath(settings: AIOrganiserSettings, subfolder: string): string {
    return `${settings.pluginFolder}/${subfolder}`;
}

function normalizeFolderSegment(value: string | undefined, fallback: string): string {
    const cleaned = (value || '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '');

    return cleaned || fallback;
}

function collapseDuplicatePrefix(fullPath: string, pluginFolder: string): string {
    const prefix = `${pluginFolder}/`;
    const doublePrefix = `${prefix}${pluginFolder}/`;

    let normalized = fullPath;
    while (normalized.startsWith(doublePrefix)) {
        normalized = `${prefix}${normalized.slice(doublePrefix.length)}`;
    }

    return normalized.replace(/\/+$/, '');
}

export function resolvePluginPath(settings: AIOrganiserSettings, folderValue: string | undefined, defaultSubfolder: string): string {
    const pluginFolder = normalizeFolderSegment(settings.pluginFolder, DEFAULT_PLUGIN_FOLDER);
    const pluginPrefix = `${pluginFolder}/`;
    let subfolder = normalizeFolderSegment(folderValue, defaultSubfolder);

    // If the value already includes the plugin folder, treat it as legacy full path
    if (subfolder.startsWith(pluginPrefix)) {
        return collapseDuplicatePrefix(subfolder, pluginFolder);
    }

    return collapseDuplicatePrefix(`${pluginFolder}/${subfolder}`, pluginFolder);
}

/**
 * Get the effective output root folder.
 * Returns outputRootFolder if set, otherwise falls back to pluginFolder.
 */
export function getEffectiveOutputRoot(settings: AIOrganiserSettings): string {
    let outputRoot = (settings.outputRootFolder || '').trim().replaceAll('\\', '/');
    while (outputRoot.startsWith('/')) outputRoot = outputRoot.slice(1);
    while (outputRoot.endsWith('/')) outputRoot = outputRoot.slice(0, -1);
    if (outputRoot) return outputRoot;
    return normalizeFolderSegment(settings.pluginFolder, DEFAULT_PLUGIN_FOLDER);
}

/**
 * Resolve a path under the output root folder (for generated content).
 * Handles legacy pluginFolder-prefixed values when outputRootFolder differs.
 */
export function resolveOutputPath(settings: AIOrganiserSettings, folderValue: string | undefined, defaultSubfolder: string): string {
    const outputRoot = getEffectiveOutputRoot(settings);
    const outputPrefix = `${outputRoot}/`;
    let subfolder = normalizeFolderSegment(folderValue, defaultSubfolder);

    // Handle legacy output-root prefix
    if (subfolder.startsWith(outputPrefix)) {
        return collapseDuplicatePrefix(subfolder, outputRoot);
    }

    // Handle legacy pluginFolder prefix when outputRoot differs
    const pluginFolder = normalizeFolderSegment(settings.pluginFolder, DEFAULT_PLUGIN_FOLDER);
    if (pluginFolder !== outputRoot && subfolder.startsWith(`${pluginFolder}/`)) {
        subfolder = subfolder.slice(`${pluginFolder}/`.length);
    }

    return collapseDuplicatePrefix(`${outputRoot}/${subfolder}`, outputRoot);
}

/**
 * Get a subfolder path under the output root (for folders without dedicated settings).
 */
export function getOutputSubfolderPath(settings: AIOrganiserSettings, subfolder: string): string {
    return `${getEffectiveOutputRoot(settings)}/${subfolder}`;
}

export function getConfigFolderFullPath(settings: AIOrganiserSettings): string {
    return resolvePluginPath(settings, settings.configFolderPath, 'Config');
}

export function getNotebookLMExportFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.notebooklmExportFolder, 'NotebookLM');
}

export function getDictionariesFolderFullPath(settings: AIOrganiserSettings): string {
    return `${getConfigFolderFullPath(settings)}/dictionaries`;
}

export function getMinutesOutputFullPath(settings: AIOrganiserSettings): string {
    return minutesFolderInInbox(settings) ?? resolveOutputPath(settings, settings.minutesOutputFolder, 'Meetings');
}

/** A minutes folder set to (or inside) an inbox folder is taken as written, so minutes can arrive there to be filed. */
function minutesFolderInInbox(settings: AIOrganiserSettings): string | null {
    const typed = normalisePath(settings.minutesOutputFolder ?? '');
    const inboxes = (settings.sweepInboxFolders ?? []).map(normalisePath).filter(Boolean);
    return typed !== '' && inboxes.some((f) => isInsideOrEqual(typed, f)) ? typed : null;
}

/**
 * Path resolver for the Transcribe-audio command's output (plan F3, R3 H4).
 * Mirrors `getMinutesOutputFullPath` — composes the plugin's data folder
 * with the user-configured subfolder.
 */
export function getTranscriptOutputFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.transcriptOutputFolder, 'Transcripts');
}

export function getExportOutputFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.exportOutputFolder, 'Exports');
}

export function getFlashcardFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.flashcardFolder, 'Flashcards');
}

// ── Feeds folder ───────────────────────────────────────────────────────────────────────────────
// One optional folder for the four stream outputs (newsletter, narrations, Kindle, Web Reader), so they can live outside the inbox.
// `feedsState` is the one resolver: the four path helpers and the settings line both read it. Off or invalid, every helper returns exactly
// what `resolveOutputPath` gives, so an old vault is unchanged.

type FeedKey = 'newsletterOutputFolder' | 'audioNarrationOutputFolder' | 'kindleOutputFolder' | 'webReaderOutputFolder';
const FEED_DEFAULTS: Record<FeedKey, string> = {
    newsletterOutputFolder: 'Newsletter Inbox', audioNarrationOutputFolder: 'Narrations', kindleOutputFolder: 'Kindle', webReaderOutputFolder: 'Web Reader',
};

export type FeedsState = { off: true } | { ok: true; root: string } | { ok: false; code: 'feeds-folder-invalid' };

/** A feed's folder name under the output root, however its setting was written (a legacy prefix is dropped). */
function feedRelative(settings: AIOrganiserSettings, key: FeedKey): string {
    const legacy = resolveOutputPath(settings, settings[key], FEED_DEFAULTS[key]);
    const root = `${getEffectiveOutputRoot(settings)}/`;
    return legacy.startsWith(root) ? legacy.slice(root.length) : legacy.slice(legacy.lastIndexOf('/') + 1);
}

/** The configured Feeds root with its four destinations (normalised), whether or not it is valid (empty when none is set): what the output-conflict check must see. */
export function feedsConfiguredPaths(settings: AIOrganiserSettings): string[] {
    const raw = typeof settings.feedsFolder === 'string' ? settings.feedsFolder.trim() : '';
    const root = normalisePath(raw);
    if (root === '') return [];
    return [root, ...(Object.keys(FEED_DEFAULTS) as FeedKey[]).map((k) => normalisePath(`${root}/${feedRelative(settings, k)}`))];
}

/** A feed folder name that stays inside the Feeds root: no `..`, no leading slash, no drive letter. */
const feedNameSafe = (rel: string): boolean => rel !== '' && !rel.startsWith('/') && !/^[a-zA-Z]:/.test(rel) && !rel.replace(/\\/g, '/').split('/').includes('..');

/** Off (nothing set), valid (the root), or invalid: the root and each destination must be disjoint from the inbox folders, protected folders and the Later folder. */
export function feedsState(settings: AIOrganiserSettings): FeedsState {
    const paths = feedsConfiguredPaths(settings);
    if (paths.length === 0) return { off: true };
    const raw = settings.feedsFolder.trim();
    if (/^[a-zA-Z]:/.test(raw) || raw.split(/[\\/]/).includes('..')) return { ok: false, code: 'feeds-folder-invalid' };
    // An inbox folder that is the vault root contains every path.
    if ((settings.sweepInboxFolders ?? []).some((f) => normalisePath(f) === '')) return { ok: false, code: 'feeds-folder-invalid' };
    const others = [
        ...(settings.sweepInboxFolders ?? []).map(normalisePath),
        ...resolveProtectedFolders(settings),
        normalisePath(typeof settings.laterFolder === 'string' ? settings.laterFolder : ''),
    ].filter(Boolean);
    const root = paths[0];
    // Each destination, once resolved, must lie strictly inside the root (a feed folder setting such as `../0 Inbox/News` would climb out of it).
    const escapes = (Object.keys(FEED_DEFAULTS) as FeedKey[]).some((k) => {
        const rel = feedRelative(settings, k);
        const dest = normalisePath(`${root}/${rel}`);
        return !feedNameSafe(rel) || !dest.toLowerCase().startsWith(`${root.toLowerCase()}/`);
    });
    if (escapes) return { ok: false, code: 'feeds-folder-invalid' };
    const clash = paths.some((p) => others.some((o) => isInsideOrEqual(p, o) || isInsideOrEqual(o, p)));
    return clash ? { ok: false, code: 'feeds-folder-invalid' } : { ok: true, root: paths[0] };
}

function feedPath(settings: AIOrganiserSettings, key: FeedKey): string {
    const state = feedsState(settings);
    if ('root' in state) return `${state.root}/${feedRelative(settings, key)}`;
    return resolveOutputPath(settings, settings[key], FEED_DEFAULTS[key]);
}

/** The four feed destinations when the Feeds folder is in use (valid), else none. */
function feedDestinations(settings: AIOrganiserSettings): string[] {
    return 'root' in feedsState(settings) ? (Object.keys(FEED_DEFAULTS) as FeedKey[]).map((k) => feedPath(settings, k)) : [];
}

export function getAudioNarrationFullPath(settings: AIOrganiserSettings): string {
    return feedPath(settings, 'audioNarrationOutputFolder');
}

export function getChatExportFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.chatExportFolder, 'Chats');
}

export function getCanvasOutputFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.canvasOutputFolder, 'Canvas');
}

export function getWebReaderOutputFullPath(settings: AIOrganiserSettings): string {
    return feedPath(settings, 'webReaderOutputFolder');
}

export function getKindleOutputFullPath(settings: AIOrganiserSettings): string {
    return feedPath(settings, 'kindleOutputFolder');
}

export function getNewsletterOutputFullPath(settings: AIOrganiserSettings): string {
    return feedPath(settings, 'newsletterOutputFolder');
}

export function getTranscriptFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.transcriptFolder, 'Transcripts');
}

export function getSketchOutputFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.sketchOutputFolder, 'Sketches');
}

export function getResearchOutputFullPath(settings: AIOrganiserSettings): string {
    return resolveOutputPath(settings, settings.researchOutputFolder, 'Research');
}

/** A non-null, non-array object: the only shape a record-shaped setting may have (`typeof [] === 'object'` is not enough). */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A number from a number or a string; any other value is NaN. Never calls `Number()` on an object, whose `toString` can throw. */
export function toNumberSafe(value: unknown): number {
    return typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN;
}

/**
 * Stands in for an include list whose every entry was unusable. It names a hidden folder, which no
 * note is ever in, so the scope matches nothing. An empty list would mean "the whole vault".
 */
export const UNMATCHABLE_SCOPE_FOLDER = '.ai-organiser-invalid-scope';

/**
 * A folder list that RESTRICTS something: usable entries are kept; if the stored value asked for a
 * restriction but nothing in it is usable (`[null]`, `{}`, a number), the result is one unmatchable
 * entry, never `[]`. Only a genuinely empty value (absent, `[]`, a blank string) is the unrestricted list.
 */
export function restrictiveFolderList(value: unknown): string[] {
    if (value === undefined || value === null) return [];
    const usable = typeof value === 'string'
        ? (value.trim() === '' ? [] : [value.trim()])
        : Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()) : [];
    if (usable.length > 0) return usable;
    const asked = typeof value === 'string' ? value.trim() !== '' : Array.isArray(value) ? value.length > 0 : true;
    return asked ? [UNMATCHABLE_SCOPE_FOLDER] : [];
}

/** True when a stored exclusion list asked for something that cannot be read: it cannot simply be dropped. */
export function hasUnreadableExclusion(value: unknown): boolean {
    if (value === undefined || value === null || typeof value === 'string') return false;
    return !Array.isArray(value) || value.some((v) => typeof v !== 'string');
}

/**
 * Close an include scope without losing what the user chose: each folder moves under the unmatchable
 * folder, where no note is, and stays readable in settings so it can be chosen again.
 */
export function closedIncludeScope(include: readonly string[]): string[] {
    if (include.length === 0) return [UNMATCHABLE_SCOPE_FOLDER];
    return include.map((f) => (isClosedScopeEntry(f) ? f : `${UNMATCHABLE_SCOPE_FOLDER}/${f}`));
}

export const isClosedScopeEntry = (folder: string): boolean =>
    folder === UNMATCHABLE_SCOPE_FOLDER || folder.startsWith(`${UNMATCHABLE_SCOPE_FOLDER}/`);

/** The per-deployment RPM map in its canonical form: trimmed names, finite positive whole numbers; the first spelling of a name wins. */
export function canonicalRpmMap(raw: unknown): Record<string, number> {
    const clean: Record<string, number> = {};
    if (isPlainRecord(raw)) {
        for (const [k, v] of Object.entries(raw)) {
            const name = String(k).trim();
            const n = Math.floor(toNumberSafe(v));
            if (name && Number.isFinite(n) && n >= 1 && !Object.prototype.hasOwnProperty.call(clean, name)) clean[name] = n;
        }
    }
    return clean;
}

/**
 * Settings keys that decide where plugin output is written. Used to validate them against the
 * protected-folder list and to revert a change that would collide with it.
 */
export const OUTPUT_ROOT_SETTING_KEYS = [
    'pluginFolder', 'outputRootFolder', 'configFolderPath', 'transcriptFolder', 'transcriptOutputFolder',
    'minutesOutputFolder', 'exportOutputFolder', 'flashcardFolder', 'chatExportFolder', 'chatRootFolder',
    'presentationOutputFolder', 'canvasOutputFolder', 'webReaderOutputFolder', 'kindleOutputFolder',
    'newsletterOutputFolder', 'notebooklmExportFolder', 'sketchOutputFolder', 'researchOutputFolder',
    'audioNarrationOutputFolder', 'aiWorkspacePackFolder', 'feedsFolder',
] as const;

/**
 * Get all plugin-managed folders that should be auto-excluded from tagging.
 * When output root equals plugin folder, just exclude pluginFolder (current behavior).
 * When split, exclude config root + each managed output subfolder individually.
 */
export function getPluginManagedFolders(settings: AIOrganiserSettings): string[] {
    const pluginFolder = normalizeFolderSegment(settings.pluginFolder, DEFAULT_PLUGIN_FOLDER);
    const outputRoot = getEffectiveOutputRoot(settings);
    // Context packs are plugin output, kept out of tagging and protected folders; only while the feature is on.
    const packs = isFeatureEnabled(settings, 'ai-workspaces') && settings.aiWorkspacePackFolder?.trim() ? [settings.aiWorkspacePackFolder.trim()] : [];

    // An inbox folder itself is never managed, even when minutes are set to arrive in it (nor is a folder around an inbox).
    const minutes = getMinutesOutputFullPath(settings);
    const holdsInbox = (settings.sweepInboxFolders ?? []).map(normalisePath).filter(Boolean).some((f) => isInsideOrEqual(f, minutes));
    const minutesManaged = holdsInbox ? [] : [minutes];

    if (outputRoot === pluginFolder) {
        const inboxMinutes = minutesFolderInInbox(settings) === null ? [] : minutesManaged;
        return [...new Set([pluginFolder, ...inboxMinutes, ...feedDestinations(settings), ...packs])]; // Same root — just exclude pluginFolder (and the Feeds folder's destinations, when one is in use)
    }

    // When split, exclude config root + each managed output subfolder
    return [...new Set([
        pluginFolder,
        getTranscriptFullPath(settings),
        getTranscriptOutputFullPath(settings),
        getAudioNarrationFullPath(settings),
        ...minutesManaged,
        getExportOutputFullPath(settings),
        getFlashcardFullPath(settings),
        getChatExportFullPath(settings),
        getChatRootFullPath(settings),
        getCanvasOutputFullPath(settings),
        getWebReaderOutputFullPath(settings),
        getKindleOutputFullPath(settings),
        getNewsletterOutputFullPath(settings),
        getNotebookLMExportFullPath(settings),
        getSketchOutputFullPath(settings),
        getResearchOutputFullPath(settings),
        getPresentationOutputFullPath(settings),
        getOutputSubfolderPath(settings, DEFAULT_RECORDING_FOLDER),
        getOutputSubfolderPath(settings, SWEEP_ARCHIVE_FOLDER),
        ...packs,
    ])];
}

/** Where decks and storylines are written: a subfolder of the plugin folder, whatever the output root is. */
export function getPresentationOutputFullPath(settings: AIOrganiserSettings): string {
    const pluginFolder = normalizeFolderSegment(settings.pluginFolder, DEFAULT_PLUGIN_FOLDER);
    return `${pluginFolder}/${normalizeFolderSegment(settings.presentationOutputFolder, 'Presentations')}`;
}

/** Output subfolder the inbox sweep archives into. */
export const SWEEP_ARCHIVE_FOLDER = 'Archive';

/** Full absolute path to the chat root folder (conversations + projects). */
export function getChatRootFullPath(settings: AIOrganiserSettings): string {
    const root = (settings.chatRootFolder || 'AI Chat').trim();
    // chatRootFolder is relative to the effective output root, like other output folders
    return resolveOutputPath(settings, root, 'AI Chat');
}

/**
 * Pure function: migrates old settings to current schema.
 * Called from loadSettings() in main.ts.
 * All migration logic lives here for testability.
 */
/** The routed-task fields of a stored approval, validated one by one (an unusable field is dropped, never guessed). */
function carryRoutedFields(x: Record<string, unknown>): Partial<ApprovalRecord['tasks'][number]> {
    const out: Partial<ApprovalRecord['tasks'][number]> = {};
    if (x.routingMode === 'routed') out.routingMode = 'routed';
    if (typeof x.kind === 'string' && ['next_action', 'waiting_for', 'project', 'someday_maybe'].includes(x.kind)) out.kind = x.kind as SweepItemKind;
    const dest = x.destination && typeof x.destination === 'object' ? (x.destination as Record<string, unknown>) : null;
    if (dest?.type === 'list' && typeof dest.listId === 'string' && dest.listId !== '') out.destination = { type: 'list', listId: dest.listId };
    else if (dest?.type === 'report-only') out.destination = { type: 'report-only' };
    else if (dest?.type === 'agenda') out.destination = { type: 'agenda' };
    if (isValidDue(x.due)) out.due = x.due;
    if (typeof x.needsDateAtApproval === 'boolean') out.needsDateAtApproval = x.needsDateAtApproval;
    const target = x.target && typeof x.target === 'object' ? (x.target as Record<string, unknown>) : null;
    if (target && typeof target.listId === 'string' && target.listId !== '') out.target = { listId: target.listId };
    const wire = x.wire && typeof x.wire === 'object' ? (x.wire as Record<string, unknown>) : null;
    // The frozen payload is one contract: with an unusable date the whole payload is dropped (and re-frozen from the task), never half kept.
    if (wire && typeof wire.title === 'string' && typeof wire.notes === 'string' && (wire.due === undefined || isValidDue(wire.due))) out.wire = { title: wire.title, notes: wire.notes, ...(wire.due !== undefined ? { due: wire.due } : {}) };
    if (typeof x.projectId === 'string' && x.projectId !== '') out.projectId = x.projectId;
    if (x.remoteStatus === 'needsAction' || x.remoteStatus === 'completed' || x.remoteStatus === 'deleted') out.remoteStatus = x.remoteStatus;
    if (typeof x.checkedAt === 'number' && Number.isFinite(x.checkedAt) && x.checkedAt >= 0) out.checkedAt = x.checkedAt;
    if (x.reportTicked === true) out.reportTicked = true;
    // Meeting-action tasks only: the identity and the Google id survive a reload; any other record is untouched.
    if (x.source === 'meeting-action' && typeof x.meetingId === 'string' && x.meetingId !== '' && typeof x.blockId === 'string' && x.blockId !== '') {
        out.source = 'meeting-action';
        out.meetingId = x.meetingId;
        out.blockId = x.blockId;
        if (typeof x.remoteTaskId === 'string' && x.remoteTaskId !== '') out.remoteTaskId = x.remoteTaskId;
        if (typeof x.attemptedAt === 'number' && Number.isFinite(x.attemptedAt) && x.attemptedAt >= 0) out.attemptedAt = x.attemptedAt;
    }
    return out;
}

/** A disposition's filing choice and its outcome, kept only when well formed; anything else is dropped (the note is then left where it is). */
function carryFiling(x: Record<string, unknown>): Pick<Disposition, 'filing' | 'filed'> {
    const f = x.filing as Record<string, unknown> | undefined;
    const filing: Filing | undefined = f?.type === 'trash' ? { type: 'trash' } : f?.type === 'move' && typeof f.folder === 'string' && f.folder.trim() !== '' ? { type: 'move', folder: f.folder } : undefined;
    if (!filing) return {};
    return { filing, ...(x.filed === 'done' || x.filed === 'skipped' ? { filed: x.filed } : {}) };
}

export function migrateOldSettings(oldSettings: Record<string, unknown> | null): Record<string, unknown> | null {
    if (!oldSettings) return oldSettings;

    // Retire the Simplified-Chinese locale: English is the only interface
    // language now. Coerce any stored 'zh-cn' so the setting stays valid.
    if (oldSettings.interfaceLanguage === 'zh-cn') {
        oldSettings.interfaceLanguage = 'en';
    }

    // Once, and before anything below changes the search switch: who used search with a limit per note is asked before more text is sent.
    if (typeof oldSettings.askBeforeWholeNotes !== 'boolean') {
        const flags = oldSettings.featureFlags as Record<string, unknown> | null | undefined;
        // Read as the feature migration reads it: only a real yes or no counts. Not known: ask.
        oldSettings.askBeforeWholeNotes = [flags?.['semantic-search'], oldSettings.enableSemanticSearch].find((v) => typeof v === 'boolean') ?? true;
    }

    // Plaud import mode: anything but an explicit `audio` or `auto` is the transcript default (fail closed to the old behaviour).
    if (oldSettings.plaudImportAs !== undefined && oldSettings.plaudImportAs !== 'transcript' && oldSettings.plaudImportAs !== 'audio' && oldSettings.plaudImportAs !== 'auto') {
        oldSettings.plaudImportAs = 'transcript';
    }

    // Plaud meeting pipeline: every new key falls back to its default when malformed (an idempotent guard, order-safe).
    {
        const o = oldSettings;
        if (typeof o.plaudAutoCheck !== 'boolean') o.plaudAutoCheck = true;
        if (typeof o.plaudSetupVerifiedAt !== 'string' || Number.isNaN(Date.parse(o.plaudSetupVerifiedAt))) o.plaudSetupVerifiedAt = null;
        o.plaudAutoCheckIntervalMins = normaliseAutoFetchMins(o.plaudAutoCheckIntervalMins);
        if (typeof o.plaudAutoProcess !== 'boolean') o.plaudAutoProcess = false;
        if (!isMeetingConsent(o.plaudAutoProcessConsent)) o.plaudAutoProcessConsent = null;
        if (!Array.isArray(o.meetingMyNames) || !o.meetingMyNames.every((n) => typeof n === 'string')) o.meetingMyNames = [];
        if (typeof o.meetingNameSpeakers !== 'boolean') o.meetingNameSpeakers = true;
        if (typeof o.meetingNamesFirst !== 'boolean') o.meetingNamesFirst = false;
        if (typeof o.meetingDocuments !== 'boolean') o.meetingDocuments = false;
        if (typeof o.meetingTaskList !== 'boolean') o.meetingTaskList = false;
        if (typeof o.meetingAddTranscript !== 'boolean') o.meetingAddTranscript = false;
        if (o.meetingNoteChanges !== true) o.meetingNoteChanges = false;
        if (o.meetingPartCoverage !== true) o.meetingPartCoverage = false;
        if (!Array.isArray(o.meetingKnownPeople) || !o.meetingKnownPeople.every((n) => typeof n === 'string')) o.meetingKnownPeople = [];
        if (!Array.isArray(o.meetingTranscriptCorrections) || !o.meetingTranscriptCorrections.every((n) => typeof n === 'string')) o.meetingTranscriptCorrections = [];
        if (typeof o.meetingTranscriptImport !== 'boolean') o.meetingTranscriptImport = false;
        if (typeof o.meetingInboxEnabled !== 'boolean') o.meetingInboxEnabled = false;
        if (typeof o.meetingInboxFolder !== 'string') o.meetingInboxFolder = 'Meeting inbox';
        if (typeof o.meetingUsePlaudTranscript !== 'boolean') o.meetingUsePlaudTranscript = false;
        if (o.meetingSummaryStyle !== 'sections') o.meetingSummaryStyle = 'classic';
        if (o.meetingReadWhole !== true) o.meetingReadWhole = false;
        if (o.meetingNoteFunctions !== true) o.meetingNoteFunctions = false;
        if (o.meetingExecLayout !== true) o.meetingExecLayout = false;
        if (o.meetingLevelsLayout !== true) o.meetingLevelsLayout = false;
        if (o.meetingActionChoices !== true) o.meetingActionChoices = false;
        if (typeof o.meetingActionsListId !== 'string') o.meetingActionsListId = '';
        if (typeof o.meetingWaitingListId !== 'string') o.meetingWaitingListId = '';
        if (typeof o.meetingActionsNoteLink !== 'boolean') o.meetingActionsNoteLink = true;
        if (typeof o.noteFiling !== 'boolean') o.noteFiling = false;
        if (typeof o.filingAiSuggest !== 'boolean') o.filingAiSuggest = false;
        if (typeof o.weeklyRhythm !== 'boolean') o.weeklyRhythm = false;
        if (typeof o.peopleNotesFolder !== 'string') o.peopleNotesFolder = '';
        if (typeof o.laterFolder !== 'string') o.laterFolder = '';
        if (typeof o.laterDeviceId !== 'string') o.laterDeviceId = '';
        if (typeof o.feedsFolder !== 'string') o.feedsFolder = '';
        if (typeof o.meetingActionsDeviceId !== 'string') o.meetingActionsDeviceId = '';
    }

    // The AI mark's property: anything but an explicit opt-in is the shared `status` (fail closed to the old behaviour).
    if (oldSettings.aiStatusProperty !== undefined && oldSettings.aiStatusProperty !== 'status' && oldSettings.aiStatusProperty !== 'aio-status') {
        oldSettings.aiStatusProperty = 'status';
    }

    // Migrate old Ollama settings to local
    if (oldSettings.serviceType === 'ollama') {
        oldSettings.serviceType = 'local';
        oldSettings.localEndpoint = oldSettings.ollamaEndpoint;
        oldSettings.localModel = oldSettings.ollamaModel;
        delete oldSettings.ollamaEndpoint;
        delete oldSettings.ollamaModel;
    }

    // Migrate old tag range settings to maxTags
    if (!oldSettings.maxTags) {
        oldSettings.maxTags = oldSettings.tagRangeGenerateMax ||
                              oldSettings.tagRangePredefinedMax ||
                              DEFAULT_SETTINGS.maxTags;
    }

    // Migrate old summary persona ID
    if (oldSettings.defaultSummaryPersona === 'student') {
        oldSettings.defaultSummaryPersona = 'brief';
    }

    // Retire the legacy HTML presentation engine: structured-IR is now the only
    // path, so coerce any stored 'html-legacy' choice (2026-06 retirement).
    if (oldSettings.presentationExportEngine === 'html-legacy') {
        oldSettings.presentationExportEngine = 'structured-ir';
    }

    // The Plan choice is remembered in the create panel (2026-12). Seed it once from the retired
    // Consultant-quality toggle, then drop that toggle and the storyline gate: an outline is always
    // reviewed, and Straight to slides is the way to skip the review. Idempotent.
    if (oldSettings.presentationPlanMode !== 'storyline' && oldSettings.presentationPlanMode !== 'direct') {
        oldSettings.presentationPlanMode = oldSettings.presentationConsultantMode === true ? 'storyline' : 'direct';
    }
    delete oldSettings.presentationConsultantMode;
    delete oldSettings.presentationStorylineGate;

    // Per-role model selection (plan Cluster B): ensure the object + both keys exist
    // (default null = "Main"). Coerce a malformed stored value to the safe default.
    const roles = oldSettings.presentationModelRoles;
    if (!isPlainRecord(roles)) {
        oldSettings.presentationModelRoles = { storyboardGenerator: null, independentCritic: null, slideDesigner: null };
    } else {
        const r = roles;
        if (typeof r.storyboardGenerator !== 'string') r.storyboardGenerator = null;
        if (typeof r.independentCritic !== 'string') r.independentCritic = null;
        if (typeof r.slideDesigner !== 'string') r.slideDesigner = null;
    }
    // Slide designer framework: a stored file without the keys resolves the feature off.
    if (typeof oldSettings.presentationDesignerFramework !== 'boolean') oldSettings.presentationDesignerFramework = false;
    if (!isPlainRecord(oldSettings.presentationDesignerOverrides)) oldSettings.presentationDesignerOverrides = {};

    // A stored template profile is read through its one reader: anything it refuses (another schema version, a broken
    // binding) becomes null, so the user reviews the template again instead of exporting with a guess (D3).
    if (oldSettings.slideTemplateProfile !== undefined && oldSettings.slideTemplateProfile !== null && !parseTemplateProfile(oldSettings.slideTemplateProfile).ok) {
        oldSettings.slideTemplateProfile = null;
    }

    // The retired "comprehensive" length is now "detailed". "detailed" is a current
    // value and this runs on every load, so it is never rewritten.
    if (oldSettings.summaryLength === 'comprehensive') {
        oldSettings.summaryLength = 'detailed';
    }

    // Migrate legacy sketch output folder: full path → subfolder only
    if (oldSettings.sketchOutputFolder === 'AI-Organiser/Sketches') {
        oldSettings.sketchOutputFolder = 'Sketches';
    }

    // Backfill the Slides side-rail layout slice for settings saved before it existed.
    const pl = oldSettings.presLayout;
    if (!isPlainRecord(pl)) {
        oldSettings.presLayout = { railCollapsed: false, railWidthPx: 360, filmstripCollapsed: false };
    }

    migrateDeprecatedGeminiIds(oldSettings);

    // Phase 2 TRA: Migrate minutesDefaultPersona + minutesDetailLevel → minutesStyle
    if (!oldSettings.minutesStyle && (oldSettings.minutesDefaultPersona || oldSettings.minutesDetailLevel)) {
        const persona = oldSettings.minutesDefaultPersona || 'standard';
        const detail = oldSettings.minutesDetailLevel || 'standard';

        if (persona === 'governance' || detail === 'detailed') {
            oldSettings.minutesStyle = 'detailed';
        } else if (detail === 'concise') {
            oldSettings.minutesStyle = 'smart-brevity';
        } else if (detail === 'template') {
            oldSettings.minutesStyle = 'guided';
        } else {
            // Covers 'standard' persona + 'standard' detail, and any custom persona
            oldSettings.minutesStyle = 'standard';
        }
        delete oldSettings.minutesDefaultPersona;
        delete oldSettings.minutesDetailLevel;
    }

    // Rename PDF-specific NotebookLM settings to format-agnostic names.
    // Guard: only copy when new key is absent — handles re-entrant migration and sync conflicts.
    if ('notebooklmPdfIncludeFrontmatter' in oldSettings && !('notebooklmIncludeFrontmatter' in oldSettings)) {
        oldSettings.notebooklmIncludeFrontmatter = oldSettings.notebooklmPdfIncludeFrontmatter;
        delete oldSettings.notebooklmPdfIncludeFrontmatter;
    }
    if ('notebooklmPdfIncludeTitle' in oldSettings && !('notebooklmIncludeTitle' in oldSettings)) {
        oldSettings.notebooklmIncludeTitle = oldSettings.notebooklmPdfIncludeTitle;
        delete oldSettings.notebooklmPdfIncludeTitle;
    }

    // Default thinking OFF (presentation-depth-controls D3). Obsidian persists the
    // full default-shaped settings after any save, so most existing users have the
    // PRIOR default `claudeThinkingMode: 'adaptive'` PERSISTED (not implicit) — a bare
    // default flip wouldn't reach them. So flip a persisted 'adaptive' → 'standard'
    // ONCE, guarded by thinkingDefaultOffV1 (default FALSE so it can't persist ahead of
    // the flip). A deliberate re-enable AFTER the guard is set persists with the guard
    // already true → never re-flipped. 'standard'/absent values are left untouched.
    // NOT provider-gated: thinking applies to the Claude path on any provider, and the
    // Research Deep-thinking toggle restores depth where it matters.
    if (oldSettings.thinkingDefaultOffV1 !== true) {
        if (oldSettings.claudeThinkingMode === 'adaptive') {
            oldSettings.claudeThinkingMode = 'standard';
        }
        oldSettings.thinkingDefaultOffV1 = true;
    }

    // Validate the attachment-text cap (azure-capability-completion-v2 Phase 1): coerce to a
    // finite int in [1000, 1_000_000], else the standard this file was made with. A 0/negative/garbage value would
    // otherwise disable or unbound the per-note work cap.
    {
        const n = Math.floor(toNumberSafe(oldSettings.maxAttachmentCharsPerNote));
        oldSettings.maxAttachmentCharsPerNote = Number.isFinite(n)
            ? Math.min(1_000_000, Math.max(1000, n))
            : 50_000;
    }

    // The standard of a file from before 2026-12, which a new install no longer has: the empty sections below a note.
    if (typeof oldSettings.autoEnsureNoteStructure !== 'boolean') oldSettings.autoEnsureNoteStructure = true;

    migrateVisualSearchSettings(oldSettings);
    migrateProtectedAndAttachmentSettings(oldSettings);
    migrateAgentIndexAndInventorySettings(oldSettings);
    migrateSweepSettings(oldSettings);
    migrateCaptureSettings(oldSettings);
    migrateUpkeepSettings(oldSettings);

    migrateAzureSettings(oldSettings);
    migrateBrandSettings(oldSettings);
    migrateFeatureFlags(oldSettings);
    migratePickerTaxonomy(oldSettings);
    migrateLocalOnnxConsent(oldSettings);
    migrateNewsletterAudioSettings(oldSettings);

    return oldSettings;
}

/** A stored whole number inside [min, max]. Anything else, a blank string included, is `fallback`. */
function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' && typeof value !== 'string') return fallback;
    // Number('') and Number('  ') are 0: a blank is "no value", not a request for the minimum.
    if (typeof value === 'string' && value.trim() === '') return fallback;
    const n = toNumberSafe(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
}

/**
 * Newsletter audio mode + catch-up limits. Order-safe and idempotent.
 *
 * The mode is derived ONCE from what the install did before it existed: audio on => `daily`
 * (today's pipeline, byte-identical); anything else takes the default, which changes nothing
 * for them because audio was off. A valid stored mode is never overwritten.
 */
export function migrateNewsletterAudioSettings(old: Record<string, unknown>): void {
    old.newsletterAudioMode = deriveAudioMode(old);
    old.newsletterCatchUpLookbackDays = boundedInt(old.newsletterCatchUpLookbackDays, DEFAULT_SETTINGS.newsletterCatchUpLookbackDays, 1, 14);
    old.newsletterCatchUpMaxMins = boundedInt(old.newsletterCatchUpMaxMins, DEFAULT_SETTINGS.newsletterCatchUpMaxMins, 5, 20);
    old.newsletterCatchUpStatusBar = typeof old.newsletterCatchUpStatusBar === 'boolean' ? old.newsletterCatchUpStatusBar : true;
    old.newsletterCatchUpAudioCleanupDays = normaliseCleanupDays(old.newsletterCatchUpAudioCleanupDays);
    // Fail closed: only the exact value 'replace' enables automatic replacement.
    old.newsletterCatchUpWhenBehind = normaliseWhenBehind(old.newsletterCatchUpWhenBehind);
    old.newsletterAudioModeNoticeShown = old.newsletterAudioModeNoticeShown === true;
    // Fail closed: anything this build does not ship (including a value from a newer or older build) is off.
    old.newsletterReadMode = isReadMode(old.newsletterReadMode) ? old.newsletterReadMode : DEFAULT_READ_MODE;
}

/** A Drive folder ID: letters, digits, `_` and `-`, at least 10 characters. */
export const DRIVE_FOLDER_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/;

/**
 * Coerce the agent-index and cloud-inventory settings to valid shapes. Order-safe and idempotent;
 * an invalid entry is dropped, never repaired by guessing.
 */
export function migrateAgentIndexAndInventorySettings(old: Record<string, unknown>): void {
    const strings = (value: unknown): string[] => {
        // A lone string is one folder, never "nothing": dropping it would widen an include list to the whole vault.
        if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()];
        return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : [];
    };
    const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);
    const d = DEFAULT_SETTINGS;

    old.agentIndexOutputPath = typeof old.agentIndexOutputPath === 'string' && old.agentIndexOutputPath.trim() !== ''
        ? old.agentIndexOutputPath.trim()
        : d.agentIndexOutputPath;
    // An include list narrows the index: an unusable value must keep it narrow, never widen it to the whole vault.
    old.agentIndexIncludeFolders = restrictiveFolderList(old.agentIndexIncludeFolders);
    // An exclusion that cannot be read would let its folder into the index: index nothing until the user chooses again.
    if (hasUnreadableExclusion(old.agentIndexExcludeFolders)) {
        old.agentIndexIncludeFolders = closedIncludeScope(old.agentIndexIncludeFolders as string[]);
    }
    old.agentIndexExcludeFolders = strings(old.agentIndexExcludeFolders);
    if ((old.agentIndexIncludeFolders as string[]).some(isClosedScopeEntry)) {
        logger.warn('Settings', 'The stored agent index folder lists could not be read, so nothing is indexed until they are chosen again');
    }
    old.agentIndexAutoRebuild = old.agentIndexAutoRebuild === 'on-change' ? 'on-change' : 'off';
    old.agentIndexIncludeAliases = bool(old.agentIndexIncludeAliases, false);
    old.agentIndexIncludeHeadings = bool(old.agentIndexIncludeHeadings, false);
    old.agentIndexFrontmatterKeys = strings(old.agentIndexFrontmatterKeys);
    old.agentIndexExportUnresolvedLinks = bool(old.agentIndexExportUnresolvedLinks, false);
    old.agentInstructionsWrite = old.agentInstructionsWrite === true;
    old.agentConnectorScopeStale = old.agentConnectorScopeStale === true;
    old.agentConnectorWriteBack = old.agentConnectorWriteBack === true;
    old.agentConnectorWriteBackConfirm = old.agentConnectorWriteBackConfirm !== false;
    old.agentConnectorConfirmPacks = old.agentConnectorConfirmPacks === true;
    old.agentConnectorFolder = typeof old.agentConnectorFolder === 'string' ? old.agentConnectorFolder.trim() : d.agentConnectorFolder;
    old.agentInstructionsPath = typeof old.agentInstructionsPath === 'string' && old.agentInstructionsPath.trim() !== '' ? old.agentInstructionsPath.trim() : d.agentInstructionsPath;
    old.aiShareFolders = normaliseShareFolders(old.aiShareFolders);
    old.aiShareRequireOptIn = old.aiShareRequireOptIn === true;
    old.aiWorkspacePackFolder = typeof old.aiWorkspacePackFolder === 'string' && old.aiWorkspacePackFolder.trim() !== '' ? old.aiWorkspacePackFolder.trim() : d.aiWorkspacePackFolder;
    // A live approval that no longer validates may still name a file in Drive: that file is retired, never forgotten.
    const revocations = normaliseRevocations(old.aiWorkspaceLiveRevocations);
    if (old.aiWorkspaces && typeof old.aiWorkspaces === 'object') {
        for (const raw of Object.values(old.aiWorkspaces as Record<string, unknown>)) {
            const rec = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
            if (!rec || rec.live === undefined || normaliseLive(rec.live)) continue;
            const dest = readableDestination(rec.live);
            if (dest && typeof rec.anchorId === 'string') revocations.push({ aioId: rec.anchorId, ...dest, projectName: '', requestedAt: new Date().toISOString() });
        }
    }
    old.aiWorkspaces = normaliseWorkspaces(old.aiWorkspaces);
    old.aiWorkspaceLiveRevocations = normaliseRevocations(revocations);
    old.aiWorkspaceLiveFolder = typeof old.aiWorkspaceLiveFolder === 'string' ? old.aiWorkspaceLiveFolder.trim() : d.aiWorkspaceLiveFolder;
    old.aiWorkspaceLiveDelayMinutes = typeof old.aiWorkspaceLiveDelayMinutes === 'number' && Number.isFinite(old.aiWorkspaceLiveDelayMinutes)
        ? Math.min(60, Math.max(1, Math.round(old.aiWorkspaceLiveDelayMinutes))) : d.aiWorkspaceLiveDelayMinutes;
    old.aiWorkspaceLiveStatus = normaliseLiveStatus(old.aiWorkspaceLiveStatus, Object.keys(old.aiWorkspaces as Record<string, unknown>));
    old.aiWorkspaceChatMap = normaliseChatMap(old.aiWorkspaceChatMap);
    // Import from Claude: text fields trimmed, numbers clamped (idempotent; an absent or invalid value takes the default).
    const clampInt = (v: unknown, lo: number, hi: number, fallback: number): number =>
        typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;
    old.claudeImportSourceFolder = typeof old.claudeImportSourceFolder === 'string' ? old.claudeImportSourceFolder.trim() : d.claudeImportSourceFolder;
    old.claudeImportDestination = typeof old.claudeImportDestination === 'string' && old.claudeImportDestination.trim() !== '' ? old.claudeImportDestination.trim() : d.claudeImportDestination;
    old.claudeImportMaxKB = clampInt(old.claudeImportMaxKB, 16, 4096, d.claudeImportMaxKB);
    old.claudeImportStabilitySeconds = clampInt(old.claudeImportStabilitySeconds, 5, 600, d.claudeImportStabilitySeconds);
    old.claudeImportAutoMinutes = typeof old.claudeImportAutoMinutes === 'number' && Number.isFinite(old.claudeImportAutoMinutes) && Math.round(old.claudeImportAutoMinutes) === 0
        ? 0 : clampInt(old.claudeImportAutoMinutes, 2, 240, d.claudeImportAutoMinutes);
    old.claudeImportDeviceId = typeof old.claudeImportDeviceId === 'string' ? old.claudeImportDeviceId : d.claudeImportDeviceId;
    old.aiHandbacks = normaliseHandbacks(old.aiHandbacks);

    old.cloudInventoryScriptUrl = typeof old.cloudInventoryScriptUrl === 'string' ? old.cloudInventoryScriptUrl.trim() : '';
    const pairs = Array.isArray(old.cloudInventoryPairs) ? old.cloudInventoryPairs : [];
    const seen = new Set<string>();
    old.cloudInventoryPairs = pairs.flatMap((p): CloudInventoryPair[] => {
        if (!p || typeof p !== 'object') return [];
        const r = p as Record<string, unknown>;
        if (typeof r.id !== 'string' || r.id === '' || seen.has(r.id)) return [];
        if (typeof r.driveFolderId !== 'string' || !DRIVE_FOLDER_ID_PATTERN.test(r.driveFolderId)) return [];
        // An empty string is the vault root; anything that is not a string is not a destination at all.
        if (typeof r.vaultFolder !== 'string') return [];
        seen.add(r.id);
        return [{
            id: r.id,
            vaultFolder: r.vaultFolder,
            driveFolderId: r.driveFolderId,
            label: typeof r.label === 'string' && r.label.trim() !== '' ? r.label.trim() : undefined,
            placement: r.placement === 'inside' ? 'inside' : 'beside',
            localMountFolder: typeof r.localMountFolder === 'string' && r.localMountFolder.trim() !== '' ? r.localMountFolder.trim() : undefined,
        }];
    });
    old.cloudInventoryMaxFolders = boundedInt(old.cloudInventoryMaxFolders, d.cloudInventoryMaxFolders, 1, 5000);
    old.cloudInventoryMaxFiles = boundedInt(old.cloudInventoryMaxFiles, d.cloudInventoryMaxFiles, 1, 50000);
    old.cloudInventoryDeadlineMinutes = boundedInt(old.cloudInventoryDeadlineMinutes, d.cloudInventoryDeadlineMinutes, 1, 30);

    const checked = old.cloudInventoryLastChecked;
    const cleaned: Record<string, string> = {};
    if (checked && typeof checked === 'object' && !Array.isArray(checked)) {
        for (const [k, v] of Object.entries(checked as Record<string, unknown>)) if (typeof v === 'string') cleaned[k] = v;
    }
    old.cloudInventoryLastChecked = cleaned;

    const test = old.cloudInventoryLastTest as Record<string, unknown> | null | undefined;
    old.cloudInventoryLastTest =
        test && typeof test === 'object' && typeof test.ok === 'boolean' && typeof test.configHash === 'string' && typeof test.at === 'string'
            ? {
                ok: test.ok,
                configHash: test.configHash,
                at: test.at,
                scriptVersion: typeof test.scriptVersion === 'number' ? test.scriptVersion : undefined,
                rootsHash: typeof test.rootsHash === 'string' ? test.rootsHash : undefined,
            }
            : null;
}

/** Coerce the vault upkeep settings to valid shapes. Order-safe and idempotent. */
export function migrateUpkeepSettings(old: Record<string, unknown>): void {
    const d = DEFAULT_SETTINGS;
    const intervals = ['off', 'hourly', 'daily', 'weekly', 'custom'];
    old.upkeepInterval = typeof old.upkeepInterval === 'string' && intervals.includes(old.upkeepInterval) ? old.upkeepInterval : d.upkeepInterval;
    old.upkeepCustomMinutes = boundedInt(old.upkeepCustomMinutes, d.upkeepCustomMinutes, 15, 10080);
    const t = (old.upkeepTasks && typeof old.upkeepTasks === 'object' ? old.upkeepTasks : {}) as Record<string, unknown>;
    old.upkeepTasks = { agentIndex: t.agentIndex === true, inventories: t.inventories === true, attachments: t.attachments === true };
    old.upkeepAutoRefreshIndex = old.upkeepAutoRefreshIndex === true;
    old.upkeepIncludeDuplicates = old.upkeepIncludeDuplicates === true;
    old.upkeepReportFolder = typeof old.upkeepReportFolder === 'string' ? old.upkeepReportFolder.trim() : '';
    old.upkeepRunOnMobile = old.upkeepRunOnMobile === true;
    old.upkeepRunCapSeconds = boundedInt(old.upkeepRunCapSeconds, d.upkeepRunCapSeconds, 10, 900);
    const last = old.upkeepLastRun as Record<string, unknown> | null | undefined;
    const taskNames = ['agentIndex', 'inventories', 'attachments'];
    const taskStatuses = ['ok', 'skipped', 'failed', 'cancelled'];
    const outcomes = last && Array.isArray(last.outcomes)
        ? last.outcomes.map((o) => {
            const x = o as Record<string, unknown> | null;
            return x && typeof x === 'object' && typeof x.task === 'string' && taskNames.includes(x.task) && typeof x.status === 'string' && taskStatuses.includes(x.status)
                ? { task: x.task, status: x.status, reason: typeof x.reason === 'string' ? x.reason : undefined, counts: x.counts && typeof x.counts === 'object' ? x.counts : {}, omitted: typeof x.omitted === 'number' ? x.omitted : 0 }
                : null;
        })
        : [];
    // Rebuild the record from validated parts; one bad outcome discards the whole saved run.
    old.upkeepLastRun = last && typeof last === 'object' && typeof last.startedAt === 'string' && typeof last.endedAt === 'number' && typeof last.durationMs === 'number'
        && typeof last.status === 'string' && ['ok', 'partial', 'failed'].includes(last.status) && Array.isArray(last.outcomes) && outcomes.length === last.outcomes.length && outcomes.every(Boolean)
        ? { startedAt: last.startedAt, endedAt: last.endedAt, durationMs: last.durationMs, trigger: last.trigger === 'scheduled' ? 'scheduled' : last.trigger === 'preview' ? 'preview' : 'manual', status: last.status, outcomes, totals: last.totals && typeof last.totals === 'object' ? last.totals : {} }
        : null;
    const kept = old.upkeepLastProposals as Record<string, unknown> | null | undefined;
    old.upkeepLastProposals = kept && typeof kept === 'object' && Array.isArray(kept.items) && typeof kept.omitted === 'number'
        ? { items: kept.items.filter((p) => p && typeof p === 'object' && typeof (p as { kind?: unknown }).kind === 'string').slice(0, 200), omitted: Math.max(0, Math.floor(kept.omitted)) }
        : null;
    old.upkeepFailures = boundedInt(old.upkeepFailures, 0, 0, 100);
    old.upkeepLastNotified = typeof old.upkeepLastNotified === 'string' ? old.upkeepLastNotified : '';
}

/** Coerce the capture inbox settings to valid shapes. Order-safe and idempotent. */
export function migrateCaptureSettings(old: Record<string, unknown>): void {
    const d = DEFAULT_SETTINGS;
    old.captureOnOpen = old.captureOnOpen === true;
    old.captureOnOpenMaxPerRun = boundedInt(old.captureOnOpenMaxPerRun, d.captureOnOpenMaxPerRun, 1, 10);
    old.captureMaxPerRun = boundedInt(old.captureMaxPerRun, d.captureMaxPerRun, 1, 50);
    old.captureMaxAttachmentMB = boundedInt(old.captureMaxAttachmentMB, d.captureMaxAttachmentMB, 1, 25);
    old.captureMinWords = boundedInt(old.captureMinWords, d.captureMinWords, 1, 50);
    old.captureDigitiseImages = old.captureDigitiseImages === true;
    old.captureMaxImagesPerCapture = boundedInt(old.captureMaxImagesPerCapture, d.captureMaxImagesPerCapture, 1, 10);
    old.captureMaxTextChars = boundedInt(old.captureMaxTextChars, d.captureMaxTextChars, 1000, 60000);
    old.captureStabilitySeconds = boundedInt(old.captureStabilitySeconds, d.captureStabilitySeconds, 2, 120);
    old.captureRequireMarker = old.captureRequireMarker === true;
    old.captureDestinationRoot = typeof old.captureDestinationRoot === 'string' ? old.captureDestinationRoot.trim() : '';
    old.captureConfirmedAt = typeof old.captureConfirmedAt === 'string' ? old.captureConfirmedAt : '';
    old.captureSince = typeof old.captureSince === 'number' && Number.isFinite(old.captureSince) && old.captureSince >= 0 ? Math.floor(old.captureSince) : 0;
}

/**
 * Coerce the inbox sweep and Google Tasks settings to valid shapes. Order-safe and idempotent.
 * Exclusion lists are never silently emptied: a lone string stays one entry.
 */
export function migrateSweepSettings(old: Record<string, unknown>): void {
    const strings = (value: unknown): string[] => {
        if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()];
        return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()) : [];
    };
    const d = DEFAULT_SETTINGS;
    for (const key of ['sweepInboxFolders', 'sweepExcludedFolders', 'sweepSkipFolders', 'sweepExcludedTags', 'sweepExcludedProperties', 'sweepExcludedTerms'] as const) {
        old[key] = strings(old[key]);
    }
    old.sweepNothingToExclude = old.sweepNothingToExclude === true;
    old.sweepSkipSourceLinked = old.sweepSkipSourceLinked === true;
    // Idempotent: normalising a normalised list changes nothing, and `[]` stays `[]` (the built-in set is never stored).
    old.sweepContexts = normaliseContexts(old.sweepContexts);
    old.paraRoots = normaliseParaRoots(old.paraRoots);
    // The main list is `tasksListId`; the other lists and the rules are data. All of it reconciles on every load (idempotent).
    old.tasksLists = normaliseTasksLists(old.tasksLists);
    old.tasksRoutingRules = normaliseRoutingRules(old.tasksRoutingRules);
    old.tasksReadBack = old.tasksReadBack === true;
    old.tasksIncludeNoteLink = old.tasksIncludeNoteLink === true;
    old.sweepReportPath = typeof old.sweepReportPath === 'string' && old.sweepReportPath.trim() !== '' ? old.sweepReportPath.trim() : d.sweepReportPath;
    old.sweepMaxNotes = boundedInt(old.sweepMaxNotes, d.sweepMaxNotes, 1, 200);
    old.sweepMaxChars = boundedInt(old.sweepMaxChars, d.sweepMaxChars, 500, 100000);

    const ledger: SweepLedger = {};
    if (old.sweepLedger && typeof old.sweepLedger === 'object' && !Array.isArray(old.sweepLedger)) {
        for (const [path, entry] of Object.entries(old.sweepLedger as Record<string, unknown>)) {
            const e = entry as Record<string, unknown> | null;
            if (e && typeof e.sha256 === 'string' && typeof e.sweptAt === 'string' && typeof e.runId === 'string') ledger[path] = { sha256: e.sha256, sweptAt: e.sweptAt, runId: e.runId };
        }
    }
    old.sweepLedger = ledger;

    const states = ['approved', 'reported', 'exported', 'failed', 'routed', 'kept'];
    const approvals: ApprovalRecord[] = [];
    // A record that no longer validates is set aside whole, not deleted: it is recovery state, and one bad field must not erase a reviewed run.
    const quarantine: unknown[] = Array.isArray(old.sweepApprovalsQuarantine) ? [...old.sweepApprovalsQuarantine] : [];
    if (Array.isArray(old.sweepApprovals)) {
        for (const raw of old.sweepApprovals) {
            const r = raw as Record<string, unknown> | null;
            if (!r || typeof r.runId !== 'string' || typeof r.createdAt !== 'string' || typeof r.reportPath !== 'string' || !Array.isArray(r.tasks) || !Array.isArray(r.dispositions)) { if (raw !== null && raw !== undefined) quarantine.push(raw); continue; }
            const rawTasks = r.tasks as unknown[];
            const rawDispositions = r.dispositions as unknown[];
            const tasks = rawTasks.flatMap((t): ApprovalRecord['tasks'] => {
                const x = t as Record<string, unknown> | null;
                if (!x || typeof x.id !== 'string' || typeof x.text !== 'string' || typeof x.sourcePath !== 'string' || typeof x.sourceHash !== 'string' || typeof x.state !== 'string' || !states.includes(x.state)) return [];
                return [{ id: x.id, text: x.text, context: typeof x.context === 'string' ? x.context : '', sourcePath: x.sourcePath, sourceHash: x.sourceHash, state: x.state as ApprovalRecord['tasks'][number]['state'], error: typeof x.error === 'string' ? x.error : undefined, ...(Array.isArray(x.keys) && x.keys.every((k) => typeof k === 'string') ? { keys: x.keys } : {}), ...(normaliseContexts(x.contexts).length > 0 ? { contexts: normaliseContexts(x.contexts) } : {}), ...carryRoutedFields(x) }];
            });
            const dispositions = rawDispositions.flatMap((dd): ApprovalRecord['dispositions'] => {
                const x = dd as Record<string, unknown> | null;
                return x && typeof x.sourcePath === 'string' && typeof x.sourceHash === 'string' && typeof x.markSwept === 'boolean' ? [{ sourcePath: x.sourcePath, sourceHash: x.sourceHash, markSwept: x.markSwept, ...carryFiling(x) }] : [];
            });
            // A record is one unit: if any task or disposition is unusable, none of it can be trusted, and
            // half a record (tasks without their dispositions, or the reverse) would corrupt recovery.
            if (tasks.length !== rawTasks.length || dispositions.length !== rawDispositions.length) { quarantine.push(raw); continue; }
            approvals.push({ runId: r.runId, createdAt: r.createdAt, reportPath: r.reportPath, listId: typeof r.listId === 'string' ? r.listId : undefined, tasks, dispositions, reportDone: r.reportDone === true, ledgerDone: r.ledgerDone === true });
        }
    }
    old.sweepApprovals = approvals;
    old.sweepApprovalsQuarantine = quarantine;

    const reported: ReportedItems = {};
    if (old.sweepReportedItems && typeof old.sweepReportedItems === 'object' && !Array.isArray(old.sweepReportedItems)) {
        for (const [path, keys] of Object.entries(old.sweepReportedItems as Record<string, unknown>)) {
            if (Array.isArray(keys)) reported[path] = keys.filter((k): k is string => typeof k === 'string').slice(-500);
        }
    }
    old.sweepReportedItems = reported;

    old.tasksScriptUrl = typeof old.tasksScriptUrl === 'string' ? old.tasksScriptUrl.trim() : '';
    old.tasksListId = typeof old.tasksListId === 'string' ? old.tasksListId.trim() : '';
    old.tasksListName = typeof old.tasksListName === 'string' ? old.tasksListName : '';
    const test = old.tasksLastTest as Record<string, unknown> | null | undefined;
    old.tasksLastTest =
        test && typeof test === 'object' && typeof test.ok === 'boolean' && typeof test.configHash === 'string' && typeof test.at === 'string'
            ? { ok: test.ok, configHash: test.configHash, at: test.at, scriptVersion: typeof test.scriptVersion === 'number' ? test.scriptVersion : undefined, rootsHash: typeof test.rootsHash === 'string' ? test.rootsHash : undefined }
            : null;
}

/**
 * Coerce the protected-folder list, onboarding map and attachment-helper numbers to valid shapes.
 * Order-safe and idempotent: a missing or invalid value becomes the default, a valid one is kept.
 */
export function migrateProtectedAndAttachmentSettings(old: Record<string, unknown>): void {
    // A malformed value must not silently weaken protection: a lone string is kept as one folder.
    const folders = typeof old.protectedFolders === 'string' && old.protectedFolders.trim() !== ''
        ? [old.protectedFolders]
        : old.protectedFolders;
    const readable = Array.isArray(folders)
        ? folders.filter((f): f is string => typeof f === 'string' && f.trim() !== '')
        : [];
    // Damaged means something was stored that is not a folder name; blank entries and an empty value are not damage.
    const stored = old.protectedFolders;
    const damaged = Array.isArray(folders)
        ? folders.some((f) => typeof f !== 'string')
        : stored !== undefined && stored !== null && !(typeof stored === 'string' && stored.trim() === '');
    if (damaged) old.protectedListRejected = stored;
    else if (old.protectedListRejected === undefined) old.protectedListRejected = null;
    // Sticky, and set for ANY damage (even when some entries read): a partly lost list is a lost restriction. Only the user's own reconciliation clears it.
    old.protectedListUnreadable = old.protectedListUnreadable === true || damaged;
    old.protectedFolders = readable;
    old.folderHolds = normaliseFolderHolds(old.folderHolds);

    const done = old.featureSetupCompletedAt;
    const cleaned: Record<string, string> = {};
    if (done && typeof done === 'object' && !Array.isArray(done)) {
        for (const [k, v] of Object.entries(done as Record<string, unknown>)) {
            if (typeof v === 'string') cleaned[k] = v;
        }
    }
    old.featureSetupCompletedAt = cleaned;

    const clampMB = (value: unknown, fallback: number): number => {
        // Only a number or a numeric string is converted; any other JSON value takes the fallback.
        if (typeof value !== 'number' && typeof value !== 'string') return fallback;
        const n = toNumberSafe(value);
        return Number.isFinite(n) && n > 0 ? Math.min(100_000, Math.max(1, Math.floor(n))) : fallback;
    };
    old.attachmentLargeFileMB = clampMB(old.attachmentLargeFileMB, DEFAULT_SETTINGS.attachmentLargeFileMB);
    old.attachmentDuplicateMaxMB = clampMB(old.attachmentDuplicateMaxMB, DEFAULT_SETTINGS.attachmentDuplicateMaxMB);
    const heading = typeof old.attachmentLinkHeading === 'string' ? old.attachmentLinkHeading.trim() : '';
    old.attachmentLinkHeading = heading || DEFAULT_SETTINGS.attachmentLinkHeading;
}

/**
 * Grandfather existing users who already had `embeddingProvider: 'local-onnx'`
 * persisted before the opt-in consent gate existed (npm-audit-remediation
 * Cluster 4) — they already made an informed choice by explicitly selecting
 * it. Keyed on the field being `undefined` (absent from pre-this-change
 * persisted data): idempotent by construction (a second pass sees the key
 * already present and no-ops), and never overwrites an explicitly-persisted
 * `false` (a user who later revoked consent must never be silently
 * re-enabled on a later load). Operates on the RAW persisted object, called
 * from `migrateOldSettings()` before `main.ts`'s `Object.assign` merges
 * `DEFAULT_SETTINGS` — see `docs/completed/npm-audit-remediation.md` audit M2.
 */
function migrateLocalOnnxConsent(s: Record<string, unknown>): void {
    if (s.enableLocalOnnxEmbeddings === undefined && s.embeddingProvider === 'local-onnx') {
        s.enableLocalOnnxEmbeddings = true;
    }
}

/**
 * Feature-flag migration (FT-11) — ABSORB-before-DEFAULT order is load-bearing.
 *
 * (1) Absorb each legacy master switch (`enableSemanticSearch`→`semantic-search`,
 *     `newsletterEnabled`→`newsletter`) into `featureFlags[id]` when that flag is unset
 *     — so a user who had `newsletterEnabled:true` keeps the feature ON.
 * (2) Then seed the Lean defaults (`defaultOn`) for any STILL-unset non-core flags.
 *
 * If (2) ran first, `defaultFeatureFlags()` (newsletter=off) would pre-fill the flag and
 * the legacy `true` would be silently dropped (Gemini-R6-G1). An explicit saved flag
 * always wins over both. Idempotent + preserves saved flags; the legacy `enable*` fields
 * are left intact (back-compat read only — no longer the gating switch).
 */
function migrateFeatureFlags(s: Record<string, unknown>): void {
    const existing = isPlainRecord(s.featureFlags)
        ? (s.featureFlags)
        : {};
    const flags: Partial<Record<FeatureId, boolean>> = {};
    for (const [k, v] of Object.entries(existing)) {
        if (typeof v === 'boolean') flags[k as FeatureId] = v;
    }

    // (1) Absorb legacy masters BEFORE seeding defaults.
    for (const f of FEATURE_REGISTRY) {
        if (!f.absorbsLegacyFlag || f.id in flags) continue;
        const legacy = s[f.absorbsLegacyFlag as string];
        if (typeof legacy === 'boolean') flags[f.id] = legacy;
    }
    // (2) Seed Lean defaults for still-unset non-core flags.
    for (const f of FEATURE_REGISTRY) {
        if (f.core || f.id in flags) continue;
        flags[f.id] = f.defaultOn;
    }

    s.featureFlags = flags;
    if (typeof s.featuresIntroShown !== 'boolean') s.featuresIntroShown = false;
}

/**
 * Unified-feature-taxonomy migration (Cluster B). Two moves:
 *  1. Favourites setting renamed `pickerEssentialsCommandIds` → `pickerPinnedCommandIds`.
 *     Precedence: if the NEW key already holds an array it wins (idempotent re-run);
 *     else copy the old key's array forward. The old key is then removed.
 *  2. Persisted expanded category ids are remapped to the new stage taxonomy
 *     (`essentials`→`pinned`, `manage`→`maintain`; create/refine/find unchanged), then
 *     de-duplicated preserving first-seen order. Unrecognised ids are left untouched
 *     (they simply match no category and expand nothing — harmless).
 */
function migratePickerTaxonomy(s: Record<string, unknown>): void {
    // (1) favourites key rename
    if (!Array.isArray(s.pickerPinnedCommandIds) && Array.isArray(s.pickerEssentialsCommandIds)) {
        s.pickerPinnedCommandIds = s.pickerEssentialsCommandIds;
    }
    if ('pickerEssentialsCommandIds' in s) delete s.pickerEssentialsCommandIds;

    // (2) expanded-category id remap + dedup
    if (Array.isArray(s.pickerExpandedCategoryIds)) {
        // Stage categories became one All actions section (navigation plan, decision 4).
        const remap: Record<string, string> = {
            essentials: 'pinned', manage: 'all',
            capture: 'all', create: 'all', refine: 'all', find: 'all', maintain: 'all',
        };
        const seen = new Set<string>();
        const out: string[] = [];
        for (const raw of s.pickerExpandedCategoryIds) {
            if (typeof raw !== 'string') continue;
            const id = Object.prototype.hasOwnProperty.call(remap, raw) ? remap[raw] : raw;
            if (!seen.has(id)) { seen.add(id); out.push(id); }
        }
        s.pickerExpandedCategoryIds = out;
    }

    if (!Array.isArray(s.menuHiddenOffers)) s.menuHiddenOffers = [];

    // (3) a stored resume intent this version cannot read is dropped, never guessed at
    if ('pendingResume' in s && !isResumeIntent(s.pendingResume)) delete s.pendingResume;
}

/**
 * Plan B — Brand fidelity migration (sync, pure; plan §5a).
 *
 * The plugin standardizes on `brandFolderPath` + a fixed `brand-guidelines.md`
 * filename inside it. If the deprecated `presentationBrandGuidelinesPath` was set
 * (a full file path) and `brandFolderPath` is still unset/default, seed
 * `brandFolderPath` from the PARENT folder of that path. Pure string work only —
 * non-destructive (the deprecated field is left intact as a migration source).
 *
 * TODO(brand): one-time rename Notice in main.loadSettings — if the old file
 * wasn't named `brand-guidelines.md`, tell the user (once) to rename it inside
 * the brand folder. That is a runtime/async concern (Notice + vault check) and
 * does NOT belong in this pure function; leave the seam here as the trigger.
 */
/** Cohere v4 supports these output dimensions; anything else would poison the pinned index (D2). */
const VALID_VISUAL_DIMS = [256, 512, 1024, 1536];

/**
 * Validate the visual-search lane fields (azure-capability-completion-v2 Phase 5).
 * Defensive against malformed persisted JSON: clamp numerics, coerce booleans, and
 * drop any probe cache that is shape-invalid or transient (`needs-retry` is never
 * persisted — CA2; a stale one from a crash mid-write must not block re-probing).
 */
function migrateVisualSearchSettings(s: Record<string, unknown>): void {
    if (s.visualEmbeddingDim !== undefined) {
        const dim = toNumberSafe(s.visualEmbeddingDim);
        s.visualEmbeddingDim = VALID_VISUAL_DIMS.includes(dim) ? dim : DEFAULT_SETTINGS.visualEmbeddingDim;
    }
    if (s.maxVisualPagesPerAttachment !== undefined) {
        const n = Math.floor(toNumberSafe(s.maxVisualPagesPerAttachment));
        s.maxVisualPagesPerAttachment = Number.isFinite(n)
            ? Math.min(200, Math.max(1, n))
            : DEFAULT_SETTINGS.maxVisualPagesPerAttachment;
    }
    if (s.cohereVisualRpm !== undefined) {
        const n = Math.floor(toNumberSafe(s.cohereVisualRpm));
        s.cohereVisualRpm = Number.isFinite(n)
            ? Math.min(1000, Math.max(1, n))
            : DEFAULT_SETTINGS.cohereVisualRpm;
    }
    if (s.azureVisualImageProbe !== undefined && s.azureVisualImageProbe !== null) {
        const p = s.azureVisualImageProbe as Record<string, unknown>;
        const validStatus = p?.status === 'supported' || p?.status === 'unsupported';
        if (!validStatus || typeof p.identityHash !== 'string') {
            s.azureVisualImageProbe = null;
        }
    }
}

function migrateBrandSettings(s: Record<string, unknown>): void {
    // Seed once: afterwards a folder set back to the default is the user's choice.
    if (s.brandFolderSeededV1 === true) return;
    s.brandFolderSeededV1 = true;
    const oldPath = s.presentationBrandGuidelinesPath;
    if (typeof oldPath !== 'string' || oldPath.trim() === '') return;

    const current = s.brandFolderPath;
    const isUnset =
        typeof current !== 'string' ||
        current.trim() === '' ||
        current.trim() === DEFAULT_SETTINGS.brandFolderPath;
    if (!isUnset) return;

    // Parent folder = the path with the trailing filename segment dropped.
    const segments = oldPath.trim().replace(/\\/g, '/').split('/').filter(Boolean);
    if (segments.length <= 1) return; // bare filename — no parent folder to seed
    const parent = segments.slice(0, -1).join('/');
    if (parent) s.brandFolderPath = parent;
}

/**
 * Plan A — Azure providers migration (sync, pure; plan §9).
 *
 * - Rename the work-fork `workplaceMode` flag → `azureFirstMode` (non-destructive).
 * - Seed missing Azure connection-config + `taskModels` defaults so a settings
 *   object saved before these fields existed type-narrows cleanly.
 *
 * Intentionally does NOT force `cloudServiceType` or rewrite `embeddingProvider`
 * (the work fork did — that is corporate routing behaviour). Public Azure-first
 * mode is UX-only (plan AD-6); the user explicitly selects the Azure provider.
 *
 * Async secret-id migration (SecretStorage keychain) cannot run inside this pure
 * function — it lives in `main.ts` `migrateAzureSecretOnLoad()`, called from
 * `loadSettings()` after this pure pass.
 */
function migrateAzureSettings(s: Record<string, unknown>): void {
    // workplaceMode (work-fork) → azureFirstMode (public). Non-destructive rename.
    if (typeof s.workplaceMode === 'boolean' && s.azureFirstMode === undefined) {
        s.azureFirstMode = s.workplaceMode;
    }
    delete s.workplaceMode;

    if (typeof s.azureFirstMode !== 'boolean') s.azureFirstMode = DEFAULT_SETTINGS.azureFirstMode;
    if (typeof s.azureApiKey !== 'string') s.azureApiKey = DEFAULT_SETTINGS.azureApiKey;
    if (typeof s.azureKeyStored !== 'boolean') s.azureKeyStored = DEFAULT_SETTINGS.azureKeyStored;
    // Azure rate-limit pacing: coerce to finite ints in range, else default.
    // One-time bump: the old conservative defaults (2 concurrent / 10 RPM) were
    // set for a low Azure quota. Post-quota-upgrade defaults are 4/60. Bump ONLY
    // when the user is still on the exact old defaults (never clobber a custom value).
    if (s.azureThrottleDefaultsV2 !== true) {
        if (toNumberSafe(s.azureMaxConcurrentRequests) === 2) s.azureMaxConcurrentRequests = 4;
        if (toNumberSafe(s.azureMaxRpm) === 10) s.azureMaxRpm = 60;
        s.azureThrottleDefaultsV2 = true;
    }
    // One-time bump of the superseded Azure default model IDs to their current
    // equivalents (the old low-tier gpt-5.3-chat / claude-opus-4-6 deployments are
    // 10 RPM; the standard current deployments are gpt-5.5 / claude-opus-4-7). Each field
    // is bumped only from the value that was ITS OWN shipped default: the same id in any
    // other field can only be there because the user chose it, so it is kept. A custom
    // deployment name is never touched. The guard DEFAULTS TO FALSE (unlike azureThrottleDefaultsV2) so
    // it can never be persisted true-without-bump through the DEFAULT_SETTINGS merge; the
    // V3 version also re-fires once to self-heal any instance the earlier default-true V2
    // guard left stuck. The legacy azureModelDefaultsV2 key (if present) is ignored.
    // AZURE-GATED: never touches a non-Azure user's cloudModel or pollutes their data.json
    // (a direct-Claude user keeping claude-opus-4-6 is left alone; fires if they later switch).
    const isAzureUserForV3 =
        (typeof s.cloudServiceType === 'string' && s.cloudServiceType.startsWith('azure')) ||
        s.azureFirstMode === true;
    if (isAzureUserForV3 && s.azureModelDefaultsV3 !== true) {
        const bump = (o: Record<string, unknown>, field: string, was: string): void => { if (o[field] === was) o[field] = SUPERSEDED_AZURE_DEFAULTS[was]; };
        bump(s, 'azureGPTModel', 'gpt-5.3-chat');
        // cloudModel defaulted to gpt-5.3-chat on azure-openai only; azure-claude defaulted to a Sonnet.
        if (s.cloudServiceType === 'azure-openai') bump(s, 'cloudModel', 'gpt-5.3-chat');
        if (isPlainRecord(s.taskModels)) {
            // Only the two heavy tasks ever defaulted to claude-opus-4-6.
            for (const k of ['audit', 'research']) bump(s.taskModels, k, 'claude-opus-4-6');
        }
        s.azureModelDefaultsV3 = true;
    }
    // Seed the standard per-deployment RPM map when the user has none yet (missing or
    // empty {}). SEPARATE one-time guard (NOT the V3 model guard) — vaults that
    // consumed V3 before the seed existed had their map left empty; this fresh guard
    // re-fires once to self-heal them. Default-FALSE guard (see DEFAULT_SETTINGS) so it
    // can never persist true-without-seed via the merge. Azure-gated; never re-seeds
    // after a user deliberately clears the map; never clobbers a non-empty map.
    // Canonicalise the map FIRST (trimmed names, finite positive whole numbers; for two spellings of one name the
    // first entry wins), so every only-if-absent seed below judges presence on the same names the final map uses.
    // A padded user key such as " claude-sonnet-5-5 " is then a present row, never overwritten by a seeded default.
    if (isPlainRecord(s.azurePerDeploymentRpm)) s.azurePerDeploymentRpm = canonicalRpmMap(s.azurePerDeploymentRpm);
    if (isAzureUserForV3 && s.azureDeploymentRpmSeededV1 !== true) {
        const rpm = s.azurePerDeploymentRpm;
        const isEmpty = !rpm || typeof rpm !== 'object' || Object.keys(rpm).length === 0;
        if (isEmpty) s.azurePerDeploymentRpm = { ...DEFAULT_AZURE_DEPLOYMENT_RPM };
        s.azureDeploymentRpmSeededV1 = true;
    }
    // One-time ADDITIVE pacing seeds, oldest first (see seedRpmRows). Speech: vaults seeded before speech
    // existed would pace it at the conservative 60-RPM global fallback. The model rows are pacing only:
    // no default or chosen model moves to them.
    seedRpmRows(s, isAzureUserForV3, 'azureSpeechRpmSeedV1', RPM_SEED_SPEECH);
    seedRpmRows(s, isAzureUserForV3, 'azureDeploymentRpmSeedV2', RPM_SEED_V2);
    seedRpmRows(s, isAzureUserForV3, 'azureDeploymentRpmSeedV3', RPM_SEED_V3);
    seedRpmRows(s, isAzureUserForV3, 'azureDeploymentRpmSeedV4', RPM_SEED_V4);
    s.azureMaxConcurrentRequests = boundedInt(s.azureMaxConcurrentRequests, 4, 1, 10);
    s.azureMaxRpm = boundedInt(s.azureMaxRpm, 60, 1, 600);
    // Per-deployment RPM map: keep only string→finite-positive-int entries (drop blanks/garbage).
    s.azurePerDeploymentRpm = canonicalRpmMap(s.azurePerDeploymentRpm);
    // Azure fast-model deployment names: optional trimmed strings per surface.
    {
        const raw = (s.azureFastModel ?? {}) as Record<string, unknown>;
        const fm: { openai?: string; claude?: string } = {};
        if (typeof raw.openai === 'string' && raw.openai.trim()) fm.openai = raw.openai.trim();
        if (typeof raw.claude === 'string' && raw.claude.trim()) fm.claude = raw.claude.trim();
        s.azureFastModel = fm;
    }
    if (typeof s.azureAIEndpoint !== 'string') s.azureAIEndpoint = DEFAULT_SETTINGS.azureAIEndpoint;
    if (typeof s.azureOpenAIEndpoint !== 'string') s.azureOpenAIEndpoint = DEFAULT_SETTINGS.azureOpenAIEndpoint;
    if (typeof s.azureWhisperDeployment !== 'string') s.azureWhisperDeployment = DEFAULT_SETTINGS.azureWhisperDeployment;
    if (typeof s.azureGPTModel !== 'string') s.azureGPTModel = DEFAULT_SETTINGS.azureGPTModel;
    if (s.azureRoutingMode !== 'model-based' && s.azureRoutingMode !== 'deployment-based') {
        s.azureRoutingMode = DEFAULT_SETTINGS.azureRoutingMode;
    }
    if (typeof s.azureClaudeModel !== 'string') s.azureClaudeModel = DEFAULT_SETTINGS.azureClaudeModel;
    if (typeof s.azurePdfDeployment !== 'string') s.azurePdfDeployment = DEFAULT_SETTINGS.azurePdfDeployment;
    if (typeof s.azureClaudeViaOpenAIGateway !== 'boolean') {
        s.azureClaudeViaOpenAIGateway = DEFAULT_SETTINGS.azureClaudeViaOpenAIGateway;
    }
    if (typeof s.azureGatewayAdviceDismissed !== 'boolean') s.azureGatewayAdviceDismissed = false;
    if (!isPlainRecord(s.azureDeployments)) {
        s.azureDeployments = { ...DEFAULT_SETTINGS.azureDeployments };
    }
    if (!isPlainRecord(s.azureApiVersionOverride)) {
        s.azureApiVersionOverride = { ...DEFAULT_SETTINGS.azureApiVersionOverride };
    }
    if (!isPlainRecord(s.taskModels)) {
        s.taskModels = { ...DEFAULT_SETTINGS.taskModels };
    }

    // Reconcile azureFirstMode ↔ provider: Azure-first ON must mean an Azure
    // provider, else isAzureMode stays false and mobile/specialists never route
    // to Azure (and the generic provider UI duplicates the Azure section). Auto-
    // heal a diverged state (e.g. user toggled Azure-first but provider = claude).
    // An absent or non-string provider is not an Azure one: the default that fills it in later is not Azure.
    if (s.azureFirstMode === true && !(typeof s.cloudServiceType === 'string' && s.cloudServiceType.startsWith('azure'))) {
        // Remember the personal provider so a later toggle-off restores it (corporate↔personal).
        if (!s.preAzureFirstProvider && typeof s.cloudServiceType === 'string') s.preAzureFirstProvider = s.cloudServiceType;
        s.cloudServiceType = 'azure-claude';
        s.cloudEndpoint = '';
        const tm = s.taskModels as { chat?: string } | undefined;
        s.cloudModel = (tm && typeof tm.chat === 'string' && tm.chat) || AZURE_DEFAULT_CLAUDE_MODEL;
    }
    if (typeof s.preAzureFirstProvider !== 'string') s.preAzureFirstProvider = DEFAULT_SETTINGS.preAzureFirstProvider;

    // Stale hardcoded mobile fallback model (an old default) → the latest-* sentinel,
    // so normal-mode mobile uses the newest model instead of a pinned old one.
    if (s.mobileFallbackModel === 'gpt-5.2' || s.mobileFallbackModel === 'gpt-5.3-chat') {
        s.mobileFallbackModel = DEFAULT_SETTINGS.mobileFallbackModel;
    }

    // ── Per-capability Azure routing seeding (flexible Azure config, D6) ──
    // SYNC + non-secret only (keys are async/SecretStorage — cannot read here, H3).
    // Idempotent (only-if-absent — never clobber a user choice). Seeds to PRESERVE
    // each capability's prior REACHABLE behaviour (G2):
    //   transcription — was HARDCODED to azure whisper in azure mode (BYO unreachable) → azure.
    //   embeddings    — azure only when provider==='openai'; other providers used a BYO key → preserve byo.
    //   websearch     — tavily/brightdata worked regardless of main → preserve byo; else azure (claude surface).
    //   tts / youtube — no azure path historically → byo (delegate to existing narration/youtube config).
    if (!isPlainRecord(s.azureCapabilities)) {
        s.azureCapabilities = {};
    }
    const isAzureUser =
        (typeof s.cloudServiceType === 'string' && s.cloudServiceType.startsWith('azure')) ||
        s.azureFirstMode === true;
    if (isAzureUser) {
        const caps = s.azureCapabilities as Record<string, { mode: 'azure' | 'byo' | 'off'; deployment?: string }>;
        const seed = (id: string, choice: { mode: 'azure' | 'byo' | 'off'; deployment?: string }): void => {
            if (!caps[id]) caps[id] = choice;
        };
        const whisperDep = typeof s.azureWhisperDeployment === 'string' ? s.azureWhisperDeployment : '';
        const embDep = (s.azureDeployments as { embeddings?: string } | undefined)?.embeddings;

        seed('transcription', { mode: 'azure', deployment: whisperDep });
        if (s.embeddingProvider === 'openai') seed('embeddings', { mode: 'azure', deployment: embDep ?? '' });
        else seed('embeddings', { mode: 'byo' });
        if (s.researchProvider === 'tavily' || s.researchProvider === 'brightdata-serp') seed('websearch', { mode: 'byo' });
        else seed('websearch', { mode: 'azure' });
        // tts seeds AZURE since azure-audio shipped voice paths (Azure AI Speech +
        // Azure OpenAI /audio/speech). Historically this seeded 'byo' (no Azure
        // voice existed) — the one-time guard below flips those auto-seeded rows.
        seed('tts', { mode: 'azure' });
        seed('youtube', { mode: 'byo' });

    }
    // One-time change: a row that an older version filled with 'byo', before Azure had voices, moves to 'azure'. Done at the first load for
    // everybody, also while another company is the main AI, so that it can never meet a 'byo' that somebody chooses later.
    if (s.azureTtsSeedV2 !== true) {
        const caps = s.azureCapabilities as Record<string, { mode?: string; deployment?: string } | undefined>;
        if (caps.tts?.mode === 'byo') caps.tts = { mode: 'azure', deployment: caps.tts.deployment };
        s.azureTtsSeedV2 = true;
    }

    // ── Azure AI Speech (azure-audio-adapters plan) — public-safe empty defaults ──
    // No behaviour change when unset (#18): empty region/endpoint/voice =
    // unconfigured, strict OFF = legacy resolution byte-identical.
    if (typeof s.azureSpeechRegion !== 'string') s.azureSpeechRegion = '';
    if (typeof s.azureSpeechEndpoint !== 'string') s.azureSpeechEndpoint = '';
    if (typeof s.azureSpeechVoice !== 'string') s.azureSpeechVoice = '';
    s.azureSpeechMaxSpeakers = boundedInt(s.azureSpeechMaxSpeakers, 4, AZURE_SPEECH_MAX_SPEAKERS_MIN, AZURE_SPEECH_MAX_SPEAKERS_MAX);
    if (s.azureSpeechModel !== 'mai-transcribe') s.azureSpeechModel = 'default';
    s.azureSpeechGlossary = Array.isArray(s.azureSpeechGlossary) ? s.azureSpeechGlossary.filter((g): g is string => typeof g === 'string').map((g) => g.trim()).filter((g) => g !== '') : [];
    if (typeof s.azureSpeechPhraseHints !== 'boolean') s.azureSpeechPhraseHints = false;
    if (typeof s.azureSpeechRequired !== 'boolean') s.azureSpeechRequired = false;
    if (typeof s.suggestSpeakerNamesFromConversation !== 'boolean') s.suggestSpeakerNamesFromConversation = false;
    // Widened audio-provider enums: coerce unknown persisted values to safe defaults
    // (a stale/disallowed provider must fail CLOSED to the default, plan D8).
    if (!['none', 'assemblyai', 'deepgram', 'azure-speech'].includes(s.audioDiarisationProvider as string)) {
        s.audioDiarisationProvider = 'none';
    }
    if (!['openai', 'groq', 'openai-gpt-audio'].includes(s.audioTranscriptionProvider as string)) {
        s.audioTranscriptionProvider = 'openai';
    }
    if (!['gemini', 'openai-gpt-audio'].includes(s.audioNarrationProvider as string)) {
        s.audioNarrationProvider = 'gemini';
    }
}

/**
 * Replace deprecated / never-existed Gemini model IDs with the `latest-*`
 * sentinel (which now resolves to Google's auto-rotating `gemini-{tier}-latest`
 * alias). Keeps users on a working model instead of a stale pin.
 *
 * Do NOT migrate IDs that are actually valid on Google's API right now —
 * a previous version of this migration mistakenly rewrote valid preview
 * IDs to sentinels, and we don't want to repeat that.
 *
 * Maps:
 * - `gemini-3-flash`         → `latest-flash` (nonexistent; a prior commit
 *                                              wrongly dropped `-preview`
 *                                              assuming GA release)
 * - `gemini-3.1-pro`         → `latest-pro`   (same class of bad rename)
 * - `gemini-3-pro-preview`   → `latest-pro`   (discontinued March 9 2026)
 * - `gemini-2.0-flash`       → `latest-flash` (deprecated)
 * - `gemini-2.0-flash-lite`  → `latest-flash` (deprecated)
 *
 * KEEP unchanged (these are the correct IDs Google ships today):
 *   gemini-3.1-pro-preview, gemini-3-flash-preview,
 *   gemini-3.1-flash-lite-preview, gemini-2.5-{pro,flash,flash-lite}
 */
function migrateDeprecatedGeminiIds(s: Record<string, unknown>): void {
    const remap: Record<string, string> = {
        'gemini-3-flash': 'latest-flash',
        'gemini-3.1-pro': 'latest-pro',
        'gemini-3-pro-preview': 'latest-pro',
        'gemini-2.0-flash': 'latest-flash',
        'gemini-2.0-flash-lite': 'latest-flash',
    };
    const modelKeys = ['youtubeGeminiModel', 'pdfModel'] as const;
    for (const key of modelKeys) {
        const current = s[key];
        // Own keys only: `in` also matches inherited names such as "constructor".
        if (typeof current === 'string' && Object.prototype.hasOwnProperty.call(remap, current)) {
            s[key] = remap[current];
        }
    }
}
