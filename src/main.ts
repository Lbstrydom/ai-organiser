import { useOwnAddresses } from './services/adapters/ownAddress';
import { openFeatureGuide } from './commands/guideCommands';
import { featureGuide, type GuideItemId } from './services/guide/featureGuide';
import { fitsNotes } from './services/guide/fitsNotes';
import { isGuideItem } from './services/guide/setUpSteps';
import { foldersOf } from './services/guide/guideNote';
import { SetUpStepsModal } from './ui/modals/SetUpStepsModal';
import type { GuidePage } from './ui/fullWindow/windowModel';
import { PlaudStatusBar } from './ui/components/PlaudStatusBar';
import { createConsentStaleWatch } from './services/meetingPipeline/meetingConsentNotice';
import { showGuidance } from './ui/utils/guidanceNotice';
import { createLivePackRuntime, type LivePackRuntime } from './services/aiWorkspaces/livePackRuntime';
import { createScribeRuntime, type ScribeRuntime } from './services/scribe/scribeRuntime';
import { scribeMarkerLines } from './ui/editor/scribeMarkerLines';
import { scribeActive } from './services/scribe/scribeGate';
import { createClaudeImportRuntime, type ClaudeImportRuntime } from './services/claudeImport/importRuntime';
import { LaterReturnJob } from './services/filing/laterReturn';
import { SyncedLaterReader } from './core/syncedLaterSettings';
import { meetingFieldsPostProcessor } from './ui/meetingFieldsPostProcessor';
import { dropPeopleFromAgentIndex } from './services/agentIndex/agentIndexService';
import { personMeetingsExtension, personMeetingsPostProcessor, refreshMeetingBlocks, type MeetingsBlockDeps } from './ui/personMeetingsBlock';
import { meetingsOf, onMeetingsChanged } from './services/rhythm/personMeetings';
import { weeklyRhythmOn } from './services/rhythm/rhythmGate';
import { mountLastTime } from './ui/components/OpenPointsList';
import { ProjectStatusButtons } from './ui/projectStatusButton';
import { openPointsExtension, openPointsPostProcessor, refreshOpenPoints, type OpenPointsBlockDeps } from './ui/openPointsBlock';
import { seriesNoteAt } from './services/rhythm/meetingSeries';
import { raiseAvailable } from './services/rhythm/raiseChoices';
import { describeShortDay } from './services/rhythm/bringBackOn';
import { dayString } from './services/filing/laterDate';
import { isInsideOrEqual, normalisePath } from './core/protectedPaths';
import { meetingLivePreviewExtension } from './ui/meetingLivePreview';
import { MeetingFilesLine } from './ui/meetingFilesLine';
import { registerNamesMissingLine } from './ui/namesMissingLine';
import { meetingActionsButtonExtension, meetingActionsButtonPostProcessor, refreshActionButtons, type ActionsButtonDeps } from './ui/meetingActionsButton';
import { ActionMarks } from './ui/meetingActionMarks';
import { markWords } from './ui/meetingActionMarkView';
import { DECISIONS_SUBFOLDER } from './services/meetingPipeline/decisionFiles';
import { plaudImportActive } from './services/plaudImport/plaudGate';
import { noteFilingOn } from './services/filing/filingGate';
import { inInboxFolder, openFileNote } from './commands/filingCommands';
import { registerRenameLog, registerFollowRenames, registerNoteLinkHandler, registerNamesLinkHandler } from './services/filing/noteLinkHandler';
import { MeetingActionsService } from './services/meetingPipeline/meetingActionsService';
import { createPlaudRuntime, type PlaudRuntime } from './services/plaudImport/plaudRuntime';
import { addIcon, App, debounce, loadPdfJs, MarkdownView, Notice, Platform, Plugin, TFile, TFolder, type EventRef } from 'obsidian';
import { FeatureActivationModal } from './ui/modals/FeatureActivationModal';
import { ReplaceModelNameModal } from './ui/modals/ReplaceModelNameModal';
import { consumePendingResume } from './services/featureActivation';
import { actionAvailability, type Availability } from './core/actionAvailability';
import { resolveRoles } from './core/contextResolver';
import { acceptsTarget, runAction, type RunContext } from './services/actionRunner';
import { TextMarks } from './services/textMarks';
import { rowsForWindow, targetLabel, type MenuDeps, type MenuTarget } from './ui/pluginMenu';
import type { MenuOfferRow, MenuRow, ShortMenuInput } from './ui/shortMenu';
import { MenuOfferModal } from './ui/modals/MenuOfferModal';
import { rowNameKey } from './core/menuNames';
import { favouriteIds } from './core/favourites';
import { aiJobAlways, aiJobFor, aiJobOfMain } from './core/actionAi';
import type { MenuFact } from './core/menuGroups';
import { AiFactsSnapshot } from './services/aiFactsSnapshot';
import { AiRetest } from './services/aiRetest';
import { readAiFacts } from './services/aiJobFacts';
import { answerJob, jobNeedText, type AiJobAnswer } from './services/aiJobs';
import { openThenRun } from './ui/openThenRun';
import { planMenu } from './ui/menuPlan';
import { commandReady, menuPortsFor, needsEditing, type MenuHost } from './ui/menuPorts';
import { buildWindow, type ContextKind, type PickerContextItem, type WindowContext } from './ui/fullWindow/windowModel';
import type { PageId } from './ui/fullWindow/pages';
import type { RequirementKind } from './core/actionRegistry';
import { actionIcon, ACTION_BY_ID, readsOpenNote, actionName, type ActionDef } from './core/actionRegistry';
import { buildContext, checkRequirement } from './ui/modals/pickerRequirements';
import { noticeWithAction, openSettingsPage } from './utils/noticeUtils';
import { GuidedJobModal } from './ui/modals/GuidedJobModal';
import { FirstTimeModal } from './ui/modals/FirstTimeModal';
import { WantListModal } from './ui/modals/WantListModal';
import { JOBS, JOB_BY_ID, type JobId } from './core/jobs';
import { markWelcomeForExistingInstall } from './core/welcome';
import { toModelText } from './utils/excalidrawContent';
import {
    SummarizableLLMService,
    LocalLLMService,
    CloudLLMService,
    SecretStorageService,
    BasesService
} from './services';
import { buildTaxonomyTagPromptParts } from './services/prompts/tagPrompts';
import { joinPromptParts } from './services/prompts/promptParts';
import { VisionService } from './services/visionService';
import { PdfService } from './services/pdfService';
import { DocumentExtractionService } from './services/documentExtractionService';
import { ConfirmationModal } from './ui/modals/ConfirmationModal';
import { SuggestionModal, SuggestionResult } from './ui/modals/SuggestionModal';
import { CommandPickerModal } from './ui/modals/CommandPickerModal';
import { TagUtils, TagOperationResult, setGlobalDebugMode } from './utils/tagUtils';
import { logger } from './utils/logger';
import { registerCommands } from './commands/index';
import { assertWritable, setActiveProtection, splitByProtection, isProtectionPaused, PROTECTION_UNREADABLE_ERROR } from './core/protectedPaths';
import { plural } from './utils/plural';
import { referrersProtectedActive } from './utils/protectedGuard';
import { trackMetadataIndex } from './utils/metadataIndexState';
import { createIndexRetryGate, isIndexSkip } from './services/newsletter/catchUp/catchUpCleanup';
import { registerProtectedFolders, unregisterProtectedFolders, enforceOutputDisjointness } from './commands/protectedFolderCommands';
import { defaultFeatureFlags, isFeatureEnabled } from './services/featureService';
import { leftOutWith, startOfNewInstall, type WantId } from './services/wants';
import { FEATURE_REGISTRY, type FeatureId } from './core/features';
import { DEFAULT_SETTINGS, getConfigFolderFullPath, getNewsletterOutputFullPath, getNotebookLMExportFullPath, getPluginManagedFolders, migrateOldSettings } from './core/settings';
import { AIOrganiserSettingTab } from './ui/settings/AIOrganiserSettingTab';
import { EventHandlers } from './utils/eventHandlers';
import { TagNetworkManager } from './utils/tagNetworkUtils';
import { TagNetworkView, TAG_NETWORK_VIEW_TYPE } from './ui/views/TagNetworkView';
import { RelatedNotesView, RELATED_NOTES_VIEW_TYPE } from './ui/views/RelatedNotesView';
import { ProcessView, PROCESS_VIEW_TYPE } from './ui/views/ProcessView';
import { processViewActive } from './services/process/processGate';
import { startWaitingStore } from './services/process/waitingWiring';
import type { WaitingStore } from './services/process/waitingStore';
import { WaitingStatusBar } from './ui/components/WaitingStatusBar';
import { openWaitingPage, registerProcessCommands } from './commands/processCommands';
import { TagOperations } from './utils/tagOperations';
import { BatchProcessResult } from './utils/batchProcessor';
import { getTranslations } from './i18n';
import { ConfigurationService, CURRENT_PERSONA_SCHEMA_VERSION } from './services/configurationService';
import { VectorStoreService, IVectorStore } from './services/vector';
import { AttachmentLifecycleCoordinator } from './services/attachmentLifecycleCoordinator';
import { ALL_DOCUMENT_EXTENSIONS } from './core/constants';
import { IEmbeddingService, createEmbeddingServiceFromSettings } from './services/embeddings';
import { ownSearchAddress } from './services/embeddings/embeddingServiceFactory';
import { AdapterType } from './services/adapters';
import cloudEndpoints from './services/adapters/cloudEndpoints.json';
import { reconcileCloudEndpoint } from './services/adapters/providerRegistry';
import { PLUGIN_SECRET_IDS } from './core/secretIds';
import { AiHeardStore, HEARD_KEY, listenToAi, NO_ANSWER_KEY } from './services/aiHeard';
import { getAzureApiKey, getEmbeddingApiKey, labelKeys, resolveEndpoint, resolvePlainTextKey } from './services/apiKeyHelpers';
import { embeddingUnavailableText } from './services/embeddings/embeddingUnavailable';
import { isAzureMode, getOpenAIEmbeddingsEndpoint } from './services/azure/endpointResolver';
import { ProviderProfile, resolveProviderProfile } from './services/providerProfile';
import { NullLLMService } from './services/llm/nullLLMService';
import { ForegroundGate } from './services/foregroundGate';
import { UpkeepController } from './services/upkeep/upkeepRuntime';
import { ScopePublisher } from './services/agentConnectors/connectorScope';
import { describeError, formatGuidance } from './core/friendlyErrors';
import { createApplyRunner, describeFailedParts, type ApplyOutcome, type ApplyRunner } from './core/settingsApply';
import { isLikelyLocalEndpoint } from './utils/smallHelpers';
import { EmbeddingCooldown } from './services/embeddings/embeddingCooldown';
import { EmbeddingQueue, GenericEmbeddingQueue } from './services/vector/embeddingQueue';
import { PdfHandlePool } from './services/pdf/pdfHandlePool';
import { VisualIndexRepository } from './services/visualEmbedding/visualIndexRepository';
import { VisualIndexService } from './services/visualEmbedding/visualIndexService';
import { createVisualEmbedderProvider, createVisualEmbedBackend, type VisualEmbedderProvider } from './services/visualEmbedding/visualEmbedBackend';
import { VisualRetrievalService } from './services/visualEmbedding/visualRetrievalService';
import { selectVisualBackend, shouldAutoEnableVisualSearch } from './services/visualEmbedding/visualBackendResolver';
import type { VisualPageTask } from './services/visualEmbedding/types';
import { hasVisualConsent, isKeptOutOfSearch, offerVisualStart, backfillWhenLinked } from './services/visualEmbedding/visualStart';
import { VisualLaneGuard, type LaneFlight } from './services/visualEmbedding/visualLaneGuard';
import { setAzurePacerPolicy, setDeploymentRpm, disposeAzurePacers } from './services/azure/azureRequestPacer';
import { disposeStreamLifecycles } from './services/llm/streamLifecycle';
import { resolveAzureTriageRoute, triageRouteKey, isSameTriageIdentity, type TriageServiceIdentity } from './services/azure/azureTriageRouting';
import { applySuggestionPlan, type SuggestionApplyPort, type SuggestionSource } from './services/suggestionApply';
import { SourcePackService } from './services/notebooklm/sourcePackService';
import { DEFAULT_PDF_CONFIG } from './services/notebooklm/types';
import type { SourcePackConfig } from './services/notebooklm/types';
import { buildFolderContext, FolderContext } from './utils/folderContextUtils';
import { resetBusyState, withBusyIndicator } from './utils/busyIndicator';
import { TaxonomyGuardrailService } from './services/taxonomyGuardrailService';
import { MermaidChangeDetector } from './services/mermaidChangeDetector';
import { NarrationJobRegistry } from './services/audioNarration/narrationJobRegistry';
import { findAllMermaidBlocks } from './utils/mermaidUtils';
import { mermaidStalenessGutterExtension } from './ui/editor/mermaidStalenessGutter';
import { enhanceAudioPlayersIn } from './ui/components/audioPlayerEnhancer';
import { NewsletterService, LAST_FETCH_DATA_KEY, getBucketDateStr, digestBucketForPath } from './services/newsletter/newsletterService';
import { normaliseCleanupDays } from './services/newsletter/catchUp/catchUpTypes';
import { saveSettingsData, stripDataOnlyKeys } from './core/pluginDataStore';
import { isStoryMemoryEnabled } from './services/newsletter/newsletterMemoryPolicy';
import { noticeWithSettingsLink } from './utils/noticeUtils';
import { showNewsletterFetchResultNotice, openCatchUpWindow, runSmartDailyAfterFetch } from './commands/newsletterCommands';
import { CatchUpStatusBar } from './ui/components/CatchUpStatusBar';
import { CatchUpPlaybackTracker } from './services/newsletter/catchUp/catchUpPlayback';
import { markCatchUpAudioPlayed } from './services/newsletter/catchUp/catchUpListen';
import { bumpReadGeneration, currentReadGeneration } from './services/newsletter/newsletterReadSignal';
import { isReadThroughEnabled } from './services/newsletter/newsletterMemoryPolicy';
import { getAudioMode, isCatchUpEnabled } from './services/newsletter/newsletterAudioMode';
import { LongRunningOpController } from './services/longRunningOp/progressController';
import { computeSmartTagBudget } from './services/smartTagBudgets';
import { createTagProgressStatusBar } from './ui/components/TagProgressStatusBar';
import { FIXED } from './core/fixedValues';
import { carryRemoved, holdsRemoved, usedOtherCompany } from './core/removedSettings';
import { keepSettingsCopy } from './services/settingsCopy';
import { PROVIDER_DEFAULT_MODEL } from './services/adapters/providerRegistry';

export default class AIOrganiserPlugin extends Plugin {
    public settings = {...DEFAULT_SETTINGS};
    private lastEmbeddingConfig = {
        provider: DEFAULT_SETTINGS.embeddingProvider,
        model: DEFAULT_SETTINGS.embeddingModel,
        enabled: isFeatureEnabled(DEFAULT_SETTINGS, 'semantic-search'),
        allowLocalOnnx: DEFAULT_SETTINGS.enableLocalOnnxEmbeddings
    };
    /** Key and endpoint the embedding service was built with; null until one has been built. Never logged or stored. */
    private embeddingCredential: string | null = null;
    /** True while an enabled embedding service has not been built and published: the next save retries it. */
    private embeddingRetryPending = false;
    public llmService: SummarizableLLMService;
    /** Dedicated Azure triage service for high-volume tagging, bound to the fast
     *  deployment (Phase 3). Lazily built, cached, and invalidated on every
     *  initializeLLMService re-init. Null when not Azure / no fast model. */
    private azureTriageService: CloudLLMService | null = null;
    /** Snapshot of the route the cached triage service was built for, so a
     *  settings change that alters the route rebuilds it. */
    private azureTriageIdentity: TriageServiceIdentity | null = null;
    /** Raised whenever the cached service is invalidated */
    private azureTriageEpoch = 0;
    /** Resolved, validated active-provider profile (D1 SSOT). Null pre-init. */
    public providerProfile: ProviderProfile | null = null;
    /** Listeners fired after `providerProfile` is recomputed (badge re-render, R2-M4). */
    private readonly profileChangeListeners = new Set<() => void>();
    /** Guards the one-time misconfigured-Azure Notice (re-armed when valid again). */
    private azureMisconfigNoticeShown = false;
    /** Monotonic init epoch — overlapping initializeLLMService calls: latest wins (H5). */
    private llmInitEpoch = 0;
    /** Same for initializeEmbeddingService: a service built for an older setting is disposed, never published. */
    private embeddingInitEpoch = 0;
    /** Asks the open person notes to draw "Last met" again, or to take the block away (the switch or the people folder changed) */
    private refreshPersonBlocks: (() => void) | null = null;
    /** Set first in onunload, so work still awaiting cannot publish a service afterwards. */
    private unloaded = false;
    /** Long-lived coordination SSOTs (D0/D3/D4) — constructed once, live for the
     *  plugin lifetime. NEVER reconstructed in initializeLLMService. */
    public readonly foregroundGate = new ForegroundGate();
    public readonly embeddingCooldown = new EmbeddingCooldown();
    public embeddingQueue: EmbeddingQueue | null = null;
    /** Visual index metadata mismatch flag (C8) — set by the Phase-6 visual lane on load
     *  when the persisted index identity differs from the selected backend; the settings
     *  panel surfaces it as `needs-rebuild` and the lane blocks writes+search until rebuilt. */
    public visualIndexNeedsRebuild = false;
    // ── Visual-search lane (Phase 6) — lazily initialized, torn down on disable (C14) ──
    public visualRepository: VisualIndexRepository | null = null;
    public visualService: VisualIndexService | null = null;
    /** Phase 7: the visual lane's QUERY side (owns query embedding, C1). Consumed by
     *  RAG construction sites; null whenever the lane is down. */
    public visualRetrieval: VisualRetrievalService | null = null;
    private visualQueue: GenericEmbeddingQueue<VisualPageTask> | null = null;
    visualPool: PdfHandlePool | null = null;
    public visualCooldown: EmbeddingCooldown | null = null;
    private visualEmbedderProvider: VisualEmbedderProvider | null = null;
    private readonly visualLaneGuard = new VisualLaneGuard({
        start: (flight) => this.startVisualLane(flight),
        shouldRun: () => isFeatureEnabled(this.settings, 'visual-search'),
        isPublished: () => this.visualService !== null,
    });
    private visualNoteEventRefs: EventRef[] = [];
    private readonly visualNoteModifyTimers = new Map<string, number>();
    /** Logical user-facing LLM call count (D5), bumped via CloudLLMService.onCall. */
    public llmCallCounter = 0;
    public configService: ConfigurationService;
    public secretStorageService: SecretStorageService;
    /** What every AI answered the last time, on this device. */
    public readonly aiHeard = new AiHeardStore({
        load: () => this.app.loadLocalStorage(HEARD_KEY) as unknown, save: (value) => this.app.saveLocalStorage(HEARD_KEY, value),
    }, Date.now, {
        load: () => this.app.loadLocalStorage(NO_ANSWER_KEY) as unknown, save: (value) => this.app.saveLocalStorage(NO_ANSWER_KEY, value),
    });
    public basesService: BasesService;
    public embeddingService: IEmbeddingService | null = null;
    /** True while search has no service because its provider has no key (set with `embeddingService`). */
    public embeddingKeyMissing = false;
    public vectorStore: IVectorStore | null = null;
    public vectorStoreService: VectorStoreService | null = null;
    /** The single attachment-event ingress (azure-capability-completion-v2 C16); dispatches
     *  modify/delete/rename of non-markdown attachments to the registered index consumers. */
    public attachmentCoordinator: AttachmentLifecycleCoordinator | null = null;
    /** Per-attachment-path modify debounce timers (attachments fire rapid `modify` events). */
    private readonly attachmentModifyTimers = new Map<string, number>();
    public sourcePackService: SourcePackService | null = null;
    /** The settings tab instance — kept so `applyFeatureFlags` can await a re-render (FT-5). */
    public settingTab: AIOrganiserSettingTab | null = null;
    /** Single-flight guard: serialises feature-flag writes so two rapid toggles can't
     *  interleave saveSettings/teardown/re-render. The in-flight apply re-renders the tab
     *  at the end, so a dropped concurrent toggle is reflected correctly on that render. */
    private applyingFeatureFlags = false;
    /** A feature was switched since Obsidian last loaded the plugin, so its commands and views need a reload. Not saved: a restart clears it. */
    public featureReloadPending = false;
    private readonly eventHandlers: EventHandlers;
    private readonly tagNetworkManager: TagNetworkManager;
    private readonly tagOperations: TagOperations;
    public t = getTranslations(this.settings.interfaceLanguage);
    public busyStatusBarEl: HTMLElement | null = null;
    public notebookLMStatusBarEl: HTMLElement | null = null;
    /** Shared change detector — persists diagram snapshots across modal sessions (§4.4.2) */
    public mermaidChangeDetector = new MermaidChangeDetector();
    public narrationJobs = new NarrationJobRegistry();
    private newsletterFetchTimer: number | null = null;
    /** The vault upkeep scheduler; created only while the feature is on */
    public upkeep: UpkeepController | null = null;
    /** The AI workspace live pack (desktop only): its service, scheduler and revoke-only reconciler. */
    public livePacks: LivePackRuntime | null = null;
    /** Import from Claude (desktop, while the feature is on); null otherwise. */
    public claudeImport: ClaudeImportRuntime | null = null;
    public plaudImport: PlaudRuntime | null = null;
    /** The Kindle Scribe import, while the Kindle feature and its Scribe switch are on; null otherwise. */
    public scribe: ScribeRuntime | null = null;
    private processSurfaces = false;
    private scribeKey = '';
    /** The review of meeting actions: on every device, also where nothing can be imported */
    public meetingActions: MeetingActionsService | null = null;
    /** Brings due notes back from the Later folder (does nothing unless the folder is set, valid, and this computer owns the return) */
    public laterReturn: LaterReturnJob | null = null;
    private readonly syncedLater = new SyncedLaterReader(() => this.settings, () => this.laterReturn);
    /** The one owner of what is waiting; exists only while a feature that feeds the waiting page is on */
    public waitingStore: WaitingStore | null = null;
    /** What the text of the notes seen this session says, for the menus. */
    private readonly textMarks = new TextMarks();
    readonly aiFacts = new AiFactsSnapshot(() => readAiFacts(this));
    /** Tests what was just set up, while a window for that is open. */
    public readonly aiRetest = new AiRetest(this);
    private lastUpkeepKey = '';
    /** Keeps the read-only connector's scope file true to the settings (created on first use) */
    private connectorScope: ScopePublisher | null = null;
    /** The stale flag as last saved to disk (null = not yet known); a failed save never counts as saved */
    private connectorStalePersisted: boolean | null = null;
    private newsletterFetching = false;
    public newsletterLastFetchTime = 0;
    private catchUpStatusBar: CatchUpStatusBar | null = null;
    /** Playback memory for automatic replacement; touches no storage unless that setting is on. */
    public catchUpPlayback: CatchUpPlaybackTracker | null = null;
    /** Audio cleanup scheduling: the after-run debounce, the load timer, and what the last sweep learned. */
    private catchUpCleanupTimer: number | null = null;
    private catchUpCleanupLoadTimer: number | null = null;
    private catchUpCleanupLastDate: string | null = null;
    /** Set on unload: a sweep already in flight stops before its next destructive step. */
    private catchUpCleanupCancelled = false;
    private catchUpCleanupRunning = false;
    private catchUpCleanupRerun = false;
    /** Marked episodes held up by something that may pass within the day; `unknown` until a sweep completes. A skipped sweep keeps it, except one held up by the link index, which sets `unknown` so the 30-minute tick retries. */
    private catchUpRetryPending: number | 'unknown' = 'unknown';
    /** Armed when a sweep was held up by the link index; the next `resolved` event schedules one retry. */
    private readonly catchUpIndexGate = createIndexRetryGate();
    public newsletterSeenIds: string[] = [];
    /** First-time-per-session Deepgram diarization disclosure shown? Reset on plugin reload. */
    public diarizationDisclosureShownThisSession = false;
    /** Once-per-session "large file → Sync impact" advisory shown? Reset on plugin reload. */
    public diarizationLargeFileWarningShownThisSession = false;
    private lastNewsletterConfig = { enabled: false, autoFetch: false, intervalMins: 60 };
    private readonly mermaidNoticeRateLimit = new Map<string, number>();
    private readonly taxonomyGuardrailService: TaxonomyGuardrailService;

    // ── Lazy singletons for stateless services ──
    private _visionService: VisionService | null = null;
    private _pdfService: PdfService | null = null;
    private _documentExtractionService: DocumentExtractionService | null = null;

    get visionService(): VisionService {
        return this._visionService ??= new VisionService(this);
    }
    get pdfService(): PdfService {
        return this._pdfService ??= new PdfService(this.app);
    }
    get documentExtractionService(): DocumentExtractionService {
        return this._documentExtractionService ??= new DocumentExtractionService(this.app);
    }

    constructor(app: App, manifest: import('obsidian').PluginManifest) {
        super(app, manifest);
        this.llmService = new LocalLLMService({
            endpoint: DEFAULT_SETTINGS.localEndpoint,
            modelName: DEFAULT_SETTINGS.localModel,
            language: DEFAULT_SETTINGS.language
        }, app);
        this.configService = new ConfigurationService(app, getConfigFolderFullPath(DEFAULT_SETTINGS));
        this.secretStorageService = new SecretStorageService(app, this);
        this.basesService = new BasesService(app, this);
        this.eventHandlers = new EventHandlers(this);
        this.tagNetworkManager = new TagNetworkManager(app);
        this.tagOperations = new TagOperations(app);
        this.taxonomyGuardrailService = new TaxonomyGuardrailService(DEFAULT_SETTINGS.debugMode);
    }

    /** Create missing config files and bring unedited standard ones up to date. */
    private async prepareConfigFiles(): Promise<void> {
        if (!(await this.configService.configFilesExist())) {
            await this.configService.createDefaultConfigFiles();
        }

        // Also after a first creation: a file kept from before is checked like any other
        if ((this.settings.personaSchemaVersion ?? 0) < CURRENT_PERSONA_SCHEMA_VERSION
            && await this.configService.migratePersonaConfigFiles(this.settings.personaSchemaVersion ?? 0)) {
            this.settings.personaSchemaVersion = CURRENT_PERSONA_SCHEMA_VERSION;
            await this.saveSettings();
        }
    }

    public async loadSettings(): Promise<void> {
        const oldSettings = await this.loadData();
        const before = holdsRemoved(oldSettings) ? structuredClone(oldSettings) : null;
        const migrated = migrateOldSettings(oldSettings);
        if (before && migrated) await this.dropRemovedSettings(before, migrated);
        markWelcomeForExistingInstall(oldSettings, migrated);
        // Strip the non-settings data keys before they enter `this.settings`.
        // `migrateOldSettings` returns the WHOLE loaded object, so without this
        // the settings object carries a load-time snapshot of e.g. the seen-id
        // list, and a later settings save would write that stale copy back —
        // silently rolling back newsletter dedup state.
        this.settings = Object.assign(
            {},
            DEFAULT_SETTINGS,
            migrated ? stripDataOnlyKeys(migrated) : migrated,
        );
        // Written down with the first save, so a new install whose window was never closed (Obsidian quit first) sees it again.
        this.settings.welcomeSeen ??= false;
        this.settings.wantListSeen ??= false;
        // Only somebody who starts today begins with little; nothing is turned on or off for anybody else.
        if (oldSettings === null || oldSettings === undefined) startOfNewInstall(this.settings, defaultFeatureFlags());
        this.t = getTranslations(this.settings.interfaceLanguage);
        this.lastEmbeddingConfig = {
            provider: this.settings.embeddingProvider,
            model: this.settings.embeddingModel,
            // FT-11: snapshot the FEATURE state (semantic-search absorbed the legacy
            // enableSemanticSearch master) so a feature toggle is detected as a change.
            enabled: isFeatureEnabled(this.settings, 'semantic-search'),
            // npm-audit-remediation Cluster 4 (audit H1 round 3): without this,
            // toggling enableLocalOnnxEmbeddings while embeddingProvider stays
            // 'local-onnx' unchanged would never trigger reinitialization —
            // "revoked" consent would leave the OLD, already-constructed
            // LocalOnnxEmbeddingService instance alive in memory.
            allowLocalOnnx: this.settings.enableLocalOnnxEmbeddings
        };
        try {
            this.newsletterLastFetchTime = oldSettings?.[LAST_FETCH_DATA_KEY] ?? 0;
        } catch { /* best-effort */ }
        this.lastNewsletterConfig = {
            // FT-11: snapshot the FEATURE state (newsletter absorbed newsletterEnabled).
            enabled: isFeatureEnabled(this.settings, 'newsletter'),
            autoFetch: this.settings.newsletterAutoFetch,
            intervalMins: this.settings.newsletterAutoFetchIntervalMins,
        };

        // Async secret-id migration (plan §9): the pure `migrateAzureSettings`
        // can't touch SecretStorage. Move any transient plaintext Azure key into
        // the keychain on load. Best-effort, never throws.
        await this.migrateAzureSecretOnLoad();
    }

    /**
     * One-time, forward-safe Azure secret migration (plan §9).
     *
     * The public repo never shipped a legacy Azure secret id, so there is nothing
     * to rename. The only real work is hardening: if a transient plaintext
     * `azureApiKey` is present and SecretStorage is available, the user just
     * typed it — persist it into the shared `AZURE_AI_FOUNDRY` secret (always
     * overwriting any stale stored value), clear the plaintext, and mark it
     * stored. Mirrors how other transient keys are moved into SecretStorage.
     * Endpoints/keys are never logged (plan §8).
     */
    private async migrateAzureSecretOnLoad(): Promise<void> {
        try {
            const plaintext = this.settings.azureApiKey?.trim();
            if (!plaintext) return;
            if (!this.secretStorageService.isAvailable()) return;

            // A non-empty transient plaintext key means the user just typed it —
            // that value is the authoritative user intent. ALWAYS write/overwrite
            // it into the keychain (a stale or wrong stored secret must not win),
            // then clear + flag so the plaintext never lingers in persisted settings.
            await this.secretStorageService.setSecret(PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY, plaintext);

            this.settings.azureApiKey = '';
            this.settings.azureKeyStored = true;
            // Persist via the central path so reinit + sanitization run. Never log the key.
            await this.saveSettings();
            logger.debug('Core', 'Cleared transient Azure key from settings (SecretStorage authoritative)');
        } catch (err) {
            logger.warn('Core', `Azure secret migration skipped: ${err instanceof Error ? err.message : 'unknown error'}`);
        }
    }

    /** Take out the settings that the app decides now, but only when their values are safe in the copy. Otherwise the next load tries again. */
    private async dropRemovedSettings(before: Record<string, unknown>, migrated: Record<string, unknown>): Promise<void> {
        const kept = await keepSettingsCopy(this.app.vault.adapter, this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`, before, new Date().toISOString());
        if (!kept.ok) {
            logger.warn('Settings', `The old settings could not be copied, so they stay in the file: ${kept.error}`);
            return;
        }
        if (kept.value.first && usedOtherCompany(before)) {
            this.app.workspace.onLayoutReady(() => { new Notice(this.t.messages.oneAiForSmallJobs, 15000); });
        }
        carryRemoved(migrated);
    }

    /**
     * Save every setting and apply what changed. Rejects only when the settings were NOT written; the caller may then put its own value back.
     * What is live after that is written once more a moment later, so a short hiccup (a file held by a sync program) loses nothing, also for
     * the many controls that do not look at the result. Only when that fails too is the person told.
     */
    public async saveSettings(): Promise<void> {
        if (this.saveAgainTimer !== undefined) window.clearTimeout(this.saveAgainTimer);
        try {
            await this.writeSettings();
        } catch (e) {
            if (!this.unloaded) this.saveAgainTimer = window.setTimeout(() => { void this.saveAgain(); }, 1000);
            throw e;
        }
    }

    private saveAgainTimer: number | undefined;
    private consentWatch?: () => void;

    private async saveAgain(): Promise<void> {
        if (this.unloaded) return;
        try {
            await this.writeSettings();
        } catch (e) {
            logger.error('Core', 'The settings could not be saved', e);
            new Notice(formatGuidance(describeError(this.t, 'settings-unsaved')), 12000);
        }
    }

    private async writeSettings(): Promise<void> {
        // Synchronous, before anything is awaited: a live pack write already queued sees that the settings changed.
        this.livePacks?.beforeSave();
        // An output-folder edit that would land inside a protected folder is undone here.
        enforceOutputDisjointness(this);
        const embeddingSettingsChanged =
            this.settings.embeddingProvider !== this.lastEmbeddingConfig.provider ||
            this.settings.embeddingModel !== this.lastEmbeddingConfig.model ||
            isFeatureEnabled(this.settings, 'semantic-search') !== this.lastEmbeddingConfig.enabled ||
            this.settings.enableLocalOnnxEmbeddings !== this.lastEmbeddingConfig.allowLocalOnnx;

        const newsletterSettingsChanged =
            isFeatureEnabled(this.settings, 'newsletter') !== this.lastNewsletterConfig.enabled ||
            this.settings.newsletterAutoFetch !== this.lastNewsletterConfig.autoFetch ||
            this.settings.newsletterAutoFetchIntervalMins !== this.lastNewsletterConfig.intervalMins;

        await saveSettingsData(this, this.settings);
        const outcome = await this.applySavedSettings(embeddingSettingsChanged, newsletterSettingsChanged);
        if (outcome.failed.length > 0 && !this.unloaded) {
            new Notice(`${formatGuidance(describeError(this.t, 'settings-not-applied'))} (${describeFailedParts(outcome)})`, 12000);
        }
    }

    /**
     * One part of applying saved settings. The settings are on disk by now, so a service that would not start again is not a failed save,
     * nothing may be put back for it, and it must not keep the parts after it from being applied.
     */
    private async applyPart(what: string, apply: () => void | Promise<void>, runner: ApplyRunner): Promise<boolean> {
        return runner.part(what, apply);
    }

    private async applySavedSettings(embeddingSettingsChanged: boolean, newsletterSettingsChanged: boolean): Promise<ApplyOutcome> {
        const runner = createApplyRunner();
        // The switch or the people folder may have changed: an open person's note shows "Last met" only while both hold.
        await this.applyPart('people', () => this.refreshPersonBlocks?.(), runner);
        // Features and folders may have changed what waits.
        await this.applyPart('waiting page', () => this.waitingStore?.request(), runner);
        await this.applyPart('live packs', () => this.livePacks?.afterSave(), runner);
        await this.applyPart('Import from Claude', () => this.claudeImport?.afterSave(), runner);
        await this.applyPart('Plaud import', () => this.plaudImport?.afterSave(), runner);
        await this.applyPart('Kindle Scribe', () => this.syncScribe(), runner);
        await this.applyPart('AI provider', () => this.initializeLLMService(), runner);
        // Not waited for: a menu that opens meanwhile knows nothing and claims nothing
        void this.aiFacts.changed();
        this.aiRetest.changed();
        await this.applyPart('meeting consent', () => this.consentWatch?.(), runner);
        // Turning automatic replacement on starts a fresh observation; turning it off clears the memory.
        await this.applyPart('newsletter playback', () => this.catchUpPlayback?.onSettingsChanged(), runner);

        await this.applyPart('search index', () => this.applyEmbeddingSettings(embeddingSettingsChanged), runner);
        this.t = getTranslations(this.settings.interfaceLanguage);
        const timerApplied = !newsletterSettingsChanged || await this.applyPart('newsletter timer', () => this.startNewsletterScheduler(), runner);
        await this.applyPart('upkeep', () => this.syncUpkeep(), runner);
        await this.applyPart('connector', () => this.syncConnectorScope(), runner);
        // As above: a timer that was not restarted is tried again by the next save.
        if (timerApplied) {
            this.lastNewsletterConfig = {
                // FT-11: snapshot the FEATURE state (newsletter absorbed newsletterEnabled).
                enabled: isFeatureEnabled(this.settings, 'newsletter'),
                autoFetch: this.settings.newsletterAutoFetch,
                intervalMins: this.settings.newsletterAutoFetchIntervalMins,
            };
        }
        // A mode, window or feature change alters what the status bar should say.
        await this.applyPart('status bar', () => this.refreshCatchUpStatus(), runner);
        return runner.outcome();
    }

    private async applyEmbeddingSettings(changed: boolean): Promise<void> {
        // A folder newly kept out leaves the index now, not at the next search.
        await this.vectorStoreService?.applyKeptOut?.();
        if (changed) {
            if (!await this.initializeEmbeddingService()) throw new Error('The search index service could not be built');

            // Auto-rebuild index after embedding change clears it
            if (this.settings.autoIndexNewNotes && this.vectorStoreService && this.embeddingService) {
                logger.debug('Core', 'Embedding settings changed — auto-rebuilding index...');
                void this.vectorStoreService.rebuildVault().then(result => {
                    if (result.indexed > 0 && !result.stopped) {
                        new Notice(`Index rebuilt: ${result.indexed} notes indexed`);
                    }
                }).catch((e: unknown) => {
                    logger.error('Core', 'Automatic index rebuild failed', e);
                    new Notice(formatGuidance(describeError(this.t, 'index-rebuild-failed')), 12000);
                });
            }
        } else if (isFeatureEnabled(this.settings, 'semantic-search') && (this.embeddingRetryPending
            || (this.embeddingCredential !== null && await this.currentEmbeddingCredential() !== this.embeddingCredential))) {
            // A retry or a new key or endpoint is not a change of vector identity: the stored vectors stay valid,
            // so only the service is rebuilt and the persisted index is never cleared or rebuilt.
            if (!await this.initializeEmbeddingService(false)) throw new Error('The search index service could not be rebuilt');
        }
    }

    /**
     * Apply a new feature-flag set from the settings (FT-5/FT-12).
     *
     * 1. Persist via the canonical `saveSettings` path (which also re-inits embeddings /
     *    restarts the newsletter scheduler on the now-changed feature state).
     * 2. On persistence failure restore the FULL pre-mutation snapshot — a toggle may have
     *    cascaded dependency changes (auto-enable requires / cascade-disable dependents),
     *    so reverting one flag would leave the cascade half-applied (Gemini-R9-G3).
     * 3. Tear down active background work for any feature turned OFF, immediately
     *    (error-boundaried per FT-12 — a throwing teardown must not block the reload banner).
     * 4. `await` the settings re-render (Obsidian `display()` is async — no floating promise)
     *    which shows the one reload-to-apply banner. Command/view registration is a load-time
     *    snapshot (FT-5) — only a reload fully (un)registers them.
     */
    public async applyFeatureFlags(newFlags: Partial<Record<FeatureId, boolean>>): Promise<void> {
        // Single-flight: ignore a concurrent toggle while a write is in progress — the
        // in-flight apply re-renders the tab at the end, reflecting the true persisted state.
        if (this.applyingFeatureFlags) return;
        this.applyingFeatureFlags = true;
        try {
            const prev = { ...this.settings.featureFlags };
            const turnedOff = FEATURE_REGISTRY.filter((f) =>
                isFeatureEnabled({ featureFlags: prev }, f.id) && !isFeatureEnabled({ featureFlags: newFlags }, f.id),
            ).map((f) => f.id);

            const wasLeftOut = this.settings.aiJobsLeftOut;
            const leftOut = leftOutWith(this.settings, newFlags);
            this.settings.featureFlags = newFlags;
            this.settings.aiJobsLeftOut = leftOut;
            try {
                await this.saveSettings();
            } catch (err) {
                // Full-snapshot revert (cascade-safe), unless something else has set the flags since.
                if (this.settings.featureFlags === newFlags) {
                    this.settings.featureFlags = prev;
                    if (this.settings.aiJobsLeftOut === leftOut) this.settings.aiJobsLeftOut = wasLeftOut;
                }
                logger.error('Core', 'Failed to persist feature flags — reverted', err);
                await this.settingTab?.render();
                new Notice(this.t.features.saveError, 6000);
                return;
            }

            for (const id of turnedOff) {
                try {
                    this.teardownFeature(id);
                } catch (err) {
                    logger.error('Core', `Feature teardown for '${id}' threw`, err);
                }
            }

            // C23: visual-search starts WITHOUT a reload — its lane is fully lazy (no
            // commands/views to register) and the on-enable backfill must run from the
            // consent panel's Enable action.
            const visualTurnedOn = !isFeatureEnabled({ featureFlags: prev }, 'visual-search')
                && isFeatureEnabled({ featureFlags: newFlags }, 'visual-search');
            if (visualTurnedOn) {
                this.settings.visualSearchDeclined = ''; // turned on by hand: ask again
                void this.initVisualLane();
            }

            // The re-render shows the one "reload" banner: no notice per switch.
            this.featureReloadPending = true;
            await this.settingTab?.render();
        } finally {
            this.applyingFeatureFlags = false;
        }
    }

    /**
     * Stop a feature's ACTIVE background work on toggle-off (FT-12). Only features with a
     * running service need one: `semantic-search` (vector store + file-event handlers +
     * related-notes view) and `newsletter` (scheduler interval). The exact inverse of the
     * feature's `onload` init; nulls the refs so the codebase's null-guards observe the
     * absence. Commands/views still need a reload to fully unregister (FT-5).
     */
    private teardownFeature(id: FeatureId): void {
        if (id === 'visual-search') {
            // C14: disabling visual search purges the WHOLE visual namespace (no orphaned
            // vectors). CA3: the consumer is unregistered BEFORE disposal inside.
            this.teardownVisualLane(/*purge*/ true);
        } else if (id === 'semantic-search') {
            if (this.vectorStoreService) {
                // Before disposal, as for the visual lane: a later edit of an attachment must not reach a closed index.
                this.attachmentCoordinator?.unregister(this.vectorStoreService);
                void this.vectorStoreService.dispose();
                this.vectorStore = null;
                this.vectorStoreService = null;
            }
            void this.embeddingService?.dispose();
            this.embeddingService = null;
            this.app.workspace.detachLeavesOfType(RELATED_NOTES_VIEW_TYPE);
        } else if (id === 'newsletter') {
            this.stopNewsletterScheduler();
        } else if (id === 'ai-workspaces') {
            // Every live pack file written here becomes the "no longer shared" text; the request is saved first.
            this.livePacks?.teardown();
        } else if (id === 'claude-import') {
            // A running import makes no further write; the automatic look stops.
            this.claudeImport?.teardown();
            this.claudeImport = null;
        } else if (id === 'kindle') {
            this.scribe?.stop();
            this.scribe = null;
        } else if (id === 'plaud-import') {
            // A running operation is aborted and the CLI child is told to stop; nothing more is written.
            this.plaudImport?.teardown();
            this.plaudImport = null;
            this.meetingActions = null;
        }
        // Other features own no active background work → reload-deferred (FT-5).
    }

    private scribeSettingsKey(): string {
        const s = this.settings;
        return JSON.stringify([scribeActive(s), s.kindleScribeFolder, s.kindleScribeDeviceId, s.claudeImportAutoMinutes]);
    }

    private scribeMarkersQuiet = false;

    /** The Scribe import's marker lines are drawn small in the editor. Registered once, only for someone who has the import on. */
    private quietScribeMarkers(): void {
        if (this.scribeMarkersQuiet || !this.scribe) return;
        this.scribeMarkersQuiet = true;
        this.registerEditorExtension([scribeMarkerLines(() => scribeActive(this.settings))]);
    }

    /** The Scribe switch and its folder act at once: no restart between choosing a Scribe and seeing what waits. */
    private syncScribe(): void {
        const key = this.scribeSettingsKey();
        if (key === this.scribeKey) return;
        if (!scribeActive(this.settings)) {
            this.scribeKey = key;
            this.scribe?.stop();
            this.scribe = null;
            this.waitingStore?.request();
            return;
        }
        const created = this.scribe === null;
        this.scribe ??= createScribeRuntime(this);
        this.quietScribeMarkers();
        if (!this.waitingStore) {
            this.waitingStore = startWaitingStore(this);
            this.setUpWaitingStatus();
        } else if (created) this.waitingStore.follow((cb) => this.scribe?.subscribe(cb) ?? (() => undefined));
        if (!this.processSurfaces) {
            this.safeRegisterView(PROCESS_VIEW_TYPE, (leaf) => new ProcessView(leaf, this));
            registerProcessCommands(this);
            this.processSurfaces = true;
        }
        this.scribe?.start();
        // Recorded last, so that a step that failed is tried again at the next save.
        this.scribeKey = key;
    }

    /**
     * Initialize or reinitialize the embedding service based on current settings
     */
    private async initializeEmbeddingService(clearIndex = true, surfaceDenials = true): Promise<boolean> {
        // As initializeLLMService: claim an epoch; a later call that starts while this one waits wins, and this one publishes nothing.
        const myEpoch = ++this.embeddingInitEpoch;
        const superseded = (): boolean => myEpoch !== this.embeddingInitEpoch || this.unloaded;
        // Dispose existing embedding service
        // Detached before the wait, so a call that finishes first cannot have its service cleared by this one afterwards.
        const old = this.embeddingService;
        this.embeddingService = null;
        await old?.dispose();
        // ONE snapshot of the settings this call builds for: the key is resolved for THIS provider and the service is
        // built from the same values, so a change made while it waits is never mixed in. It belongs to the next save.
        const snap = { ...this.settings, providerSettings: { ...this.settings.providerSettings }, featureFlags: { ...this.settings.featureFlags } };
        const built = this.embeddingConfigOf(snap);
        const stale = (): boolean => superseded()
            || JSON.stringify(this.embeddingConfigOf(this.settings)) !== JSON.stringify(built)
            || this.embeddingCredentialOf(null, this.settings) !== this.embeddingCredentialOf(null, snap);

        // Only create if the semantic-search feature is enabled (FT-11/FT-12).
        if (isFeatureEnabled(snap, 'semantic-search')) {
            // Until a service is built and published, the next save tries again, even with unchanged settings.
            this.embeddingRetryPending = true;
            // Resolve API key from SecretStorage with inheritance chain
            const apiKey = await this.resolveEmbeddingApiKey(snap);
            // A different provider, model or endpoint now: abandon without publishing (the save that changed it re-inits).
            if (stale()) return true;
            const { service, unavailableReason } = await createEmbeddingServiceFromSettings(snap, apiKey ?? '', this.embeddingCooldown);
            // Abandoned: a newer call, an unload, or the settings changed meanwhile. The service built for it is not left running.
            if (stale()) {
                await service?.dispose();
                return true;
            }
            this.embeddingService = service;
            // The factory gives this reason for a missing key too, when search on this computer is not turned on.
            this.embeddingKeyMissing = unavailableReason === 'local-onnx-not-consented' && snap.embeddingProvider !== 'local-onnx';

            // This is the settings-change reinit path (vs. plugin-load) — the
            // one place a newly-introduced denial should be surfaced visibly,
            // since it's the direct result of the user's own action.
            // At plugin load nothing is surfaced: the person did not just make this choice.
            if (!surfaceDenials) {
                // no notice
            } else if (!service && unavailableReason === 'local-onnx-not-consented') {
                new Notice(embeddingUnavailableText(this, this.t.messages.localOnnxNotConsented), 12000);
            } else if (!service && unavailableReason === 'local-onnx-load-failed') {
                // audit-caught (M7): this is a DIFFERENT failure than not-consented
                // — the user already granted consent, but the package/model itself
                // failed to load (missing dependency, network failure, corrupt
                // download). Silently reporting "not configured" here would send
                // an already-consented user back to a settings toggle that's
                // already on.
                new Notice(this.t.messages.localOnnxLoadFailed);
            } else if (!service && unavailableReason === 'local-onnx-model-unsupported') {
                // audit-caught (H1/H4/H5/H7/M4): a persisted embeddingModel
                // value outside the 3 reviewed local-onnx models is rejected
                // rather than silently resolved against Hugging Face Hub's
                // mutable `main` branch — this is the visible surfacing of
                // that rejection.
                new Notice(this.t.messages.localOnnxModelUnsupported);
            }

            // Update vector store service with new embedding service
            if (this.vectorStoreService) {
                await this.vectorStoreService.updateEmbeddingService(this.embeddingService, clearIndex);
            }
            if (stale()) return true;
            // A key that arrives later can bring another model than the one that made the index: the index is kept, and the person is told once.
            if (surfaceDenials && this.vectorStoreService?.madeByOtherModel) {
                new Notice(formatGuidance(describeError(this.t, 'search-index-other-model')), 12000);
            }
            // A deliberate no-service state (not consented, no key, unsupported model) is "nothing to build": recorded, no
            // retry, no notice. Only a genuine failure (load failed, factory threw) keeps the retry and is reported.
            if (!service && (unavailableReason === 'local-onnx-load-failed' || unavailableReason === 'creation-failed')) return false;
            this.embeddingCredential = this.embeddingCredentialOf(apiKey, snap);
        }
        // Only a built and published service (or the feature being off) counts, and only the newest.
        if (!superseded()) {
            this.lastEmbeddingConfig = built;
            this.embeddingRetryPending = false;
        }
        return true;
    }

    /** The settings an embedding service is built for, as `settings` has them. */
    private embeddingConfigOf(settings: AIOrganiserPlugin['settings']): AIOrganiserPlugin['lastEmbeddingConfig'] {
        return {
            provider: settings.embeddingProvider,
            model: settings.embeddingModel,
            // FT-11: snapshot the FEATURE state (semantic-search absorbed the legacy
            // enableSemanticSearch master) so a feature toggle is detected as a change.
            enabled: isFeatureEnabled(settings, 'semantic-search'),
            allowLocalOnnx: settings.enableLocalOnnxEmbeddings,
        };
    }

    private embeddingCredentialOf(apiKey: string | null, settings: AIOrganiserPlugin['settings'] = this.settings): string {
        let endpoint: unknown = settings.embeddingProvider === 'ollama' ? settings.localEndpoint : ownSearchAddress(settings, settings.embeddingProvider) ?? '';
        if (settings.embeddingProvider === 'openai' && isAzureMode(settings)) {
            try {
                endpoint = getOpenAIEmbeddingsEndpoint(settings);
            } catch {
                endpoint = '';
            }
        }
        return JSON.stringify([apiKey ?? '', settings.embeddingApiKey ?? '', endpoint]);
    }

    private async currentEmbeddingCredential(): Promise<string> {
        return this.embeddingCredentialOf(await this.resolveEmbeddingApiKey());
    }

    /**
     * Resolve embedding API key via SecretStorage inheritance chain
     */
    private async resolveEmbeddingApiKey(settings: AIOrganiserPlugin['settings'] = this.settings): Promise<string | null> {
        return await getEmbeddingApiKey(this, settings);
    }

    private async getProviderApiKey(type: AdapterType): Promise<string> {
        // SecretStorage first, then the settings. The main key only for the main provider: never one company's key for another.
        return await this.secretStorageService.getProviderKey(type) || resolvePlainTextKey(this.settings, type) || '';
    }

    /**
     * Initialize or reinitialize the NotebookLM source pack service
     */
    /**
     * Route non-markdown attachment vault events (modify/delete/rename) through the single
     * lifecycle coordinator (C16). Plugin-scoped (auto-unregistered on unload). Gated to the
     * document/PDF extensions we index; the registered consumers self-gate on their feature
     * flags. `modify` is per-path debounced (attachments fire bursts of modify events).
     */
    private registerAttachmentEventHandlers(): void {
        const coord = this.attachmentCoordinator;
        if (!coord) return;
        const docExts: readonly string[] = ALL_DOCUMENT_EXTENSIONS;
        const isIndexableAttachment = (f: unknown): f is TFile =>
            f instanceof TFile && f.extension !== 'md' && docExts.includes(f.extension.toLowerCase());

        this.registerEvent(this.app.vault.on('modify', (file) => {
            if (!isIndexableAttachment(file)) return;
            const path = file.path;
            const prev = this.attachmentModifyTimers.get(path);
            if (prev) window.clearTimeout(prev);
            this.attachmentModifyTimers.set(path, window.setTimeout(() => {
                this.attachmentModifyTimers.delete(path);
                void coord.handleChange('modify', path);
            }, 800));
        }));
        this.registerEvent(this.app.vault.on('delete', (file) => {
            if (!isIndexableAttachment(file)) return;
            void coord.handleChange('delete', file.path);
        }));
        this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
            if (!isIndexableAttachment(file)) return;
            void coord.handleChange('rename', file.path, oldPath);
        }));
    }

    /**
     * Lazily initialize the visual-search lane (Phase 6): repository (second index) +
     * pointer queue + index service, registered as a consumer on the Phase-1 lifecycle
     * coordinator (C16) and on host-note events (C24). No-op unless the feature is enabled
     * AND the DP-2 selector reports a ready backend (probe green / BYO key present).
     * Called from onload and again when the feature is enabled at runtime (C23).
     */
    private initVisualLane(): Promise<void> {
        if (this.visualService) return Promise.resolve(); // already up
        if (!isFeatureEnabled(this.settings, 'semantic-search')) return Promise.resolve();
        if (!this.attachmentCoordinator) return Promise.resolve(); // semantic lane failed to init
        return this.visualLaneGuard.init();
    }

    /**
     * One flight of the visual lane (see `VisualLaneGuard`). Everything it creates is local until
     * the final synchronous publish, and every await is followed by an epoch check, so a toggle-off
     * that lands mid-start disposes what was built and publishes nothing.
     */
    private async startVisualLane(flight: LaneFlight): Promise<void> {
        const coordinator = this.attachmentCoordinator;
        if (!coordinator) return;
        // Auto-adopt (2026-06-10): a configured READY backend switches the feature on
        // at startup — providing the dedicated key/deployment IS the consent act.
        // An EXPLICIT disable (flag === false) is respected; only an untouched flag
        // (undefined) auto-adopts. Persisted via saveData (no service-reinit cascade
        // mid-onload).
        // Nothing is read before the person presses Start for the company that would do it.
        const found = await selectVisualBackend(this);
        if (!flight.isCurrent() || found.kind !== 'ready') return;
        const on = isFeatureEnabled(this.settings, 'visual-search');
        if (!on && !shouldAutoEnableVisualSearch(this.settings.featureFlags)) return;
        if (!hasVisualConsent(this.settings, found.cfg)) {
            this.app.workspace.onLayoutReady(() => { void offerVisualStart(this); });
            return;
        }
        if (!on) {
            this.settings.featureFlags['visual-search'] = true;
            await saveSettingsData(this, this.settings);
        }
        const live = (): boolean => flight.isCurrent() && isFeatureEnabled(this.settings, 'visual-search');
        const sel = await selectVisualBackend(this);
        if (!live()) return;
        if (sel.kind === 'ready' && !hasVisualConsent(this.settings, sel.cfg)) return;
        if (sel.kind !== 'ready') {
            logger.debug('Search', `Visual lane not started: ${sel.kind === 'probe-needed' ? 'probe pending' : sel.reason}`);
            return;
        }
        const identity = { modelId: sel.cfg.modelId, backend: sel.cfg.backend, dim: sel.cfg.dim };

        // Separate cooldown bucket for the visual deployment (C2/M5 — a Cohere 429
        // must never pause TEXT indexing, and vice versa).
        const cooldown = new EmbeddingCooldown();
        const pool = new PdfHandlePool({
            loadPdfJs: () => loadPdfJs(),
            readBinary: (f) => this.app.vault.readBinary(f),
            createCanvas: (w, h) => {
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const context = canvas.getContext('2d');
                return context ? { canvas, context } : null;
            },
        });
        flight.own(() => pool.disposeAll());
        const provider = createVisualEmbedderProvider(this);
        flight.own(() => provider.dispose());
        const backend = createVisualEmbedBackend({
            app: this.app,
            pool,
            provider,
            visualCooldown: cooldown,
            mayRead: (task) => !this.settings.visualSearchPaused
                && !isKeptOutOfSearch(this.settings, task.hostNotePath) && !isKeptOutOfSearch(this.settings, task.pdfPath),
        });
        const queue = new GenericEmbeddingQueue<VisualPageTask>({
            getBackend: () => backend,
            foregroundGate: this.foregroundGate,
            cooldown,
        });
        flight.own(() => queue.dispose());
        const repository = new VisualIndexRepository(this.app, identity);
        flight.own(() => repository.dispose());
        const loaded = await repository.load();
        if (!live()) return;
        if (!loaded.ok) logger.warn('Search', `Visual index load failed: ${loaded.error}`);

        // Build the rest locally, then publish: synchronous from here, so no teardown can interleave.
        const service = new VisualIndexService({
            app: this.app,
            repository,
            queue,
            pool,
            isEnabled: () => isFeatureEnabled(this.settings, 'visual-search'),
            getIdentity: () => identity,
            getMaxPagesPerAttachment: () => this.settings.maxVisualPagesPerAttachment,
            isKeptOut: (path) => isKeptOutOfSearch(this.settings, path),
            isPaused: () => this.settings.visualSearchPaused,
        });
        // Phase 7: the query side — RAG construction sites read `plugin.visualRetrieval`.
        const retrieval = new VisualRetrievalService({
            getRepository: () => this.visualRepository,
            getEmbedder: () => provider.getEmbedder(),
            isEnabled: () => isFeatureEnabled(this.settings, 'visual-search'),
        });
        this.visualCooldown = cooldown;
        this.visualPool = pool;
        this.visualEmbedderProvider = provider;
        this.visualQueue = queue;
        this.visualRepository = repository;
        this.visualIndexNeedsRebuild = repository.needsRebuild;
        this.visualService = service;
        this.visualRetrieval = retrieval;
        try {
            coordinator.register(service);
            this.registerVisualNoteEventHandlers();
        } catch (e) {
            // Undo what was published; the guard disposes the resources this flight owns.
            this.unpublishVisualLane();
            throw e;
        }
        flight.markPublished();

        // C23 backfill: make pre-existing linked PDFs retrievable without an edit
        // event. Cheap on re-runs (the C9 cache skips unchanged PDFs); paced by the
        // cap-1 queue, which yields to foreground work.
        // An index of another company or size cannot be used; the person has just said yes to reading with this one.
        if (this.visualIndexNeedsRebuild) {
            const rebuilt = await repository.confirmRebuild(identity);
            if (!live()) return;
            if (rebuilt.ok) this.visualIndexNeedsRebuild = false;
        }
        // Not at once: during the start of Obsidian the files and links are not known yet, and nothing would be found.
        if (!this.visualIndexNeedsRebuild && !this.settings.visualSearchPaused) {
            backfillWhenLinked(this.app, service, (ref) => this.registerEvent(ref),
                () => this.visualService === service && !this.settings.visualSearchPaused);
        }
        logger.debug('Search', `Visual search lane initialized (${identity.backend}/${identity.modelId}/${identity.dim})`);
    }

    /**
     * Tear the visual lane down. `purge=true` (feature disable, C14) deletes the WHOLE
     * visual namespace; `purge=false` (plugin unload) saves and releases. CA3: the
     * consumer is unregistered from the coordinator BEFORE anything is disposed, so
     * post-teardown vault events can't dispatch into a dead service.
     */
    /** Stop the running lane, keep what it has read, and start it again as things are set now. */
    public restartVisualLane(): Promise<void> {
        // One after another: a second restart must not load the index while the first still saves it.
        this.visualRestart = this.visualRestart.catch(() => {}).then(() => this.restartVisualLaneNow());
        return this.visualRestart;
    }

    private visualRestart: Promise<void> = Promise.resolve();

    private async restartVisualLaneNow(): Promise<void> {
        this.visualLaneGuard.teardown();
        const owned = this.unpublishVisualLane();
        owned.queue?.dispose();
        owned.pool?.disposeAll();
        owned.provider?.dispose();
        await owned.repo?.dispose();
        if (isFeatureEnabled(this.settings, 'visual-search')) await this.initVisualLane();
    }

    private teardownVisualLane(purge: boolean): void {
        // Unload is terminal; a feature disable only invalidates the running flight.
        if (purge) this.visualLaneGuard.teardown(); else this.visualLaneGuard.stop();
        const owned = this.unpublishVisualLane();
        owned.queue?.dispose();
        owned.pool?.disposeAll();
        owned.provider?.dispose();
        if (owned.repo) void (purge ? owned.repo.deleteAll() : owned.repo.dispose());
    }

    /**
     * Detach the published lane from the plugin and hand back what it owned. The consumer is
     * unregistered BEFORE anything is disposed (CA3), so no vault event reaches a dead service.
     */
    private unpublishVisualLane() {
        if (this.visualService && this.attachmentCoordinator) {
            this.attachmentCoordinator.unregister(this.visualService);
        }
        this.visualService?.cancelBackfill();
        const [changed, ...fileRefs] = this.visualNoteEventRefs;
        if (changed) this.app.metadataCache.offref(changed);
        for (const ref of fileRefs) this.app.vault.offref(ref);
        this.visualNoteEventRefs = [];
        for (const timer of this.visualNoteModifyTimers.values()) window.clearTimeout(timer);
        this.visualNoteModifyTimers.clear();
        const owned = {
            queue: this.visualQueue,
            pool: this.visualPool,
            provider: this.visualEmbedderProvider,
            repo: this.visualRepository,
        };
        this.visualQueue = null;
        this.visualPool = null;
        this.visualEmbedderProvider = null;
        this.visualCooldown = null;
        this.visualRepository = null;
        this.visualService = null;
        this.visualRetrieval = null;
        this.visualIndexNeedsRebuild = false;
        return owned;
    }

    /**
     * C24 — the visual store is keyed by HOST note, so it must react to `.md` events too:
     * delete → purge, rename → rekey, modify → reconcile the note's embedded-PDF set
     * (de-linked PDFs lose their vectors; newly-linked ones index). Refs are kept for
     * early teardown (feature disable) AND registered for unload safety.
     */
    private registerVisualNoteEventHandlers(): void {
        const isNote = (f: unknown): f is TFile => f instanceof TFile && f.extension === 'md';

        // Told after the note is read, for a new note (one that sync brings) as for a changed one.
        const modifyRef = this.app.metadataCache.on('changed', (file) => {
            if (!isNote(file)) return;
            const path = file.path;
            const prev = this.visualNoteModifyTimers.get(path);
            if (prev) window.clearTimeout(prev);
            this.visualNoteModifyTimers.set(path, window.setTimeout(() => {
                this.visualNoteModifyTimers.delete(path);
                void this.visualService?.noteModified(path);
            }, 1500));
        });
        const deleteRef = this.app.vault.on('delete', (file) => {
            if (!isNote(file)) return;
            void this.visualService?.noteDeleted(file.path);
        });
        const renameRef = this.app.vault.on('rename', (file, oldPath) => {
            if (!isNote(file)) return;
            void this.visualService?.noteRenamed(oldPath, file.path);
        });
        this.visualNoteEventRefs = [modifyRef, deleteRef, renameRef];
        for (const ref of this.visualNoteEventRefs) this.registerEvent(ref);
    }

    private initializeSourcePackService(): void {
        const pdfConfig = {
            ...DEFAULT_PDF_CONFIG,
            pageSize: this.settings.notebooklmPdfPageSize,
            fontName: this.settings.notebooklmPdfFontName,
            fontSize: this.settings.notebooklmPdfFontSize,
            includeFrontmatter: this.settings.notebooklmIncludeFrontmatter,
            includeTitle: this.settings.notebooklmIncludeTitle
        };

        const config: SourcePackConfig = {
            selectionTag: this.settings.notebooklmSelectionTag,
            exportFolder: getNotebookLMExportFullPath(this.settings),
            postExportTagAction: this.settings.notebooklmPostExportTagAction,
            exportFormat: this.settings.notebooklmExportFormat,
            pdf: pdfConfig
        };

        this.sourcePackService = new SourcePackService(this.app, config);
        this.sourcePackService.initialize().catch(error => {
            logger.error('Core', 'Failed to initialize NotebookLM source pack service', error);
        });
    }

    private getProviderModel(type: AdapterType): string {
        const { providerSettings, cloudServiceType, cloudModel } = this.settings;
        // The main model belongs to the main company: it is never sent to another one.
        return providerSettings?.[type]?.model || (type === cloudServiceType && cloudModel) || PROVIDER_DEFAULT_MODEL[type];
    }

    /**
     * Resolve a provider's request endpoint. Delegates Azure to the single
     * Azure-aware SSOT `resolveEndpoint` (apiKeyHelpers) so EVERY endpoint path
     * — main service, mobile fallback, specialists — funnels Azure through one
     * place. Azure's `PROVIDER_ENDPOINT` entries are `''` (the URL lives in the
     * azure* settings), so any path that reads `cloudEndpoint`/`PROVIDER_ENDPOINT`
     * directly for an Azure provider would get an empty endpoint — this method is
     * the guard against that whole class of bug.
     */
    private getProviderEndpoint(type: AdapterType): string {
        if (type === 'openai-compatible') {
            return this.settings.cloudEndpoint || 'http://your-api-endpoint/v1/chat/completions';
        }
        if (type.startsWith('azure')) {
            return resolveEndpoint(type, this);
        }
        if (type === this.settings.cloudServiceType && this.settings.cloudEndpoint) {
            return this.settings.cloudEndpoint;
        }
        const endpointMap = cloudEndpoints as Record<string, string>;
        return endpointMap[type] || this.settings.cloudEndpoint;
    }

    private async initializeLLMService(): Promise<void> {
        // H5: claim an epoch up front. If a later init starts while this one is
        // awaiting (secret lookups, profile resolution), the stale call bails
        // before mutating `llmService`/`providerProfile` so the latest wins.
        const myEpoch = ++this.llmInitEpoch;
        await this.llmService?.dispose();
        // Invalidate the cached triage service — provider/key/endpoint/fast-model
        // may all have changed; it is rebuilt lazily on the next tagging call.
        await this.disposeAzureTriageService();

        let serviceType = this.settings.serviceType;
        let localEndpoint = this.settings.localEndpoint;
        let localModel = this.settings.localModel;
        let cloudType = this.settings.cloudServiceType;
        let cloudEndpoint = this.settings.cloudEndpoint;
        let cloudModel = this.settings.cloudModel;
        // Read with the provider it belongs to: a change made during the lookup below must not pair it with another one.
        const plainMainKey = this.settings.cloudApiKey;

        // Defense-in-depth: detect stale cloudEndpoint carried over from a
        // previous provider (can happen via settings migrations, hand-edited
        // data.json, or bugs that update cloudServiceType without also
        // updating cloudEndpoint). If the stored endpoint matches any other
        // provider's default, replace it with the current provider's default.
        // Custom endpoints (that don't match any known default) are left
        // alone — they're opt-in configuration users rely on.
        cloudEndpoint = reconcileCloudEndpoint(cloudType, cloudEndpoint);

        // Get API key from SecretStorage first, fallback to settings
        let cloudApiKey = await this.secretStorageService.getProviderKey(cloudType) ||
                          plainMainKey;

        // Azure providers are plain HTTPS (via requestUrl) — they work identically
        // on mobile, so there is NO mobile fallback in Azure mode: the main Azure
        // provider config is used as-is. Falling back to a non-Azure provider on
        // mobile would need a personal key and break the Azure-only constraint.
        if (Platform.isMobile && !isAzureMode(this.settings)) {
            const fallbackProvider = this.settings.mobileFallbackProvider || this.settings.cloudServiceType;
            // A phone does with the small Claude; every other company has one standard model for all jobs.
            const fallbackModel = fallbackProvider === 'claude' ? DEFAULT_SETTINGS.mobileFallbackModel : this.getProviderModel(fallbackProvider);

            if (this.settings.mobileProviderMode === 'cloud-only') {
                serviceType = 'cloud';
                cloudType = fallbackProvider;
                cloudModel = fallbackModel;
                cloudEndpoint = this.getProviderEndpoint(fallbackProvider);
                cloudApiKey = await this.getProviderApiKey(fallbackProvider);
            } else if (this.settings.mobileProviderMode === 'custom') {
                serviceType = 'local';
                localEndpoint = this.settings.mobileCustomEndpoint || this.settings.localEndpoint;
                // The standard is a name of Claude, which an own server does not have.
                localModel = (this.settings.mobileFallbackModel !== DEFAULT_SETTINGS.mobileFallbackModel && this.settings.mobileFallbackModel) || this.settings.localModel;
            } else if (this.settings.serviceType === 'local' && isLikelyLocalEndpoint(this.settings.localEndpoint)) {
                serviceType = 'cloud';
                cloudType = fallbackProvider;
                cloudModel = fallbackModel;
                cloudEndpoint = this.getProviderEndpoint(fallbackProvider);
                cloudApiKey = await this.getProviderApiKey(fallbackProvider);
            }
        }

        // Azure: the main LLM endpoint lives in the azure* settings, NOT `cloudEndpoint`
        // (which is '' for Azure). Resolve it via the single `getProviderEndpoint`
        // accessor (→ `resolveEndpoint` SSOT) + the shared Foundry key. Without this the
        // main service (chat, presentations, tagging, summarize, …) gets an empty
        // endpoint → "API endpoint is not configured". The mobile block above is gated
        // on `!isAzureMode`, so it never touches these values.
        if (serviceType === 'cloud' && isAzureMode(this.settings)) {
            cloudEndpoint = this.getProviderEndpoint(cloudType);
            // D2: NO `|| cloudApiKey` fallback — an Azure provider must never
            // silently borrow the user's personal Claude/OpenAI key. A missing
            // Azure key yields the fail-closed NullLLMService below.
            cloudApiKey = (await getAzureApiKey(this, cloudType as 'azure-claude' | 'azure-openai')) || '';
        }

        // D1: resolve the validated provider profile (SSOT) and cache it for the
        // badge + per-call attribution. Recomputed on every init (saveSettings).
        const profile = await resolveProviderProfile(this);

        // H5: a newer init superseded us while awaiting — abandon this result.
        if (myEpoch !== this.llmInitEpoch || this.unloaded) return;
        this.providerProfile = profile;

        // Azure rate-limit pacing: push the current cap/RPM into the shared pacer
        // policy (set once here; runs on load + every saveSettings re-init).
        setAzurePacerPolicy({
            maxConcurrent: FIXED.azureConcurrentRequests,
            maxRpm: this.settings.azureMaxRpm,
        });
        // Per-deployment RPM overrides (Phase 2): applied after the global policy so
        // each override survives a global change. Live-updates running pacers (M3).
        setDeploymentRpm(this.settings.azurePerDeploymentRpm);

        // D2: fail closed. A misconfigured Azure setup gets a NullLLMService —
        // no network path can fire — plus one actionable Notice per misconfig
        // episode (re-armed once the profile becomes valid again).
        if (profile.mode === 'azure' && !profile.valid) {
            this.llmService = new NullLLMService(profile.error ?? this.t.llmGateway.azureNotConfiguredNotice);
            if (!this.azureMisconfigNoticeShown) {
                new Notice(this.t.llmGateway.azureNotConfiguredNotice, 8000);
                this.azureMisconfigNoticeShown = true;
            }
        } else {
            this.azureMisconfigNoticeShown = false;
            this.llmService = serviceType === 'local'
                ? new LocalLLMService({
                    endpoint: localEndpoint,
                    modelName: localModel,
                    language: this.settings.language
                }, this.app)
                : new CloudLLMService({
                    endpoint: cloudEndpoint,
                    apiKey: cloudApiKey,
                    modelName: cloudModel,
                    type: cloudType,
                    language: this.settings.language,
                    thinkingMode: this.settings.claudeThinkingMode,
                    capabilityModel: cloudType === 'azure-claude' ? this.settings.azureClaudeModel : undefined,
                    azureClaudeAuthHeader: this.settings.azureClaudeViaOpenAIGateway ? 'api-key' : 'bearer'
                }, this.app);
        }

        this.llmService.setDebugMode(this.settings.debugMode);
        this.llmService.setSummarizeTimeout(this.settings.summarizeTimeoutSeconds);
        // D5: wire the logical-call counter. Only CloudLLMService emits onCall.
        if (this.llmService instanceof CloudLLMService) {
            this.llmService.setOnCall(() => { this.llmCallCounter++; });
        }
        setGlobalDebugMode(this.settings.debugMode);
        logger.setDebugMode(this.settings.debugMode);

        // Notify subscribers (badge) that the profile may have changed.
        this.fireProfileChange();
    }

    /**
     * The LLM service for high-volume TAGGING. In Azure mode with a configured
     * surface-matched fast deployment (Phase 3), returns a dedicated triage
     * `CloudLLMService` bound to that deployment (cheap/fast, works in both
     * routing modes — see `azureTriageRouting`). Otherwise falls back to the
     * main `llmService` (no regression for non-Azure / unset).
     *
     * The triage service is built lazily, cached, and rebuilt when the resolved
     * route changes; it is disposed on re-init + unload.
     */
    private async getTaggingService(): Promise<SummarizableLLMService> {
        const epoch = this.azureTriageEpoch;
        const route = resolveAzureTriageRoute(this.settings);
        if (!route) {
            this.retireAzureTriageService();
            return this.llmService;
        }

        // The Azure key is never embedded in the route (secret-free resolver) —
        // resolve it here. A missing key means the main path is already fail-
        // closed (NullLLMService), so just fall back rather than build a broken
        // triage service.
        const apiKey = (await getAzureApiKey(this, route.type)) || '';
        // Unloaded while we were waiting: publish nothing new.
        if (this.unloaded) return this.llmService;
        // The settings changed while the key was read: this route is the old one, so start again with the new settings.
        const current = resolveAzureTriageRoute(this.settings);
        if (epoch !== this.azureTriageEpoch || !current || triageRouteKey(current) !== triageRouteKey(route)) return this.getTaggingService();
        // From here to the end nothing waits, so two callers cannot build over each other.
        if (!apiKey) {
            this.retireAzureTriageService();
            return this.llmService;
        }

        const identity: TriageServiceIdentity = { route: triageRouteKey(route), apiKey };
        if (this.azureTriageService && isSameTriageIdentity(this.azureTriageIdentity, identity)) {
            return this.azureTriageService;
        }

        this.retireAzureTriageService();
        const svc = new CloudLLMService({
            endpoint: route.endpoint,
            apiKey,
            modelName: route.modelName,
            type: route.type,
            language: this.settings.language,
            thinkingMode: this.settings.claudeThinkingMode,
            azureClaudeAuthHeader: this.settings.azureClaudeViaOpenAIGateway ? 'api-key' : 'bearer'
        }, this.app);
        svc.setDebugMode(this.settings.debugMode);
        svc.setSummarizeTimeout(this.settings.summarizeTimeoutSeconds);
        svc.setOnCall(() => { this.llmCallCounter++; });
        this.azureTriageService = svc;
        this.azureTriageIdentity = identity;
        return svc;
    }

    /** Clear the cached service at once and let it close on its own; a failure to close is not the caller's problem. */
    private retireAzureTriageService(): void {
        const svc = this.azureTriageService;
        this.azureTriageService = null;
        this.azureTriageIdentity = null;
        void svc?.dispose().catch((e: unknown) => logger.warn('Core', 'The tagging service did not close cleanly', e));
    }

    /** Dispose + clear the cached Azure triage service (re-init + unload); a lookup under way starts again. */
    private async disposeAzureTriageService(): Promise<void> {
        this.azureTriageEpoch++;
        const svc = this.azureTriageService;
        this.azureTriageService = null;
        this.azureTriageIdentity = null;
        await svc?.dispose();
    }

    /**
     * Run a user-initiated LLM op while the foreground gate is held (D3) so
     * background indexing yields. Leak-safe (the gate releases in finally).
     */
    public withForeground<T>(fn: () => Promise<T>): Promise<T> {
        return this.foregroundGate.withForeground(fn);
    }

    /**
     * Subscribe to provider-profile changes (badge re-render). Returns an
     * unsubscribe fn. Fired after each `initializeLLMService` recompute (R2-M4).
     */
    public onProfileChange(listener: () => void): () => void {
        this.profileChangeListeners.add(listener);
        return () => this.profileChangeListeners.delete(listener);
    }

    private fireProfileChange(): void {
        for (const listener of this.profileChangeListeners) {
            try {
                listener();
            } catch (e) {
                logger.warn('Core', 'profile-change listener threw', e);
            }
        }
    }

    public async onload(): Promise<void> {
        await this.loadSettings();
        // Before anything can change a company: from now on it is known whose keys these are.
        this.register(listenToAi((use, failure) => {
            this.aiHeard.note(use, failure).catch((e: unknown) => logger.warn('AI', 'What an AI answered could not be noted', e));
        }));
        await labelKeys(this).catch((e: unknown) => logger.warn('Core', 'The company of a key could not be stored', e));
        this.registerEvent(this.app.workspace.on('quit', (tasks) => { tasks.add(async () => { await this.vectorStoreService?.saveIndex(); }); }));
        this.consentWatch = createConsentStaleWatch(() => this.settings, () => showGuidance(this, 'plaud-process-consent-stale'));
        // Protected folders apply from the first moment settings exist, before any service starts.
        setActiveProtection(() => this.settings);
        useOwnAddresses(() => this.settings);
        // Watch the link index from the first moment: destructive and protection-sensitive checks
        // (audio cleanup, Drive offload, protected-referrer guard) only trust an index they have seen complete.
        trackMetadataIndex(this);
        await this.initializeLLMService();

        // Initialize configuration service with full path (pluginFolder/configFolderPath)
        const configFullPath = getConfigFolderFullPath(this.settings);
        this.configService.setConfigFolder(configFullPath);

        // Once the workspace is ready: before that the vault may not be indexed, and an existing
        // config file looks missing.
        this.app.workspace.onLayoutReady(() => {
            void this.prepareConfigFiles().catch((e) => logger.warn('Config', `Config files not prepared: ${String(e)}`));
        });

        // Initialize busy indicator status bar (desktop only)
        if (!Platform.isMobile) {
            this.busyStatusBarEl = this.addStatusBarItem();
            this.busyStatusBarEl.addClass('ai-organiser-busy-indicator');
        }

        // Initialize NotebookLM selection counter status bar (desktop only)
        if (!Platform.isMobile) {
            this.notebookLMStatusBarEl = this.addStatusBarItem();
            this.notebookLMStatusBarEl.addClass('ai-organiser-notebooklm-status');
            this.notebookLMStatusBarEl.hide();
            this.notebookLMStatusBarEl.addEventListener('click', () => {
                (this.app as App & { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById('ai-organiser:notebooklm-export');
            });

            // Debounced metadata listener to update count
            let notebookLMUpdateTimer: number | null = null;
            this.registerEvent(
                this.app.metadataCache.on('changed', () => {
                    if (notebookLMUpdateTimer) window.clearTimeout(notebookLMUpdateTimer);
                    notebookLMUpdateTimer = window.setTimeout(() => this.updateNotebookLMStatus(), 500);
                })
            );

            // Initial count on load
            this.updateNotebookLMStatus();
        }

        // Construct the plugin-scoped embedding queue ONCE (D0/D4.4) — it reaches
        // the CURRENT embedding service indirectly so a settings swap never leaves
        // it holding a stale instance. Disposed only in onunload.
        this.embeddingQueue = new EmbeddingQueue({
            getEmbeddingService: () => this.embeddingService,
            foregroundGate: this.foregroundGate,
            cooldown: this.embeddingCooldown,
        });

        // Initialize vector store for semantic search (gated on the feature — FT-12;
        // semantic-search absorbed the legacy enableSemanticSearch master switch).
        if (isFeatureEnabled(this.settings, 'semantic-search')) {
            try {
                // The one embedding lifecycle (creation, epoch checks, publication, credential tracking), without the
                // denial notices a settings change shows. No vector store exists yet, so it has none to update.
                await this.initializeEmbeddingService(false, false);
                // An unload, or the feature turned off meanwhile, wins: nothing more is built for it.
                if (this.unloaded) return;
                // Turned off meanwhile: no vector store is built for it (the service was already disposed).
                if (isFeatureEnabled(this.settings, 'semantic-search')) {
                    // Create vector store service
                    this.vectorStoreService = new VectorStoreService(
                        this.app,
                        this.settings,
                        this.embeddingService,
                        this.embeddingQueue
                    );
                    this.vectorStore = await this.vectorStoreService.createVectorStore();

                    // Register file event handlers for auto-indexing
                    if (this.settings.autoIndexNewNotes) {
                        this.vectorStoreService.registerFileEventHandlers();
                    }

                    // Attachment lifecycle (C16): the single attachment-event ingress. The text
                    // consumer self-gates on `indexAttachmentText`; Phase 6 registers the visual
                    // consumer on the SAME coordinator. Created whenever semantic-search is on so
                    // attachment events reach whichever lanes are enabled.
                    this.attachmentCoordinator = new AttachmentLifecycleCoordinator(
                        () => this.vectorStoreService?.getLinkSource() ?? { resolvedLinks: {}, unresolvedLinks: {} },
                    );
                    this.attachmentCoordinator.register(this.vectorStoreService);
                    this.registerAttachmentEventHandlers();

                    // Visual-search lane (Phase 6): second consumer on the SAME coordinator
                    // (C16); self-gates on the visual-search flag + a ready backend (DP-2).
                    await this.initVisualLane();

                    if (this.embeddingService) {
                        logger.debug('Core', `Semantic search initialized with ${this.settings.embeddingProvider}/${this.settings.embeddingModel}`);
                    } else {
                        logger.debug('Core', 'Vector store initialized without embedding service - configure API key in settings');
                    }
                }
            } catch (error) {
                logger.error('Core', 'Failed to initialize vector store', error);
                new Notice('Failed to initialize semantic search: ' + (error instanceof Error ? error.message : String(error)), 5000);
            }
        }

        // Initialize NotebookLM source pack service
        this.initializeSourcePackService();

        // §4.4.2 Mermaid diagram staleness notification (opt-in; gated on mermaid-chat)
        if (this.settings.mermaidChatStalenessNotice && isFeatureEnabled(this.settings, 'mermaid-chat')) {
            this.registerEvent(
                this.app.metadataCache.on('changed', debounce((file: TFile) => {
                    void this.checkDiagramStaleness(file);
                }, 5000))
            );
        }

        // §4.4.3 Mermaid staleness gutter (opt-in, desktop only; gated on mermaid-chat — FT-12)
        if (this.settings.mermaidChatStalenessGutter && !Platform.isMobile && isFeatureEnabled(this.settings, 'mermaid-chat')) {
            this.registerEditorExtension([mermaidStalenessGutterExtension(this)]);
        }

        this.eventHandlers.registerEventHandlers();
        this.textMarks.watch(this);
        this.app.workspace.onLayoutReady(() => { void this.aiFacts.refresh(); });
        // The live pack (desktop only), before the commands and settings that use it: pending stubs are finished even with AI
        // workspaces off; refreshes run only while it is on.
        this.livePacks = createLivePackRuntime(this);
        this.app.workspace.onLayoutReady(() => this.livePacks?.start());
        this.claudeImport = createClaudeImportRuntime(this);
        this.app.workspace.onLayoutReady(() => this.claudeImport?.start());
        if (plaudImportActive(this.settings)) this.meetingActions = new MeetingActionsService(this);
        this.plaudImport = createPlaudRuntime(this);
        this.scribe = createScribeRuntime(this);
        this.scribeKey = this.scribeSettingsKey();
        this.quietScribeMarkers();
        this.app.workspace.onLayoutReady(() => this.scribe?.start());
        this.laterReturn = new LaterReturnJob(this);
        this.laterReturn.setResync(() => this.syncedLater.apply(async () => migrateOldSettings(await this.loadData())));
        this.app.workspace.onLayoutReady(() => this.laterReturn?.start());
        registerNoteLinkHandler(this);
        registerNamesLinkHandler(this);
        registerFollowRenames(this);
        registerRenameLog(this);
        this.waitingStore = startWaitingStore(this);
        this.setUpWaitingStatus();
        this.registerMarkdownPostProcessor(meetingFieldsPostProcessor);
        const actionMarks = new ActionMarks({
            load: (path, text) => this.meetingActions?.marksFor(path, text) ?? Promise.resolve(null),
            changed: () => refreshActionButtons(this.app),
            shown: () => new Set(this.app.workspace.getLeavesOfType('markdown').flatMap((l) => (l.view instanceof MarkdownView && l.view.file ? [l.view.file.path] : []))),
        });
        this.meetingActions?.onChange(() => actionMarks.invalidate());
        // Decisions made on another device arrive as files, with no signal of their own
        this.registerEvent(this.app.workspace.on('file-open', () => actionMarks.invalidate()));
        const arrived = (file: { path: string }): void => { if (file.path.includes(`/${DECISIONS_SUBFOLDER}/`)) actionMarks.invalidate(); };
        this.registerEvent(this.app.vault.on('create', arrived));
        this.registerEvent(this.app.vault.on('modify', arrived));
        this.registerEvent(this.app.metadataCache.on('changed', (file) => actionMarks.retry(file.path)));
        const actionsButton: ActionsButtonDeps = {
            marks: { cache: actionMarks, words: () => markWords(this.t) },
            active: () => plaudImportActive(this.settings) && this.meetingActions !== null,
            label: () => this.t.meetingPipeline.reviewButton,
            open: (path) => { void import('./commands/plaudImportCommands').then((m) => m.reviewMeetingActions(this, path)).catch((e: unknown) => this.menuDeps().onError(e)); },
            // Filing off: no second button, nothing else changes.
            file: { active: (path: string) => noteFilingOn(this.settings) && inInboxFolder(this, path), label: () => this.t.filing.fileButton, open: (path: string) => openFileNote(this, path) },
        };
        this.registerMarkdownPostProcessor(meetingActionsButtonPostProcessor(actionsButton));
        this.registerEditorExtension([meetingActionsButtonExtension(actionsButton)]);
        new MeetingFilesLine(this).register();
        // Registered after the files line: in Reading view the last one inserted stands first, right under the title
        registerNamesMissingLine(this);
        this.registerEditorExtension([meetingLivePreviewExtension()]);
        // "Last met" at the top of a person's note: drawn, never written. Nothing is drawn with the switch off or without a people folder.
        let blockWatched = false;
        const meetingsBlock: MeetingsBlockDeps = {
            isPerson: (path) => raiseAvailable(this.settings) && isInsideOrEqual(normalisePath(path), normalisePath(this.settings.peopleNotesFolder.trim())) && path.toLowerCase().endsWith('.md'),
            meetings: (path) => {
                if (!blockWatched) { blockWatched = true; this.register(onMeetingsChanged(this, () => refreshMeetingBlocks(this.app, meetingsBlock))); }
                return meetingsOf(this, path);
            },
            today: () => dayString(new Date()),
            describe: (day) => describeShortDay(day, Date.now()),
            open: (path) => { void this.app.workspace.openLinkText(path, ''); },
            text: { lastMet: this.t.rhythm.lastMetLine, all: this.t.rhythm.lastMetAll, more: this.t.rhythm.lastMetMore },
        };
        // "Open from last time" at the top of a meeting note: drawn, never written, and only while the weekly rhythm is on.
        const openFolds = new Set<string>();
        const openPoints: OpenPointsBlockDeps = {
            active: () => weeklyRhythmOn(this.settings),
            mount: (host, path, drawn) => mountLastTime(host, this, path, { folds: openFolds, ...(drawn ? { drawn } : {}) }),
        };
        this.refreshPersonBlocks = () => {
            refreshMeetingBlocks(this.app, meetingsBlock);
            refreshOpenPoints(this.app, openPoints, (path) => seriesNoteAt(this, path) !== null);
        };
        new ProjectStatusButtons({ app: this.app, t: () => this.t }).register(this);
        this.registerMarkdownPostProcessor(openPointsPostProcessor(openPoints));
        this.registerEditorExtension([openPointsExtension(openPoints)]);
        this.registerMarkdownPostProcessor(personMeetingsPostProcessor(meetingsBlock));
        this.registerEditorExtension([personMeetingsExtension(meetingsBlock)]);
        this.app.workspace.onLayoutReady(() => { this.plaudImport?.start(); void this.meetingActions?.shareAtStart(); });
        // People files that an older version put in the agent index leave it, whatever is switched on now.
        // Once the note index of Obsidian is complete, because the index is made from it.
        let peopleChecked = false;
        this.registerEvent(this.app.metadataCache.on('resolved', () => { if (!peopleChecked) { peopleChecked = true; void dropPeopleFromAgentIndex(this); } }));
        this.setUpPlaudCheck();
        this.settingTab = new AIOrganiserSettingTab(this.app, this);
        this.addSettingTab(this.settingTab);
        registerCommands(this);
        registerProtectedFolders(this);
        this.startNewsletterScheduler();
        // Vault upkeep starts once the workspace is ready, so an overdue run never slows start-up.
        this.app.workspace.onLayoutReady(() => { this.syncUpkeep(); this.syncConnectorScope(); });
        this.setUpCatchUp();

        // Augment native <audio> embeds (e.g. newsletter daily-brief WAVs) with
        // a small playback-speed toolbar (0.75×…2×). Obsidian's default
        // controls expose no speed UI despite the browser supporting it.
        // The `onListened` callback is attached ONLY when story memory is on —
        // the setting means "collect and use no memory", not "hide it from the
        // prompt", so a disabled feature must record no consumption signal at all.
        //
        // The async boundary is explicit here: the component's callback is
        // synchronous by contract, and this adapter owns the promise. An
        // unhandled rejection inside a media event listener is invisible to the
        // user, so the catch is mandatory rather than defensive decoration.
        this.registerMarkdownPostProcessor((el, ctx) => {
            const memoryOn = isStoryMemoryEnabled(this.settings);
            // The catch-up signal does NOT depend on story memory: the durable ack is the authority
            // on what was heard, and the watermark side is applied only when memory is on.
            const catchUpOn = isCatchUpEnabled(this.settings);
            const onListened = memoryOn || catchUpOn
                ? (audioSrc: string) => {
                    if (memoryOn) {
                        void new NewsletterService(this)
                            .markBriefAudioConsumed({ sourcePath: ctx.sourcePath, audioSrc })
                            .then((r) => {
                                if (!r.ok) logger.warn('Newsletter', `Consumption signal failed: ${r.error}`);
                            })
                            .catch((e) => logger.warn('Newsletter', 'Consumption signal threw', e));
                    }
                    if (catchUpOn) {
                        void markCatchUpAudioPlayed({ app: this.app, plugin: this, settings: this.settings }, { sourcePath: ctx.sourcePath, audioSrc })
                            .then((r) => {
                                if (!r.ok) logger.warn('Newsletter', `Catch-up listen signal failed: ${r.error}`);
                                else if (r.value) this.refreshCatchUpStatus();
                            })
                            .catch((e) => logger.warn('Newsletter', 'Catch-up listen signal threw', e));
                    }
                }
                : undefined;
            // Bound whenever catch-up exists; the tracker decides per event whether anything is stored, so with the
            // default setting it returns before touching storage and a player rendered earlier needs no re-binding.
            const onPlayback = catchUpOn
                ? (audioSrc: string, state: 'playing' | 'paused' | 'ended') => { this.catchUpPlayback?.record({ sourcePath: ctx.sourcePath, audioSrc }, state); }
                : undefined;
            const dispose = enhanceAudioPlayersIn(el, { onListened, onPlayback, defaultSpeed: this.settings.audioDefaultPlaybackSpeed });
            this.register(dispose);
            // The Reading-view read detector: one gated call, mode read at every render, render-scoped teardown.
            // Loaded on demand: it is only needed in this one mode, and nothing is imported when the mode is off.
            if (isReadThroughEnabled(this.settings)) {
                const generationAtRender = currentReadGeneration();
                void import('./ui/components/briefReadObserver').then(({ attachBriefReadObserver }) => {
                    // Unload, a mode change or a purge happened while the module was loading: do not install.
                    if (currentReadGeneration() !== generationAtRender) return;
                    attachBriefReadObserver(el, ctx, {
                    app: this.app,
                    enabled: () => isReadThroughEnabled(this.settings),
                    outputRoot: () => getNewsletterOutputFullPath(this.settings),
                    digestDate: digestBucketForPath,
                    commit: (observation, generation) => new NewsletterService(this).markBriefRead(observation, 'read-through', generation),
                    generation: currentReadGeneration,
                    });
                }).catch((e) => logger.warn('Newsletter', 'Brief read observer unavailable', e));
            }
        });

        // Register tag network view + related notes view. Obsidian throws
        // `Attempting to register an existing view type` if another plugin
        // (e.g. a sister fork of this codebase) already owns the same type
        // id. Without this guard a single collision aborts ALL later onload
        // work — commands, ribbons, settings — leaving the plugin half-loaded
        // with no user-visible signal. Logging + continuing keeps the rest
        // of the plugin functional. (Persona-harness finding 2026-04-21.)
        this.safeRegisterView(TAG_NETWORK_VIEW_TYPE, (leaf) =>
            new TagNetworkView(leaf, this.tagNetworkManager, () => this.getNonExcludedMarkdownFiles(), this));
        // Related-notes view is a semantic-search surface — register only when enabled (FT-12).
        if (isFeatureEnabled(this.settings, 'semantic-search')) {
            this.safeRegisterView(RELATED_NOTES_VIEW_TYPE, (leaf) =>
                new RelatedNotesView(leaf, this));
        }

        // The Process view is registered only while a feature that feeds it is on.
        if (processViewActive(this.settings)) {
            this.safeRegisterView(PROCESS_VIEW_TYPE, (leaf) => new ProcessView(leaf, this));
            this.processSurfaces = true;
        }

        // Register command picker command
        this.addCommand({
            id: 'open-picker',
            name: this.t.commands.openCommandPicker || 'Open command picker',
            icon: 'ai-organiser',
            callback: () => this.openCommandPicker()
        });

        this.addCommand({
            id: 'open-welcome',
            name: actionName(this.t, 'open-welcome'),
            icon: actionIcon('open-welcome'),
            callback: () => this.openWelcome(),
        });
        this.addCommand({
            id: 'open-feature-guide',
            name: actionName(this.t, 'open-feature-guide'),
            icon: actionIcon('open-feature-guide'),
            callback: () => void openFeatureGuide(this),
        });

        this.addCommand({
            id: 'replace-model-name',
            name: actionName(this.t, 'replace-model-name'),
            icon: actionIcon('replace-model-name'),
            callback: () => new ReplaceModelNameModal(this).open(),
        });

        // Register custom AI Organiser icon
        // Constellation icon — 5 asymmetric stars, two branching paths converging
        // "chaos in, structure out" — distinctive mini-brand silhouette
        addIcon('ai-organiser', `
            <path d="M20 22 L50 12 L80 34 L64 74 M20 22 L28 64 L64 74"
                stroke="currentColor" stroke-width="5" fill="none"
                stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="20" cy="22" r="9" fill="currentColor"/>
            <circle cx="50" cy="12" r="7" fill="currentColor"/>
            <circle cx="80" cy="34" r="11" fill="currentColor"/>
            <circle cx="28" cy="64" r="7" fill="currentColor"/>
            <circle cx="64" cy="74" r="9" fill="currentColor"/>
        `);
        this.addRibbonIcon(
            'ai-organiser',
            this.t.commands.ribbonTooltip || 'AI Organiser',
            () => this.openCommandPicker()
        );

        // Dedicated Chat ribbon icon (R5 menu audit 2026-04-21). Replaces the
        // tag-network icon — chat is the flagship feature and was 4 clicks
        // deep via the picker; the tag network moved to Vault → Visualizations
        // which is where all other graph/tag views live.
        this.addRibbonIcon(
            'message-circle',
            this.t.commands.chatWithAI,
            () => { void import('./commands/chatCommands').then(m => m.openAIChat(this)); }
        );

        // An offload left unfinished last time: offer to open it (desktop, feature on).
        void import('./commands/offloadCommands')
            .then((m) => m.promptUnfinishedOffload(this))
            .catch((e: unknown) => logger.warn('Offload', 'Could not set up the unfinished-offload prompt', e));

        // A feature turned on from the picker: offer the chosen action once, after the layout settles.
        this.app.workspace.onLayoutReady(() => { void this.offerPendingResume(); });

        // First run. An install that existed before this window never sees it (loadSettings marks it seen).
        if (!this.settings.welcomeSeen) this.app.workspace.onLayoutReady(() => this.openWelcome());
    }

    /**
     * registerView wrapped in a try/catch: if another plugin (e.g. a sister
     * fork) already owns the view type, log + continue instead of aborting
     * onload. Without this a single collision kills all subsequent command /
     * ribbon / settings registration silently.
     */
    private safeRegisterView(type: string, factory: Parameters<Plugin['registerView']>[1]): void {
        try {
            this.registerView(type, factory);
        } catch (e) {
            logger.warn('Core', `registerView('${type}') failed — likely a sister-plugin collision; continuing without this view`, e);
        }
    }

    // ── §4.4.2 Mermaid staleness notification ────────────────────────────────
    /**
     * Check whether any Mermaid diagrams in the changed file are stale
     * and show a dismissable Notice if so (rate-limited to 1 per file per 10 min).
     */
    private async checkDiagramStaleness(file: TFile): Promise<void> {
        if (!(file instanceof TFile) || file.extension !== 'md') return;

        // Rate-limit: one notice per file per 10 minutes
        const RATE_LIMIT_MS = 10 * 60 * 1000;
        const lastNotice = this.mermaidNoticeRateLimit.get(file.path) ?? 0;
        if (Date.now() - lastNotice < RATE_LIMIT_MS) return;

        let content: string;
        try {
            content = await this.app.vault.cachedRead(file);
        } catch {
            return;
        }

        const blocks = findAllMermaidBlocks(content);
        if (blocks.length === 0) return;

        for (const block of blocks) {
            const fp = block.code.slice(0, 80);
            if (!this.mermaidChangeDetector.hasSnapshot(fp)) continue;
            if (this.mermaidChangeDetector.isSnoozed(fp)) continue;

            const { isStale } = this.mermaidChangeDetector.checkStaleness(fp, content);
            if (!isStale) continue;

            // Update rate limit and show notice
            this.mermaidNoticeRateLimit.set(file.path, Date.now());

            const t = this.t.modals?.mermaidChat;
            const noticeText = t?.stalenessNotice ?? 'A diagram in this note may be outdated.';
            const updateText = t?.stalenessUpdate ?? 'Update diagram';
            const snoozeText = t?.stalenessSnooze ?? 'Dismiss';

            const frag = document.createDocumentFragment();
            const wrap = frag.createEl('div');
            wrap.createEl('p', { text: noticeText });
            const btnRow = wrap.createEl('div', { cls: 'ai-organiser-mermaid-notice-actions' });

            let noticeRef: Notice | null = null;
            const updateBtn = btnRow.createEl('button', { text: updateText, cls: 'mod-cta' });
            updateBtn.addClass('ai-organiser-mr-8');
            updateBtn.addEventListener('click', () => {
                (this.app as App & { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById('ai-organiser:edit-mermaid-diagram');
                noticeRef?.hide();
            });

            const snoozeBtn = btnRow.createEl('button', { text: snoozeText });
            snoozeBtn.addEventListener('click', () => {
                this.mermaidChangeDetector.snooze(fp);
                noticeRef?.hide();
            });

            noticeRef = new Notice(frag, 0); // 0 = stay until dismissed
            return; // One notice per file-change event
        }
    }

    /** Update NotebookLM status bar counter */
    public updateNotebookLMStatus(): void {
        if (!this.notebookLMStatusBarEl || !this.sourcePackService) return;
        const count = this.sourcePackService.getSelectionCount();
        if (count > 0) {
            const text = this.t.messages.notebookLMStatusSelected.replace('{count}', String(count));
            this.notebookLMStatusBarEl.setText(`NotebookLM: ${text}`);
            this.notebookLMStatusBarEl.show();
        } else {
            this.notebookLMStatusBarEl.hide();
        }
    }

    // ── Newsletter auto-fetch scheduler ──────────────────────────────────────

    /** Start (or restart) the newsletter auto-fetch scheduler. Call after settings change. */
    /** The scheduled Plaud check: its badge, a wake-up when the page becomes visible, and a ribbon icon while it is on. Silent: it only lists. */
    /** The one "N waiting" status item (desktop). It draws the waiting store's snapshot. */
    private setUpWaitingStatus(): void {
        const store = this.waitingStore;
        if (!store || Platform.isMobile) return;
        const bar = new WaitingStatusBar(this, store, (at) => openWaitingPage(this, at));
        this.register(() => bar.dispose());
        this.app.workspace.onLayoutReady(() => bar.mount());
    }

    private setUpPlaudCheck(): void {
        const runtime = this.plaudImport;
        // Desktop only, and only while the feature is on: no status item, listener or ribbon icon for someone who never turned it on.
        if (!runtime || Platform.isMobile || !isFeatureEnabled(this.settings, 'plaud-import')) return;
        const openNames = (): void => { void import('./ui/modals/MeetingNamesModal').then((m) => m.openMeetingNames(this)); };
        runtime.openNames = openNames;
        const bar = new PlaudStatusBar(this, () => { void import('./commands/plaudImportCommands').then((m) => m.importPlaudMeetings(this)); }, () => { void import('./ui/modals/PlaudSetupModal').then((m) => { new m.PlaudSetupModal(this.app, this).open(); }); });
        this.register(() => bar.dispose());
        this.app.workspace.onLayoutReady(() => bar.mount());
        // The wake-up exists only for the scheduled check; with it off nothing listens.
        if (this.settings.plaudAutoCheck) {
            this.registerDomEvent(activeDocument, 'visibilitychange', () => {
                if (activeDocument.visibilityState === 'visible') runtime.wake();
            });
        }
        if (this.settings.plaudAutoCheck && !Platform.isMobile && isFeatureEnabled(this.settings, 'plaud-import')) {
            this.addRibbonIcon('mic', this.t.meetingPipeline.ribbonCheck, () => { void import('./commands/plaudImportCommands').then((m) => m.checkPlaudRecordings(this)); });
        }
    }

    public startNewsletterScheduler(): void {
        this.stopNewsletterScheduler();
        // Gate on the newsletter feature (FT-12; it absorbed the legacy newsletterEnabled master).
        if (!this.settings.newsletterAutoFetch || !isFeatureEnabled(this.settings, 'newsletter')) {
            logger.debug('Newsletter', `Scheduler skipped: feature=${isFeatureEnabled(this.settings, 'newsletter')}, autoFetch=${this.settings.newsletterAutoFetch}`);
            return;
        }
        const intervalMs = this.settings.newsletterAutoFetchIntervalMins * 60 * 1000;
        logger.debug('Newsletter', `Scheduler started: interval=${this.settings.newsletterAutoFetchIntervalMins}min, lastFetch=${this.newsletterLastFetchTime}, scriptUrl=${this.settings.newsletterScriptUrl ? 'set' : 'missing'}`);
        // Check on startup whether a fetch is overdue, then poll on the interval
        void this.runScheduledNewsletterFetch();
        this.newsletterFetchTimer = window.setInterval(() => void this.runScheduledNewsletterFetch(), intervalMs);
    }

    /**
     * Publish the read-only connector's scope for the current settings (or its stop marker when the
     * feature or the index it needs was switched off). Serialised inside the publisher; a failure is
     * remembered and shown once, never thrown.
     */
    public syncConnectorScope(): void {
        const adapter = this.app?.vault?.adapter;
        if (!adapter) return;
        this.connectorScope ??= new ScopePublisher({
            adapter,
            settings: () => this.settings,
            now: () => new Date().toISOString(),
            setStale: async (stale) => {
                if (this.connectorStalePersisted === stale) return;
                const previous = this.settings.agentConnectorScopeStale;
                this.settings.agentConnectorScopeStale = stale;
                try {
                    await saveSettingsData(this, this.settings);
                    this.connectorStalePersisted = stale;
                } catch (e) {
                    if (this.settings.agentConnectorScopeStale === stale) this.settings.agentConnectorScopeStale = previous;
                    throw e;
                }
                // One notice per healthy-to-stale change, decided where the change is committed.
                if (stale && !previous) new Notice(formatGuidance(describeError(this.t, 'connector-scope-write-failed')), 12000);
            },
        });
        void this.connectorScope.sync();
    }

    /** Create, restart or stop the vault upkeep scheduler to match the settings. Idempotent. */
    public syncUpkeep(): void {
        const on = isFeatureEnabled(this.settings, 'vault-upkeep');
        const key = JSON.stringify([on, this.settings.upkeepInterval, this.settings.upkeepCustomMinutes]);
        if (key === this.lastUpkeepKey) return;
        if (on) this.ensureUpkeep()?.start(); else this.upkeep?.stop();
        // Remembered once it worked, so a start that failed is tried again at the next save.
        this.lastUpkeepKey = key;
    }

    /** The scheduler, created on first use while the feature is on; null while it is off. */
    public ensureUpkeep(): UpkeepController | null {
        if (!isFeatureEnabled(this.settings, 'vault-upkeep')) return null;
        this.upkeep ??= new UpkeepController(this);
        return this.upkeep;
    }

    public stopNewsletterScheduler(): void {
        if (this.newsletterFetchTimer !== null) {
            window.clearInterval(this.newsletterFetchTimer);
            this.newsletterFetchTimer = null;
        }
    }

    /**
     * Every newsletter fetch (timer, command, settings button) goes through here, one at a time: two at once would both take the same
     * emails as new and pay for them twice. Null: one is already running, and nothing was done.
     */
    public async runNewsletterFetchAlone<T>(run: () => Promise<T>): Promise<T | null> {
        if (this.newsletterFetching) return null;
        this.newsletterFetching = true;
        try {
            return await run();
        } finally {
            this.newsletterFetching = false;
        }
    }

    /** Runs a fetch only if enough time has passed since the last one. */
    private async runScheduledNewsletterFetch(): Promise<void> {
        if (!isFeatureEnabled(this.settings, 'newsletter') || !this.settings.newsletterScriptUrl?.trim()) {
            logger.debug('Newsletter', `Scheduled fetch skipped: feature=${isFeatureEnabled(this.settings, 'newsletter')}, hasUrl=${!!this.settings.newsletterScriptUrl?.trim()}`);
            return;
        }
        const intervalMs = this.settings.newsletterAutoFetchIntervalMins * 60 * 1000;
        const elapsed = Date.now() - this.newsletterLastFetchTime;
        if (elapsed < intervalMs) {
            logger.debug('Newsletter', `Scheduled fetch skipped: ${Math.round(elapsed / 60000)}min elapsed, need ${this.settings.newsletterAutoFetchIntervalMins}min`);
            return;
        }
        logger.debug('Newsletter', 'Auto-fetch starting...');

        try {
            const ran = await this.runNewsletterFetchAlone(async () => {
                const service = new NewsletterService(this);
                await service.loadSeenIds();
                const result = await service.fetchAndProcess();
                await this.updateNewsletterLastFetchTime();
                // Only surface a notice when something happened
                if (result.totalNew > 0 || result.errors.length > 0) {
                    showNewsletterFetchResultNotice(result, this);
                }
                await runSmartDailyAfterFetch(this);
                this.refreshCatchUpStatus();
                return true;
            });
            if (ran === null) logger.debug('Newsletter', 'Scheduled fetch skipped: already fetching');
        } catch (e) {
            logger.error('Newsletter', 'Auto-fetch failed', e);
        }
    }

    /** Persist the current time as the last newsletter fetch timestamp. */
    public async updateNewsletterLastFetchTime(): Promise<void> {
        await new NewsletterService(this).persistLastFetchTime();
    }

    // ── Newsletter catch-up audio ────────────────────────────────────────────

    /** Ask the status bar to re-read what is pending. Coalesced; a no-op on mobile. */
    public refreshCatchUpStatus(): void {
        this.catchUpStatusBar?.refresh();
    }

    /** Open the newsletter audio window (the status bar's click target). */
    public openCatchUpWindow(): void {
        void openCatchUpWindow(this);
    }

    /**
     * Status bar, its refresh triggers and the one-time offer to move a daily-audio install to
     * on-demand. Every trigger is cheap: refreshes coalesce into one read pass, and the item
     * stays hidden unless catch-up is enabled.
     */
    /** A stable id for THIS device, kept in local storage (never synced with the vault). A fresh id is merely stricter. */
    private catchUpDeviceId(): string {
        const key = 'ai-organiser-catchup-device';
        try {
            const existing: unknown = this.app.loadLocalStorage(key);
            if (typeof existing === 'string' && existing !== '') return existing;
            const made = `device-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
            this.app.saveLocalStorage(key, made);
            return made;
        } catch {
            return this.catchUpSessionDevice;
        }
    }
    private readonly catchUpSessionDevice = `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

    private setUpCatchUp(): void {
        this.catchUpPlayback = new CatchUpPlaybackTracker({ plugin: this, settings: () => this.settings, outputRoot: () => getNewsletterOutputFullPath(this.settings), deviceId: () => this.catchUpDeviceId() });
        // Enabled mid-session (the workspace is already running): playback in the gap went unseen, so observation restarts.
        void this.catchUpPlayback.start(this.app.workspace.layoutReady);
        // A clean quit is what lets the next start keep its observation window.
        this.registerEvent(this.app.workspace.on('quit', (tasks) => { tasks.add(async () => { await this.catchUpPlayback?.shutdown(); }); }));
        this.catchUpStatusBar = new CatchUpStatusBar(this);
        this.catchUpStatusBar.mount();
        this.refreshCatchUpStatus();
        // 30 minutes also catches the date and cutoff rollover.
        this.registerInterval(window.setInterval(() => { this.refreshCatchUpStatus(); this.tickCatchUpCleanup(); }, 30 * 60 * 1000));
        const touchesNewsletters = (path: string): boolean => {
            const root = getNewsletterOutputFullPath(this.settings);
            return path === root || path.startsWith(`${root}/`);
        };
        // Retention pruning, sync arrivals and a hand-deleted episode or audio all change what is pending.
        this.registerEvent(this.app.vault.on('create', (f) => { if (touchesNewsletters(f.path)) this.refreshCatchUpStatus(); }));
        this.registerEvent(this.app.vault.on('delete', (f) => { if (touchesNewsletters(f.path)) this.refreshCatchUpStatus(); }));
        this.registerEvent(this.app.vault.on('modify', (f) => { if (touchesNewsletters(f.path)) this.refreshCatchUpStatus(); }));
        this.registerEvent(this.app.vault.on('rename', (f, old) => { if (touchesNewsletters(f.path) || touchesNewsletters(old)) this.refreshCatchUpStatus(); }));
        // A sweep that was held up by the link index recovers as soon as indexing completes.
        this.registerEvent(this.app.metadataCache.on('resolved', () => {
            if (this.catchUpIndexGate.onResolved()) this.scheduleCatchUpCleanup();
        }));
        this.app.workspace.onLayoutReady(() => {
            void this.offerAudioModeSwitch();
            // Deferred and non-blocking: an overdue cleanup never slows start-up. Off costs nothing.
            if (this.catchUpCleanupDays() > 0) {
                this.catchUpCleanupLoadTimer = window.setTimeout(() => {
                    this.catchUpCleanupLoadTimer = null;
                    void this.runCatchUpAudioCleanup();
                }, 60 * 1000);
            }
        });
    }

    private catchUpCleanupDays(): number {
        return normaliseCleanupDays(this.settings.newsletterCatchUpAudioCleanupDays);
    }

    /** The threshold in force RIGHT NOW, or 0 when a sweep must not (start or go on): off, the feature disabled, or unloaded. */
    private catchUpCleanupAllowedDays(): number {
        if (this.catchUpCleanupCancelled || !isFeatureEnabled(this.settings, 'newsletter') || isProtectionPaused(this.settings)) return 0;
        return this.catchUpCleanupDays();
    }

    private catchUpToday(): string {
        return getBucketDateStr(new Date(), this.settings.newsletterBriefCutoffHour ?? 6, this.settings.newsletterBriefCutoffMinute ?? 0);
    }

    /**
     * After a catch-up episode is made, or when the setting changes: one coalesced sweep a few seconds
     * later (never inside the run's own lock). Off cancels anything pending and costs nothing.
     */
    public scheduleCatchUpCleanup(): void {
        if (this.catchUpCleanupTimer !== null) window.clearTimeout(this.catchUpCleanupTimer);
        this.catchUpCleanupTimer = null;
        if (this.catchUpCleanupDays() === 0) return;
        this.catchUpCleanupTimer = window.setTimeout(() => {
            this.catchUpCleanupTimer = null;
            void this.runCatchUpAudioCleanup();
        }, 5000);
    }

    /**
     * The 30-minute tick: no vault read unless a cheap in-memory check says work may exist - a new
     * calendar day since the last completed sweep (live episodes cross the age cutoff), or marked
     * episodes still waiting for their second stage (or not yet known).
     */
    private tickCatchUpCleanup(): void {
        const days = this.catchUpCleanupDays();
        if (days === 0) return;
        void import('./services/newsletter/catchUp/catchUpCleanup').then(({ shouldSweepOnTick }) => {
            if (shouldSweepOnTick({ days, today: this.catchUpToday(), lastCompletedDate: this.catchUpCleanupLastDate, retryPending: this.catchUpRetryPending })) {
                return this.runCatchUpAudioCleanup();
            }
        }).catch((e) => logger.warn('Newsletter', 'Catch-up audio cleanup tick failed (non-fatal)', e));
    }

    /** One audio-cleanup sweep. Never throws; reports what it removed with a Notice and the logger. */
    public async runCatchUpAudioCleanup(): Promise<void> {
        if (this.catchUpCleanupAllowedDays() === 0) return;
        // A request that arrives while a sweep is running is remembered, not lost: it runs afterwards
        // with a fresh read of the setting.
        if (this.catchUpCleanupRunning) { this.catchUpCleanupRerun = true; return; }
        this.catchUpCleanupRunning = true;
        try {
            await this.sweepCatchUpAudio();
        } finally {
            this.catchUpCleanupRunning = false;
        }
        if (this.catchUpCleanupRerun) {
            this.catchUpCleanupRerun = false;
            this.scheduleCatchUpCleanup();
        }
    }

    private async sweepCatchUpAudio(): Promise<void> {
        try {
            const [{ runCatchUpAudioCleanup }, { applyNoteEdit }] = await Promise.all([
                import('./services/newsletter/catchUp/catchUpCleanup'),
                import('./services/noteEdit/applyNoteEdit'),
            ]);
            // Revalidate after the async boundary: the setting may have been turned off, or the plugin unloaded.
            const days = this.catchUpCleanupAllowedDays();
            if (days === 0) return;
            const m = this.t.settings.newsletter.catchUp;
            const res = await runCatchUpAudioCleanup({
                app: this.app,
                plugin: this,
                settings: this.settings,
                days,
                protectedSource: this.settings.protectedFolders,
                // A documented, narrow exemption from reviewed edits: see docs/features/research-and-capture.md.
                writeNote: (filePath, baseline, nextContent) => applyNoteEdit(this, { kind: 'full-replace', filePath, baseline, nextContent }, { review: false }),
                removedLine: (date) => m.audioRemovedLine.replace('{date}', date),
                shouldStop: () => this.catchUpCleanupAllowedDays() === 0,
            });
            if (!res.ok) { logger.warn('Newsletter', `Catch-up audio cleanup did not complete: ${res.error}`); return; }
            const outcome = res.value;
            const report = outcome.report;
            // Only a completed sweep replaces what we know; a skipped one keeps it.
            if (outcome.kind === 'completed') {
                this.catchUpRetryPending = outcome.report.retryPending;
                this.catchUpCleanupLastDate = this.catchUpToday();
                this.catchUpIndexGate.disarm();
            } else if (outcome.kind === 'skipped' && isIndexSkip(outcome.reason)) {
                // Not a verdict: retry on the next `resolved` event and on the 30-minute tick, not tomorrow.
                this.catchUpIndexGate.arm();
                this.catchUpRetryPending = 'unknown';
            }
            if (report && report.removed > 0) {
                logger.debug('Newsletter', `Catch-up audio cleanup removed ${report.removed} audio file(s)`);
                new Notice((report.removed === 1 ? m.cleanupNoticeOne : m.cleanupNotice).replace('{count}', String(report.removed)), 6000);
            }
            if (outcome.kind === 'skipped' && outcome.reason !== 'off') logger.debug('Newsletter', `Catch-up audio cleanup skipped: ${outcome.reason}`);
        } catch (e) {
            logger.warn('Newsletter', 'Catch-up audio cleanup failed (non-fatal)', e);
        }
    }

    /**
     * One-time notice for an install that kept daily audio: catch-up exists now. Shown once, only
     * to installs that are actually on daily audio, and never to a new install.
     */
    private async offerAudioModeSwitch(): Promise<void> {
        const s = this.settings;
        if (s.newsletterAudioModeNoticeShown) return;
        if (!isFeatureEnabled(s, 'newsletter') || s.newsletterAudioPodcast !== true || getAudioMode(s) !== 'daily') return;
        s.newsletterAudioModeNoticeShown = true;
        try {
            await this.saveSettings();
        } catch (e) {
            logger.warn('Newsletter', 'Could not record the audio-mode notice', e);
        }
        noticeWithSettingsLink(this, this.t.settings.newsletter.catchUp.modeNotice, 12000);
    }

    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Obsidian calls this when data.json changed on disk (settings synced from another device). Only the live pack reacts, and only
     * to its consent fields: a turn-off asked for on another device must replace the file written here. Nothing else is reloaded.
     */
    public async onExternalSettingsChange(): Promise<void> {
        // First, and whatever the live pack does: who brings notes back from the Later folder (and its gate) changes at once.
        await this.syncedLater.apply(async () => migrateOldSettings(await this.loadData()));
        if (!this.livePacks) return;
        const runtime = this.livePacks;
        try {
            // Read and applied inside the live pack queue: it never interleaves with a review being confirmed or a turn-off, and
            // overlapping notifications apply in the order they arrived.
            await runtime.service.enqueue(async () => {
                const fresh = migrateOldSettings(await this.loadData());
                if (!fresh) return;
                const synced = (fresh.aiWorkspaces as typeof this.settings.aiWorkspaces | undefined) ?? {};
                const kept = runtime.service.applySynced(synced, (fresh.aiWorkspaceLiveRevocations as typeof this.settings.aiWorkspaceLiveRevocations | undefined) ?? []);
                // What was kept goes back into the file, and only that: the rest stays as the other device wrote it.
                if (kept) await saveSettingsData(this, { ...fresh, aiWorkspaces: this.settings.aiWorkspaces });
                runtime.service.bumpEpoch();
            });
            runtime.externalChange();
        } catch (e) {
            // A synced change that cannot be read may be a turn-off: every live pack here is re-checked anyway.
            logger.warn('AiWorkspaces', 'Could not read the synced live pack settings', e);
            runtime.service.bumpEpoch();
            runtime.afterSave();
        }
    }

    public onunload(): void {
        this.aiRetest.end();
        this.livePacks?.stop();
        this.claudeImport?.stop();
        this.scribe?.stop();
        this.laterReturn?.stop();
        this.unloaded = true;
        this.plaudImport?.stop();
        // Invalidate any read-signal session that already qualified, so it cannot commit after unload.
        bumpReadGeneration();
        this.catchUpStatusBar?.dispose();
        this.catchUpStatusBar = null;
        void this.catchUpPlayback?.shutdown();
        this.catchUpPlayback = null;
        this.catchUpCleanupCancelled = true;
        if (this.catchUpCleanupTimer !== null) window.clearTimeout(this.catchUpCleanupTimer);
        if (this.catchUpCleanupLoadTimer !== null) window.clearTimeout(this.catchUpCleanupLoadTimer);
        this.catchUpCleanupTimer = null;
        this.catchUpCleanupLoadTimer = null;
        unregisterProtectedFolders();
        this.stopNewsletterScheduler();
        this.upkeep?.stop();
        this.narrationJobs.abortAll();
        // Clear pending attachment-modify debounce timers (audit H9 — no leaked timers/work
        // after unload). The vault event handlers themselves are auto-unregistered by Obsidian.
        for (const timer of this.attachmentModifyTimers.values()) window.clearTimeout(timer);
        this.attachmentModifyTimers.clear();
        // D4.4: the queue is plugin-scoped — disposed only here (symmetric with onload).
        this.embeddingQueue?.dispose();
        this.embeddingQueue = null;
        // Visual lane: save + release on unload (purge only on feature DISABLE — C14).
        this.teardownVisualLane(/*purge*/ false);
        // Azure rate-limit pacers are module-scoped — clear on unload.
        disposeAzurePacers();
        // In-flight LLM streams hold a controller + timers; abort them on unload.
        disposeStreamLifecycles();
        void this.llmService?.dispose();
        void this.disposeAzureTriageService();
        void this.embeddingService?.dispose();
        if (this.vectorStoreService) {
            void this.vectorStoreService.dispose();
            this.vectorStore = null;
            this.vectorStoreService = null;
        }
        this.embeddingService = null;
        this.eventHandlers.cleanup();
        resetBusyState();
        this.busyStatusBarEl = null;
        this.notebookLMStatusBarEl = null;
    }

    /**
     * Open the full window. With a scope (from a right-click) its first page is about what was clicked, without one about what is open.
     */
    public openCommandPicker(scope?: WindowContext & { file?: TFile | null }, page?: PageId): void {
        const context = scope ?? this.openContext();
        const execute = (commandId: string): void => {
            // Opened for a note, file, folder or several files: an action found by searching works on that too, or says why it does not
            if (scope) {
                const id = commandId.replace(/^ai-organiser:/, '');
                const own = scope.items.find((i) => i.id === id);
                if (own) { own.run(); return; }
                const def = ACTION_BY_ID.get(id);
                if (def && readsOpenNote(def) && (!scope.file || this.app.workspace.getActiveFile() !== scope.file)) {
                    const m = this.t.pluginMenu;
                    new Notice(scope.file?.extension === 'md' ? m.needsOpen.replace('{name}', () => scope.label) : m.needsNote, 8000);
                    return;
                }
            }
            this.runOrSay(commandId);
        };
        let guide: GuidePage | null = null;
        const model = buildWindow({
            t: this.t,
            execute,
            isMobile: Platform.isMobile,
            isEnabled: (feature) => isFeatureEnabled(this.settings, feature),
            settings: this.settings,
            // An off feature's action opens activation; it never runs.
            onActivate: (actionId) => new FeatureActivationModal(this.app, this, actionId).open(),
            aiNeed: (id) => {
                // For the thing the window was opened for, the menu already found that its AI is missing
                const job = aiJobAlways(id) ?? (context?.items.some((i) => i.id === id && i.missing) ? aiJobOfMain(id) : null);
                const facts = job ? this.aiFacts.current() : null;
                const answer = job && facts ? answerJob(job, facts) : null;
                return answer?.now === null ? jobNeedText(this.t, answer) : null;
            },
            onAiNeed: (id) => this.openMenuOffer({ id, title: actionName(this.t, id) }, () => execute(`ai-organiser:${id}`)),
            ...(context ? { context } : {}),
            jobs: JOBS.map((j) => ({ id: j.id, title: this.t.jobs[j.id].title, desc: this.t.jobs[j.id].desc, icon: j.icon })),
            onJob: (jobId) => this.openJob(jobId),
            guide: () => (guide ??= this.guidePage()),
            onSetUp: (id) => this.openSetUp(id),
        });

        new CommandPickerModal(this.app, this, model, { waiting: this.waitingRow(), ...(page ? { page } : {}) }).open();
    }

    /** Run a command as from the palette, but say why when it cannot run now. */
    private runOrSay(commandId: string): void {
        const { commands } = this.app as App & { commands: { commands?: Record<string, { checkCallback?: (checking: boolean) => unknown } | undefined>; executeCommandById: (id: string) => void } };
        const w = this.t.pluginMenu.window;
        // A favourite of a setting that is off now, or a feature turned off behind this window
        if (commands.commands && !(commandId in commands.commands)) { new Notice(w.notNow, 6000); return; }
        // Registered, but not for what is open: Obsidian would do nothing and say nothing
        if (commands.commands?.[commandId]?.checkCallback?.(true) === false) {
            const def = ACTION_BY_ID.get(commandId.replace(/^ai-organiser:/, ''));
            new Notice(def && readsOpenNote(def) ? w.notForThis : w.notNow, 8000);
            return;
        }
        commands.executeCommandById(commandId);
    }

    /** "Set up: {name}": the steps to one thing of "More you can do". */
    public openSetUp(id: GuideItemId): void {
        new SetUpStepsModal(this.app, this, id, (actionId) => this.runOrSay(`ai-organiser:${actionId}`)).open();
    }

    /** What fits the notes is looked at once and kept until the plugin stops, so that the order stays the same. */
    private fits: ReadonlySet<GuideItemId> | null = null;

    private guidePage(): GuidePage {
        const { vault, metadataCache } = this.app;
        try {
            this.fits ??= fitsNotes(vault.getFiles(), (f) => metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined);
        } catch (e) {
            logger.warn('Guide', 'What fits the notes could not be looked at', e);
            this.fits = new Set();
        }
        return { entries: featureGuide(this.t, { settings: this.settings, facts: this.aiFacts.current(), existingFolders: foldersOf(vault) }), fits: this.fits };
    }

    /**
     * After a reload that turned a feature on: offer the action the user had chosen, once.
     * The intent is cleared and saved BEFORE anything is offered (one-shot), and nothing runs
     * unless the user presses Continue.
     */
    private async offerPendingResume(): Promise<void> {
        const intent = this.settings.pendingResume;
        if (!intent) return;
        delete this.settings.pendingResume;
        try {
            await saveSettingsData(this, this.settings);
        } catch (e) {
            logger.warn('Core', 'Could not clear the pending resume; not offering it', e);
            return;
        }
        const availabilityOf = (def: ActionDef) => this.availabilityWith(this.activeRequirement())(def);
        const offer = consumePendingResume(intent, {
            now: Date.now(),
            availabilityOf,
            pathExists: (path) => this.app.vault.getAbstractFileByPath(path) !== null,
        });
        const a = this.t.activation;
        if (offer.kind === 'continue') {
            const name = actionName(this.t, offer.commandId);
            noticeWithAction(
                a.resumeReady.replace('{feature}', this.t.features[offer.feature].label),
                a.continueAction.replace('{action}', name),
                () => { void (async () => {
                    // A stored target is the note the action was chosen for: open it first, so the
                    // command runs on that note and not on whatever happens to be active.
                    if (offer.target?.kind === 'file') {
                        const file = this.app.vault.getAbstractFileByPath(offer.target.path);
                        if (!(file instanceof TFile)) {
                            new Notice(a.resumeNotReady
                                .replace('{feature}', this.t.features[offer.feature].label)
                                .replace('{action}', name)
                                .replace('{reason}', a.reasons['wrong-target']), 10000);
                            return;
                        }
                        await this.app.workspace.getLeaf(false).openFile(file);
                    }
                    // Re-check when pressed: the note or the feature may have changed since the notice.
                    const def = ACTION_BY_ID.get(offer.commandId);
                    const now = def ? availabilityOf(def) : null;
                    if (!now || now.state !== 'ready') {
                        new Notice(a.resumeNotReady
                            .replace('{feature}', this.t.features[offer.feature].label)
                            .replace('{action}', name)
                            .replace('{reason}', a.reasons[now ? (now.state as Exclude<typeof now.state, 'ready'>) : 'feature-off']), 10000);
                        return;
                    }
                    (this.app as App & { commands: { executeCommandById: (id: string) => void } })
                        .commands.executeCommandById(`ai-organiser:${offer.commandId}`);
                })().catch((e: unknown) => logger.error('Core', 'Could not continue the chosen action', e)); },
            );
        } else if (offer.kind === 'job' && JOB_BY_ID.has(offer.jobId)) {
            const jobId = offer.jobId as JobId;
            noticeWithAction(this.t.jobs[jobId].title, a.continueAction.replace('{action}', this.t.jobs[jobId].title), () => this.openJob(jobId));
        } else if (offer.kind === 'guide' && isGuideItem(offer.id)) {
            this.openSetUp(offer.id);
        } else if (offer.kind === 'not-ready') {
            new Notice(a.resumeNotReady
                .replace('{feature}', this.t.features[offer.feature].label)
                .replace('{action}', actionName(this.t, offer.commandId))
                .replace('{reason}', a.reasons[offer.reason]), 10000);
        }
    }

    /** Availability of an action against a requirement check (shared by the picker, menus and resume). */
    private availabilityWith(requirementMet: (kind: RequirementKind) => boolean): (def: ActionDef) => Availability {
        return (def) => actionAvailability(def, {
            isEnabled: (feature) => isFeatureEnabled(this.settings, feature),
            isMobile: Platform.isMobile,
            requirementMet,
        });
    }

    /** Requirement check for the workspace as it is (the active note, editor and index). */
    private activeRequirement(): (kind: RequirementKind) => boolean {
        const ctx = buildContext({
            activeFile: this.app.workspace.getActiveFile(),
            editor: this.app.workspace.activeEditor?.editor ?? null,
            hasMarkdownFiles: this.app.vault.getMarkdownFiles().length > 0,
            enableSemanticSearch: isFeatureEnabled(this.settings, 'semantic-search'),
            hasVectorStore: !!this.vectorStore,
            isMobile: Platform.isMobile,
        });
        return (kind) => checkRequirement(kind, ctx, this.t).met;
    }

    private runContext(): RunContext {
        return {
            availabilityOf: (id) => {
                const def = ACTION_BY_ID.get(id);
                return def ? this.availabilityWith(() => true)(def) : null;
            },
            reasonText: (state) => this.t.activation.reasons[state],
            staleTarget: this.t.pluginMenu.staleTarget,
            failed: this.t.messages.failedToGenerate,
        };
    }

    /** What is open, as if it had been clicked: the marked text, else the file. */
    private openTarget(): MenuTarget | null {
        const file = this.app.workspace.getActiveFile();
        if (!file) return null;
        const editor = this.app.workspace.activeEditor?.editor;
        const selection = editor?.getSelection() ?? '';
        return editor && selection.trim() !== '' ? { kind: 'editor', file, editor, selection } : { kind: 'file', file };
    }

    /** The name the full window shows for what was clicked; for several files, how many */
    private scopeLabel(target: MenuTarget): string {
        return target.kind === 'files' ? this.t.pluginMenu.name.files.replace('{count}', targetLabel(target)) : targetLabel(target);
    }

    /** What the full window is about: its rows come from the same plan as the menu. */
    private windowContext(target: MenuTarget, items: readonly MenuRow[]): WindowContext {
        const kind: ContextKind = target.kind === 'editor' ? (target.selection.trim() ? 'text' : 'note') : target.kind === 'file' ? (target.file.extension === 'md' ? 'note' : 'file') : target.kind;
        return { kind, label: this.scopeLabel(target), items: this.contextItems(items) };
    }

    private openContext(): WindowContext | undefined {
        const target = this.openTarget();
        return target ? this.windowContext(target, rowsForWindow(this, target, this.menuDeps())) : undefined;
    }

    private contextItems(items: readonly MenuRow[]): PickerContextItem[] {
        return items.map((a) => {
            return { id: a.id, title: a.title, icon: a.icon, run: () => { void a.run(); }, ...(a.kind === 'offer' || a.kind === 'computer' ? { missing: true as const } : {}), ...(a.rest ? { rest: true as const } : {}), ...(a.opens ? { note: this.t.pluginMenu.opensFirst } : {}) };
        });
    }

    /** Open a guided job. Its rows are evaluated against the live settings every time it renders. */
    public openJob(jobId: string): void {
        const exec = (id: string) => (this.app as App & { commands: { executeCommandById: (id: string) => void } })
            .commands.executeCommandById(`ai-organiser:${id}`);
        const availabilityOf = this.availabilityWith(() => true);
        new GuidedJobModal(this.app, this, jobId, {
            rowState: (p) => {
                if (p.kind === 'inbox-folders') return this.settings.sweepInboxFolders.length > 0 ? 'ready' : 'needs-setup';
                const def = ACTION_BY_ID.get(p.actionId);
                if (!def) return 'unavailable';
                const state = availabilityOf(def).state;
                if (state === 'ready' || state === 'wrong-target') return 'ready'; // the job supplies the input
                if (state === 'feature-off') return 'feature-off';
                if (state === 'desktop-only') return 'unavailable';
                return 'needs-setup';
            },
            turnOn: (actionId) => new FeatureActivationModal(this.app, this, actionId, { kind: 'job', jobId }).open(),
            run: exec,
            openSettings: () => openSettingsPage(this, 'your-ai'),
            start: (job, input) => {
                if (job.id === 'meeting-minutes') {
                    void import('./ui/modals/MinutesCreationModal')
                        .then((m) => new m.MinutesCreationModal(this.app, this, undefined, input ? { initialAudio: input } : undefined).open())
                        .catch((e: unknown) => { logger.error('Jobs', 'Could not open meeting minutes', e); new Notice(this.t.messages.failedToGenerate, 6000); });
                    return;
                }
                // The job opens the inbox on the waiting page; the two ways to work through it start there, each with its own consent.
                void import('./commands/processCommands').then((m) => m.openWaitingPage(this, 'inbox')).catch((e: unknown) => logger.error('Jobs', 'Could not open the inbox', e));
            },
        }).open();
    }

    /** Set up the AI and try it on a note: at the first start, when Summarise has no AI, and from the settings, which close for it. */
    public openWelcome(): void {
        (this.app as unknown as { setting?: { close?: () => void } }).setting?.close?.();
        new FirstTimeModal(this.app, this, {
            jobs: () => this.openCommandPicker(undefined, 'jobs'),
            browse: () => this.openCommandPicker(),
            seen: (summarised, wanted) => {
                // Also when somebody ticked something in "Help me choose" and left before a summary: what was ticked is not dropped without a word.
                const list = (summarised || wanted.size > 0) && !this.settings.wantListSeen;
                if (this.settings.welcomeSeen && !list) return;
                this.settings.welcomeSeen = true;
                if (list) this.settings.wantListSeen = true;
                void saveSettingsData(this, this.settings).catch((err) => logger.warn('Core', 'Failed to persist welcomeSeen', err));
                if (list) this.openWantList(wanted);
            },
        }).open();
    }

    /** "What do you want to do?": once after the first use, and from the settings. */
    public openWantList(also?: ReadonlySet<WantId>): void {
        new WantListModal(this.app, this, also).open();
    }

    /** Run an action on the active note, but only if it is still the note it was offered for. */
    private runOnActive(actionId: string, offeredFor: TFile, selection?: string): void {
        const editorSelection = this.app.workspace.activeEditor?.editor?.getSelection() ?? '';
        if (this.app.workspace.getActiveFile() !== offeredFor || (selection && selection.trim() && editorSelection !== selection)) {
            new Notice(this.t.pluginMenu.staleTarget, 6000);
            return;
        }
        runAction(this, actionId, { kind: 'active' }, { ...this.runContext(), clicked: true });
    }

    /** What the one right-click section needs from the plugin. */
    public menuDeps(): MenuDeps {
        return {
            nameOf: (target) => this.t.pluginMenu.name[target.kind === 'files' ? 'files' : 'file'].replace('{count}', targetLabel(target)).replace('{name}', () => targetLabel(target).replace(/\.md$/i, '')),
            shortInput: (openAll) => this.shortInput(openAll),
            openOffer: (offer, run) => this.openMenuOffer(offer, run),
            stale: () => { new Notice(this.t.pluginMenu.staleTarget, 6000); },
            openScoped: (target, items) => this.openCommandPicker({ ...this.windowContext(target, items), file: target.kind === 'file' || target.kind === 'editor' ? target.file : null }),
            labels: () => ({ title: this.t.pluginMenu.title, mobileTitle: this.t.pluginMenu.mobileTitle, opensNote: this.t.pluginMenu.opensNote, allActions: this.t.pluginMenu.allActions }),
            openTarget: () => this.openTarget(),
            planFor: (target, contributions) => planMenu(menuPortsFor(this.menuHost(), target, contributions)),
            onError: (e) => { logger.error('Menu', 'A menu item failed', e); new Notice(this.t.messages.failedToGenerate, 6000); },
        };
    }

    /** Whether an AI can do what this action needs on a thing with these facts; undefined when it needs none of its own, or that is not known. */
    private aiAnswer(id: string, facts: ReadonlySet<MenuFact>): AiJobAnswer | undefined {
        const job = aiJobFor(id, facts);
        const known = job ? this.aiFacts.current() : null;
        return job && known ? answerJob(job, known) : undefined;
    }

    private shortInput(openAll: () => void): Omit<ShortMenuInput, 'openOffer'> {
        const m = this.t.pluginMenu;
        return {
            touch: Platform.isMobile,
            text: { onComputer: m.onComputer, nextStep: m.nextStepRow, turnOn: m.turnOnRow, setUp: m.setUpRow, more: m.more, allActions: m.allActions, waiting: m.waiting },
            stars: favouriteIds(this.settings),
            waiting: this.waitingRow(),
            openAll,
            tellComputer: (title) => { new Notice(m.computerStep.replace('{action}', () => title), 10000); },
        };
    }

    private waitingRow(): { count: number; open: () => void } | null {
        const count = this.waitingStore?.snapshot()?.count ?? 0;
        return count > 0 ? { count, open: () => openWaitingPage(this) } : null;
    }

    private openMenuOffer({ id, title }: Pick<MenuOfferRow, 'id' | 'title'>, run: () => void): void {
        const def = ACTION_BY_ID.get(id);
        const job = aiJobOfMain(id);
        if (!def || !job) return;
        new MenuOfferModal(this.app, this.t, {
            title,
            description: this.t.features[def.feature].desc,
            state: async () => {
                await this.aiFacts.refresh();
                const facts = this.aiFacts.current();
                const answer = facts ? answerJob(job, facts) : null;
                return {
                    off: isFeatureEnabled(this.settings, def.feature) ? null : this.t.features[def.feature].label,
                    ai: answer === null ? this.t.pluginMenu.offer.unknown : answer.now === null ? jobNeedText(this.t, answer) : null,
                };
            },
            turnOn: () => new FeatureActivationModal(this.app, this, id).open(),
            openSettings: () => openSettingsPage(this, 'your-ai'),
            run,
            hide: async () => {
                const before = this.settings.menuHiddenOffers;
                this.settings.menuHiddenOffers = [...new Set([...before, id])];
                try { await saveSettingsData(this, this.settings); return true; } catch (e) {
                    logger.warn('Menu', 'Could not keep the choice', e);
                    this.settings.menuHiddenOffers = before;
                    return false;
                }
            },
        }).open();
    }

    private menuHost(): MenuHost {
        // Asked only when an action needs it, once per menu: it lists the notes of the vault
        let known: ((kind: RequirementKind) => boolean) | null = null;
        const vaultHas = (kind: RequirementKind): boolean => (known ??= this.activeRequirement())(kind);
        // What a note must be is the menu plan's question (it knows the clicked file); what the vault must have is asked here.
        const ready = this.availabilityWith((kind) => (kind === 'vault' || kind === 'semantic-search' ? vaultHas(kind) : true));
        return {
            app: this.app,
            settings: this.settings,
            offered: (def, facts) => ready(def).state === 'ready' && this.aiAnswer(def.id, facts)?.now !== null,
            missing: (id, facts) => {
                const def = ACTION_BY_ID.get(id);
                if (!def || this.settings.menuHiddenOffers.includes(id)) return null;
                const { state } = ready(def);
                if (state === 'feature-off') return 'off';
                return state === 'ready' && this.aiAnswer(id, facts)?.now === null ? 'setup' : null;
            },
            // What the meeting pipeline knows is on the computer that runs it
            onComputer: (id) => {
                const def = ACTION_BY_ID.get(id);
                return Platform.isMobile && def !== undefined && isFeatureEnabled(this.settings, def.feature) && (def.platform === 'desktop' || (def.feature === 'plaud-import' && !(id === 'review-meeting-actions' ? this.meetingActions : this.plaudImport)));
            },
            rowName: (id, facts, target) => {
                const key = rowNameKey(id, facts, { marked: target?.kind === 'editor' && target.selection.trim() !== '', several: target?.kind === 'files' });
                return key ? this.t.pluginMenu.rows[key] : null;
            },
            label: (id) => actionName(this.t, id),
            touch: Platform.isMobile,
            rolesOf: (file) => resolveRoles({ kind: 'file', path: file.path, extension: file.extension, frontmatter: this.app.metadataCache.getFileCache(file)?.frontmatter ?? null }, this.settings),
            knowledgeOf: (file) => ({ marks: this.textMarks.of(file), namesWaiting: this.plaudImport?.names.namesWaitFor(file.path) ?? false }),
            acceptsFile: (id, file) => acceptsTarget(id, 'file', file),
            runOnFile: (id, file) => runAction(this, id, { kind: 'file', file }, this.runContext()),
            runOnOpen: (id, file, selection) => this.runOnActive(id, file, selection),
            runOpening: (id, file) => {
                void openThenRun(this.app, file, { editing: needsEditing(this.app, id), ready: () => commandReady(this.app, id) }, () => this.runOnActive(id, file))
                    .then((r) => { if (!r.ok) new Notice(r.error === 'run-failed' ? this.t.messages.failedToGenerate : this.t.pluginMenu.staleTarget, 6000); });
            },
            runCommand: (id) => runAction(this, id, { kind: 'active' }, this.runContext()),
            stale: () => { new Notice(this.t.pluginMenu.staleTarget, 6000); },
        };
    }

    public async showTagNetwork(): Promise<void> {
        const statusNotice = new Notice(this.t.messages.buildingTagNetwork, 0);
        try {

            const files = this.getNonExcludedMarkdownFiles();
            await this.tagNetworkManager.buildTagNetwork(files);
            const networkData = this.tagNetworkManager.getNetworkData();

            statusNotice.hide();

            if (!networkData.nodes.length) {
                new Notice(this.t.messages.noTagsInVault, 3000);
                return;
            }

            if (!networkData.edges.length) {
                new Notice(this.t.messages.noTagConnections, 4000);
            }

            let leaf = this.app.workspace.getLeavesOfType(TAG_NETWORK_VIEW_TYPE)[0];
            let needsNewLeaf = false;

            if (leaf) {
                // Leaf exists — push fresh data and re-render
                const view = leaf.view as TagNetworkView;
                if (view && 'updateNetworkData' in view) {
                    view.updateNetworkData(networkData);
                    void this.app.workspace.revealLeaf(leaf);
                } else {
                    // View is invalid, close it and recreate
                    leaf.detach();
                    needsNewLeaf = true;
                }
            } else {
                needsNewLeaf = true;
            }

            if (needsNewLeaf) {
                const newLeaf = this.app.workspace.getRightLeaf(false);
                if (!newLeaf) {
                    throw new Error('Failed to create new workspace leaf');
                }

                await newLeaf.setViewState({
                    type: TAG_NETWORK_VIEW_TYPE,
                    active: true
                });

                // After creating the view, pass the network data
                const createdLeaf = this.app.workspace.getLeavesOfType(TAG_NETWORK_VIEW_TYPE)[0];
                if (createdLeaf) {
                    const view = createdLeaf.view as TagNetworkView;
                    if (view && 'updateNetworkData' in view) {
                        view.updateNetworkData(networkData);
                    }
                }
                // The leaf just made, not the one looked up before it existed.
                leaf = createdLeaf ?? newLeaf;
            }

            void this.app.workspace.revealLeaf(leaf);
        } catch (error) {
            logger.error('Core', 'Tag network error', error);
            new Notice(this.t.messages.failedToBuildNetwork + ': ' + (error instanceof Error ? error.message : String(error)), 4000);
        } finally {
            statusNotice.hide();
        }
    }

    public async showConfirmationDialog(message: string): Promise<boolean> {
        return new Promise((resolve) => {
            const modal = new ConfirmationModal(
                this.app,
                this.t.modals.warning,
                message,
                () => resolve(true),
                this
            );
            modal.onClose = () => resolve(false);
            modal.open();
        });
    }

    /**
     * Get all exclusion patterns including plugin-managed folders
     */
    public getEffectiveExcludedFolders(): string[] {
        const userExclusions = this.settings.excludedFolders || [];
        const managed = getPluginManagedFolders(this.settings);
        const result = [...userExclusions];
        for (const folder of managed) {
            if (folder && !result.includes(folder)) result.push(folder);
        }
        return result;
    }

    public getNonExcludedMarkdownFiles(): TFile[] {
        return TagUtils.getNonExcludedMarkdownFiles(this.app, this.getEffectiveExcludedFolders());
    }

    public getNonExcludedMarkdownFilesFromFolder(folder: TFolder): TFile[] {
        return TagUtils.getNonExcludedMarkdownFiles(this.app, this.getEffectiveExcludedFolders(), folder);
    }

    /** True when tags were cleared. False when nothing was (declined, nothing allowed, or the clearing failed). */
    public async clearAllNotesTags(): Promise<boolean> {
        if (this.refuseBulkWhilePaused()) return false;
        const m = this.t.messages;
        const { writable, protectedOut } = splitByProtection(this.settings.protectedFolders, this.getNonExcludedMarkdownFiles());
        if (writable.length === 0) {
            new Notice(m.clearTagsAllProtected, 6000);
            return false;
        }
        const note = (template: string) => (protectedOut.length > 0 ? plural(template, protectedOut.length) : '');
        if (await this.showConfirmationDialog(
            [plural(m.clearTagsAllNotesConfirm, writable.length), note(m.clearTagsProtectedConfirm)].filter(Boolean).join(' ')
        )) {
            try {
                const result = await this.tagOperations.clearDirectoryTags(writable);
                if (!result.success) {
                    new Notice(m.failedToClearVaultTags, 4000);
                    return false;
                }
                new Notice(protectedOut.length > 0
                    ? [plural(m.tagsClearedFrom, result.successCount), note(m.clearTagsProtectedResult)].join('. ')
                    : m.successfullyClearedAllVault, protectedOut.length > 0 ? 6000 : 3000);
                return true;
            } catch {
                new Notice(m.failedToClearVaultTags, 4000);
                return false;
            }
        }
        return false;
    }

    public async clearNoteTags(): Promise<void> {
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile) {
            new Notice('Please open a note before clearing tags', 3000);
            return;
        }

        const result = await this.tagOperations.clearNoteTags(activeFile);
        this.handleTagUpdateResult(result);
    }

    /** True, after saying why, when bulk changes must wait for the protected list to be reconciled. */
    public refuseBulkWhilePaused(): boolean {
        if (!isProtectionPaused(this.settings)) return false;
        new Notice(formatGuidance(describeError(this.t, PROTECTION_UNREADABLE_ERROR)), 9000);
        return true;
    }

    public async clearDirectoryTags(directory: TFile[]): Promise<BatchProcessResult> {
        return this.tagOperations.clearDirectoryTags(directory);
    }

    public handleTagUpdateResult(result: TagOperationResult | null | undefined, silent = false): void {
        if (!result) {
            if (!silent) { new Notice('Failed to update tags: no result returned', 3000); }
            return;
        }

        const view = this.app.workspace.getActiveViewOfType(MarkdownView);

        if (result.success) {
            if (view?.getMode() === 'source') {
                view.editor.refresh();
            }
            this.app.workspace.trigger('layout-change');
            if (!silent) { new Notice(result.message, 3000); }
        } else {
            // That no tag fitted is not a failure: the sentence says what to do
            if (!silent) { new Notice(result.message === this.t.messages.noFittingTag ? result.message : `Failed to update tags: ${result.message || 'Unknown error'}`, 6000); }
        }
    }

    public async analyzeAndTagFiles(files: TFile[]): Promise<void> {
        // One note is a command the user ran on it; more than one is bulk work.
        if (files.length > 1 && this.refuseBulkWhilePaused()) return;
        if (!files?.length) return;

        // New disciplines belong to this run: another tagging run may be going at the same time.
        const novelDisciplines = new Set<string>();

        const t = this.t.smartTag;
        const budget = computeSmartTagBudget(files.length);
        const hardMinutes = Math.round(budget.hardBudgetMs / 60_000);
        const abortController = new AbortController();

        const statusBar = createTagProgressStatusBar(this, () => {
            if (!abortController.signal.aborted) abortController.abort();
        });
        statusBar.update(0, files.length, 0);

        const startedAt = Date.now();
        const controller = new LongRunningOpController({
            softBudgetMs: budget.softBudgetMs,
            hardBudgetMs: budget.hardBudgetMs,
            expected: files.length,
            abortController,
            onSoftBudget: (elapsedMs) => {
                const msg = (t?.softBudgetNotice || 'Still tagging — {elapsed} elapsed (hard cap {hardMinutes}m)')
                    .replace('{elapsed}', formatElapsedForNotice(elapsedMs))
                    .replace('{hardMinutes}', String(hardMinutes));
                new Notice(msg, 6000);
            },
            onHardBudget: () => {
                const msg = (t?.hardCapped || 'Tagging exceeded the {budgetMinutes}-minute budget; stopped after {done} of {total} files')
                    .replace('{budgetMinutes}', String(hardMinutes))
                    .replace('{done}', String(controller.getLastProgress()))
                    .replace('{total}', String(files.length));
                new Notice(msg, 8000);
            },
        });

        let processed = 0, successful = 0;
        const failures: string[] = [];
        const failed = (file: TFile, reason: string): void => { failures.push(reason); logger.warn('Tags', `${file.path} was not tagged: ${reason}`); };
        let aborted = false;
        try {
            for (const file of files) {
                if (abortController.signal.aborted) { aborted = true; break; }
                try {
                    const content = toModelText(await this.app.vault.read(file), file.path);
                    if (!content.trim()) { processed++; controller.recordProgress(processed); statusBar.update(processed, files.length, Date.now() - startedAt); continue; }

                    // A batch of 2+ notes repeats the same instruction head within the cache TTL.
                    const result = await this.analyzeAndTagNote(file, content, { cacheTagPrefix: files.length >= 2, signal: abortController.signal, novelDisciplines });
                    // Cancelled while this note was with the provider: it is neither done nor failed.
                    if (!result.success && abortController.signal.aborted) { aborted = true; break; }

                    if (result.success) { successful++; } else { failed(file, result.message || 'Unknown error'); }
                    this.handleTagUpdateResult(result, true);
                } catch (e) {
                    // Stopped while this note was with the provider: not a failure.
                    if (abortController.signal.aborted) { aborted = true; break; }
                    failed(file, e instanceof Error ? e.message : String(e));
                    new Notice(`Error processing ${file.path}`, 4000);
                }
                processed++;
                controller.recordProgress(processed);
                statusBar.update(processed, files.length, Date.now() - startedAt);
            }

            // Also when the stop came during the last note: nothing more is written.
            if (aborted || abortController.signal.aborted) {
                const msg = (t?.cancelled || 'Tagging cancelled — {done} of {total} done')
                    .replace('{done}', String(processed))
                    .replace('{total}', String(files.length));
                new Notice(msg, 4000);
            } else {
                await this.suggestBackNovelDisciplines(novelDisciplines);
                const msg = (t?.complete || 'Tagging complete — {successful} of {total} tagged')
                    .replace('{successful}', String(successful))
                    .replace('{total}', String(files.length));
                const why = failures.length === 0 ? '' : ' ' + (t?.failedReason || '{failed} not tagged. The first reason: {reason}')
                    .replace('{failed}', String(failures.length)).replace('{reason}', () => failures[0]);
                new Notice(msg + why, why ? 10000 : 4000);
            }
        } catch {
            new Notice('Failed to complete batch processing', 4000);
        } finally {
            controller.dispose();
            statusBar.dispose();
        }
    }

    public async analyzeAndTagCurrentNote(): Promise<void> {
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile) {
            new Notice('Please open a note before analyzing', 3000);
            return;
        }

        const content = toModelText(await this.app.vault.read(activeFile), activeFile.path);
        if (!content.trim()) {
            new Notice('Cannot analyze empty note', 3000);
            return;
        }

        const novelDisciplines = new Set<string>();
        try {
            const result = await this.analyzeAndTagNote(activeFile, content, { novelDisciplines });
            this.handleTagUpdateResult(result);

            // Suggest-back novel disciplines
            await this.suggestBackNovelDisciplines(novelDisciplines);

            // Show suggestion modal if there are title or folder suggestions
            if (result.success && (result.suggestedTitle || result.suggestedFolder)) {
                await this.showSuggestionModal(activeFile, result.suggestedTitle, result.suggestedFolder);
            }
        } catch {
            new Notice('Failed to analyze note. Please check console for details.', 4000);
        }
    }

    /**
     * Analyzes note content and applies tags using taxonomy-based approach
     * @param file - File to analyze and tag
     * @param rawContent - Note content to analyze
     * @param options - Optional settings including folder scope
     */
    public async analyzeAndTagNote(
        file: TFile,
        rawContent: string,
        options?: {
            folderScope?: string;
            onProgress?: (phase: string) => void;
            /** Send the batch-stable instruction head as a cacheable prefix. Set by multi-note batches only; a one-off tag would pay the cache-write premium for nothing. */
            cacheTagPrefix?: boolean;
            /** Cancel or the batch's time budget: once aborted, nothing more is written. */
            signal?: AbortSignal;
            /** Where this run collects disciplines that are not in the taxonomy yet. */
            novelDisciplines?: Set<string>;
        }
    ): Promise<TagOperationResult> {
        const onProgress = options?.onProgress;
        try {
            let tags: string[];
            let suggestedTitle: string | undefined;
            let suggestedFolder: string | undefined;

            // What is kept for later is not what the note is about
            const content = toModelText(rawContent, file.path).trim();
            if (!content) {
                return { success: false, message: 'Cannot analyze empty note' };
            }

            onProgress?.('Reading vault taxonomy…');
            // Get taxonomy from config service
            const taxonomyPrompt = await this.configService.getTaxonomyForPrompt();
            const excludedTags = await this.configService.getExcludedTags();

            // Build folder context if scope provided
            let folderContext: FolderContext | undefined;
            if (options?.folderScope) {
                folderContext = buildFolderContext(this.app, options.folderScope);
                logger.debug('Core', 'Folder scope: ' + options.folderScope);
                logger.debug('Core', 'Folder context:', folderContext);
            }

            // Build the prompt with optional folder context
            const parts = buildTaxonomyTagPromptParts(
                content,
                taxonomyPrompt,
                this.settings.maxTags,
                this.settings.language,
                folderContext
            );

            onProgress?.('Analysing note with AI…');
            // Get tags from LLM — routed through the Azure fast/triage
            // deployment when configured (Phase 3), else the main service.
            const taggingService = await this.getTaggingService();
            if (options?.signal?.aborted) {
                return { success: false, message: 'Tagging cancelled' };
            }
            const stop = options?.signal ? { signal: options.signal } : {};
            const response = await withBusyIndicator(this, () => options?.cacheTagPrefix
                ? taggingService.generateTags(parts.prompt, { stablePrefix: parts.stablePrefix, label: 'tagging', ...stop })
                : taggingService.generateTags(joinPromptParts(parts.stablePrefix, parts.prompt), { label: 'tagging', ...stop }));

            if (!response.success || !response.tags) {
                return { success: false, message: response.error || 'Failed to generate tags' };
            }

            // Cancelled while the provider had it: no further calls either.
            if (options?.signal?.aborted) {
                return { success: false, message: 'Tagging cancelled' };
            }

            // Format tags
            tags = TagUtils.formatTags(response.tags);
            // Nothing came back: say what to do, not what the check missed
            if (tags.length === 0) return { success: false, message: this.t.messages.noFittingTag };

            // Taxonomy guardrail: validate theme & discipline
            let taxonomy;
            if (this.settings.enableTaxonomyGuardrail) {
                onProgress?.('Validating against taxonomy…');
                taxonomy = await this.configService.getTaxonomy();
                if (options?.signal?.aborted) {
                    return { success: false, message: 'Tagging cancelled' };
                }
                const guardrailResult = await this.taxonomyGuardrailService.validateTags(
                    tags, taxonomy, this.llmService, options?.signal
                );
                if (options?.signal?.aborted) {
                    return { success: false, message: 'Tagging cancelled' };
                }

                if (!guardrailResult.success) {
                    logger.debug('Core', 'Guardrail failed:', guardrailResult.error);
                    return { success: false, message: guardrailResult.error || this.t.messages.taxonomyGuardrailSkipped };
                }

                tags = guardrailResult.tags;

                // Collect novel disciplines for batch suggest-back
                if (guardrailResult.discipline.classification === 'novel') {
                    options?.novelDisciplines?.add(guardrailResult.discipline.resolved);
                }

                logger.debug('Core', 'Guardrail result:', {
                    theme: guardrailResult.theme,
                    discipline: guardrailResult.discipline,
                    usedLLMRepair: guardrailResult.usedLLMRepair
                });
            }

            // Enforce tag constraints (maxTags, dedup) — always runs, even without taxonomy guardrail
            // Topic validation only runs when taxonomy is available
            const enforcement = this.taxonomyGuardrailService.enforceTagConstraints(tags, {
                maxTags: this.settings.maxTags,
                taxonomy
            });
            tags = enforcement.data;

            if (enforcement.issues.length > 0) {
                logger.debug('Core', 'Tag enforcement:', enforcement.issues);
            }

            // Filter out excluded tags (only topics at positions 2+, never theme/discipline)
            const excludedSet = new Set(excludedTags.map(t => t.toLowerCase()));
            tags = tags.filter((tag, index) => {
                if (index < 2) return true;
                return !excludedSet.has(tag.toLowerCase());
            });

            // Capture title and folder suggestions
            suggestedTitle = response.suggestedTitle;
            suggestedFolder = response.suggestedFolder;

            logger.debug('Core', 'Generated tags:', tags);
            logger.debug('Core', 'Suggested title:', suggestedTitle);
            logger.debug('Core', 'Suggested folder:', suggestedFolder);

            if (tags.length === 0) {
                return { success: false, message: this.t.messages.noFittingTag };
            }

            // The provider calls above cannot be recalled; their answer is dropped if the user has cancelled since.
            if (options?.signal?.aborted) {
                return { success: false, message: 'Tagging cancelled' };
            }

            // Update the note with tags
            const result = await TagUtils.updateNoteTags(
                this.app,
                file,
                tags,
                [],
                false,
                this.settings.replaceTags
            );

            // Add suggestions to result
            result.suggestedTitle = suggestedTitle;
            result.suggestedFolder = suggestedFolder;

            logger.debug('Core', 'Update result:', result);

            return result;
        } catch (error) {
            return {
                success: false,
                message: error instanceof Error ? error.message : 'Unknown error occurred'
            };
        }
    }

    /**
     * Suggest-back novel disciplines: append unique new disciplines to taxonomy.md
     * Called after single-note or batch tagging completes.
     */
    private async suggestBackNovelDisciplines(novel: ReadonlySet<string>): Promise<void> {
        if (novel.size === 0) return;
        if (!this.settings.autoAddNovelDisciplines) return;

        const entries = Array.from(novel).map(name => ({
            name,
            description: `Auto-discovered from note content`,
            useWhen: `Content related to ${name}`
        }));

        const added = await this.configService.appendDisciplines(entries);

        if (added > 0) {
            const names = Array.from(novel).slice(0, 3).join(', ');
            const suffix = novel.size > 3 ? '...' : '';
            new Notice(`${this.t.messages.novelDisciplinesAdded}: ${names}${suffix}`, 6000);
        }
    }

    /**
     * Shows the suggestion modal and applies user-selected changes
     */
    public async showSuggestionModal(file: TFile, suggestedTitle?: string, suggestedFolder?: string): Promise<void> {
        if (!suggestedTitle && !suggestedFolder) {
            return;
        }

        return new Promise((resolve) => {
            const modal = new SuggestionModal(
                this.app,
                this.t,
                file,
                suggestedTitle || '',
                suggestedFolder || '',
                (result: SuggestionResult | null) => { void (async () => {
                    if (result) {
                        await this.applySuggestions(file, result);
                    }
                    resolve();
                })(); }
            );
            modal.open();
        });
    }

    /**
     * Applies the user-selected title and folder suggestions
     */
    private async applySuggestions(file: TFile, suggestions: SuggestionResult): Promise<void> {
        try {
            const source: SuggestionSource = { path: file.path, name: file.name, parentPath: file.parent?.path || '' };
            const result = await applySuggestionPlan(this.suggestionApplyPort(file), source, suggestions);
            if (!result.ok) {
                if (result.error === 'suggestion-collision') {
                    new Notice(this.t.messages.fileAlreadyExists || 'A file with that name already exists', 4000);
                } else if (result.error === 'suggestion-protected') {
                    new Notice(this.t.messages.protectedNoteNotModified, 6000);
                } else {
                    new Notice(this.t.messages.failedToApplySuggestions || 'Failed to apply suggestions', 4000);
                }
                return;
            }
            new Notice(this.t.messages.suggestionsApplied || 'Suggestions applied successfully', 3000);
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            new Notice(`${this.t.messages.failedToApplySuggestions || 'Failed to apply suggestions'}: ${errorMessage}`, 4000);
        }
    }

    /** The vault side of `applySuggestionPlan`: each write re-checks protection at its own seam. */
    private suggestionApplyPort(file: TFile): SuggestionApplyPort {
        return {
            occupied: (path, source) => {
                const existing = this.app.vault.getAbstractFileByPath(path);
                return !!existing && existing.path !== source.path;
            },
            folderExists: (path) => this.app.vault.getAbstractFileByPath(path) instanceof TFolder,
            writable: (paths) => assertWritable(this.settings, 'rename', paths).ok,
            referrersProtected: (path) => referrersProtectedActive(this.app, path),
            createFolder: async (path) => {
                if (!assertWritable(this.settings, 'rename', [{ path, folder: false }]).ok) return 'protected';
                await this.app.vault.createFolder(path);
                return 'created';
            },
            renameFile: async (source, newPath) => {
                const current = this.app.vault.getAbstractFileByPath(source.path);
                if (current !== file
                    || !assertWritable(this.settings, 'rename', [source.path, newPath]).ok
                    || referrersProtectedActive(this.app, source.path)) {
                    return 'protected';
                }
                await this.app.fileManager.renameFile(file, newPath);
                logger.debug('Core', `Moved or renamed file to: ${newPath}`);
                return 'renamed';
            },
        };
    }
}

function formatElapsedForNotice(ms: number): string {
    const totalSec = Math.floor(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return min > 0 ? `${min}m ${sec.toString().padStart(2, '0')}s` : `${sec}s`;
}
