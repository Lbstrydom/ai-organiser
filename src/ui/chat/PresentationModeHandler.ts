/**
 * Presentation Mode Handler
 *
 * Chat mode for building HTML slide decks. LLM generates HTML with branded CSS,
 * previewed in a sandboxed iframe. On approval, dom-to-pptx exports the rendered
 * DOM to editable PPTX. Optional Haiku brand audit applies surgical DOM fixes.
 *
 * State machine: empty → generating → preview-ready → refining → preview-ready
 *                       → error
 *                preview-ready → exporting → preview-ready
 *                              → auditing → preview-ready
 *                any → empty (discard / clear)
 */

import { checkDeckLayout } from '../../services/presentationIr/renderCheckHost';
import type { RenderCheckResult } from '../../services/presentationIr/renderChecks';
import { layoutCheckReport, applyLayoutReport, type LayoutCheckText } from '../../services/presentationIr/layoutCheckReport';
import { PREVIEW_HIDDEN_CLASS } from '../components/SlideIframePreview';
import { getPresentationOutputFullPath } from '../../core/settings';
import { Notice, Platform, TFile } from 'obsidian';
import type { Translations } from '../../i18n/types';
import type {
    ChatModeHandler, ChatMode, ModalContext, SendResult,
    ActionDescriptor, ActionCallbacks,
    StreamingCallbacks, StreamingResult,
} from './ChatModeHandler';
import { pluginContext, summarizeText } from '../../services/llmFacade';
import type { LLMFacadeContext } from '../../services/llmFacade';
import {
    type PresentationPhase,
    type SelectionScope, type EditMode, type EditFlags,
    MAX_VERSIONS, extractSlideInfo, runStructureChecks, computeQualityScore,
    migratePresentationSession, classifyReliability,
} from '../../services/chat/presentationTypes';
import { runBrandAudit, generateDeckIr, refineDeckIr, buildHtmlFromDeckIr, type DeckHtmlOptions } from '../../services/chat/presentationHtmlService';
import type { ExportTheme } from '../../services/export/exportTheme';
import { houseStyleOptions } from '../../services/presentationIr/houseStyleRender';
import type { SlideDeckIr } from '../../services/presentationIr/slideIr';
import { validateDeckIr } from '../../services/presentationIr/slideIr';
import type { Result } from '../../core/result';
import type { EvidenceSpan, ConsultantStoryboard } from '../../services/presentationIr/consultantStoryboard';
import { validateStoryboard } from '../../services/presentationIr/consultantStoryboard';
import { storyboardToMarkdown } from '../../services/presentationIr/dotDashSerializer';
import { markdownToStoryboard } from '../../services/presentationIr/dotDashParser';
import { outlineTitle } from '../../services/presentationIr/outlineTitle';
import { otherKind, outlineKindFor, type OutlineKind } from '../../services/presentationIr/outlineKind';
import { leftOutOf } from '../../services/presentationIr/outlineCoverage';
import { cutLine, gatherOutlineSources, leftOutLine } from '../../services/chat/outlineSources';
import { rememberOutlineCatalogue, outlineCatalogueFor } from '../../services/chat/outlineCatalogStore';
import { nextSpanId } from '../../services/presentationIr/evidenceCatalog';
import { runStoryboardStage, buildDeckFromStoryline, reviseStoryboard, looksLikeBuildCommand } from '../../services/chat/consultantStoryboardPipeline';
import { buildStorylineDeck, checkDirectDeck, repairStoryline, type StorylineBuildResult } from '../../services/chat/slideDesignerStage';
import { roundsAllowed } from '../../services/presentationIr/autoRepair';
import type { StoryboardStageResult } from '../../services/chat/consultantStoryboardPipeline';
import { keepIfBetter } from '../../services/presentationIr/keepIfBetter';
import { irPatternVocabulary } from '../../services/presentationIr/patternBlocks';
import { resolvePolicy, type PresentationFeaturePolicy, type PlanMode } from '../../services/presentationIr/featurePolicy';
import { actionsFor, type Finding } from '../../services/presentationIr/findings';
import type { DesignerLlm } from '../../services/presentationIr/designerPass';
import { maxStoryboardSlides } from '../../services/presentationIr/storyboardService';
import { classifyStorylineNote } from '../../services/chat/storylineNote';
import { applyNoteEdit } from '../../services/noteEdit/applyNoteEdit';
import { settingForRole, type PresentationRole, type ResolvedRole, type Independence } from '../../services/presentationIr/presentationModelResolver';
import { routeRole, type DowngradeReason } from '../../services/llm/optionCapabilities';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { assertWritable } from '../../core/protectedPaths';
import type { Fidelity } from '../../services/types';
import { buildStoryboardJudge } from '../../services/chat/consultantCriticService';
import type { StoryboardJudge, StructuralAuditResult } from '../../services/chat/consultantAuditService';
import { resolveSlideRole } from '../../services/presentationIr/slideRoles';
import { CloudLLMService } from '../../services/cloudService';
import { resolveStoryboardModelOverride } from './presentation/speedPillModel';
import { chosenAzureClaudeIds } from '../../core/modelCatalog';
import { resolveProviderConnection } from '../../services/apiKeyHelpers';
import type { AdapterType } from '../../services/adapters';
import { ResearchSearchService } from '../../services/research/researchSearchService';
import { PolishSelectorModal, type PolishSubmit } from '../modals/PolishSelectorModal';
import { refineDeckIrSelective, parseRefineErrorCode } from '../../services/chat/refineDeckIrSelective';
import { withProgressResult } from '../../services/progress';
import { ok, err } from '../../core/result';
import { renderCreatePanel } from './presentation/CreatePanel';
import { PresentationSourceService, DEFAULT_CREATION_CONFIG } from '../../services/chat/presentationSourceService';
import { CreationSourceController } from '../../services/chat/creationSourceController';
import { computeSourceBudgetChars } from '../../services/chat/presentationSourceBudget';
import { parseSearchCommand } from '../../services/chat/searchCommand';
import type { CreationConfig, PromptSource, QualityFinding } from '../../services/chat/presentationTypes';
import { runFastScan, deduplicateFindings } from '../../services/chat/presentationQualityService';
import { sanitizePresentation } from '../../services/chat/presentationSanitizer';
import { LongRunningOpController } from '../../services/longRunningOp/progressController';
import {
    GENERATION_SOFT_BUDGET_MS, GENERATION_HARD_BUDGET_MS,
    REFINEMENT_SOFT_BUDGET_MS, REFINEMENT_HARD_BUDGET_MS,
} from '../../services/chat/presentationConstants';
import {
    isBrandAvailable, isOnBrandAvailable, resolveTheme,
    type BrandTheme,
} from '../../services/chat/brandThemeService';
import { extractDeckTitle, countSlides, buildWebSearchGroundingPrompt, GROUNDED_QUERY_MAX_CHARS } from '../../services/prompts/presentationChatPrompts';
import type { WebSearchGroundingFn } from '../../services/chat/presentationSourceService';
import { getMaxContentCharsForModel, truncateAtBoundary } from '../../services/tokenLimits';
import { logger } from '../../utils/logger';
import type { ProjectConfig } from '../../services/chat/projectService';
import { registerPresentationTarget, unregisterPresentationTarget } from './presentation/presentationCommandRegistry';
import { PresentationThemeResolver } from './presentation/presentationThemeResolver';
import { PresentationExporter } from './presentation/presentationExporter';
import { openSettingsSection } from '../../utils/noticeUtils';
import { brandFileStamp, brandGuidelinesPath } from '../../services/export/brand/brandAssets';
import { resolveBrandRenderContext, type ResolvedBrandAssets, listDeckBrandIconNames, resolveDeckBrandIcons } from '../../services/export/brand/brandRenderContext';
import { collectDeckIconPlacements } from '../../services/presentationIr/deckIconConcepts';
import type { BrandIconSet } from '../../services/presentationIr/iconRegistry';
import { EditScopeController } from './presentation/editScopeController';
import { PresentationDeckStore } from './presentation/presentationDeckStore';
import { PresentationCanvasView } from './presentation/presentationCanvasView';
import { PresentationRunController, type RunToken } from './presentation/presentationRunController';
import { azureCapabilityModel, mainCapabilityModel } from '../../services/azure/azureModelSync';

/** A search query is one line, but a model that thinks spends the same budget on it first. */
const GROUNDER_OUTPUT_TOKENS = 4096;

/** Bundled params for the runGenerate/runRefine helpers — keeps method
 *  signatures under the max-param lint threshold. */
interface RunContext {
    ctx: ModalContext;
    streamCb: StreamingCallbacks;
    abort: AbortController;
    llmCtx: LLMFacadeContext;
    theme: BrandTheme;
    effectiveQuery: string;
    history: string;
    originalQuery: string;
    noteContent: string | undefined;
    /** `fidelity` of the last successful storyboard generation call; the independent critic is compared against it (llm-option-fidelity D3). */
    generatorFidelity?: Fidelity;
    /** True once this run has shown its single critic notice. */
    criticNoticeShown?: boolean;
}

/** Where a role runs. `downgrade` is set when the reviewer could not run on another model and ran on main; `chosen` = the user picked it. */
interface RoleRun {
    context: LLMFacadeContext;
    modelOverride: string;
    downgrade?: { reason: DowngradeReason; chosen: boolean; ranOn: 'main'; provider: string; model: string };
}

/** The parts of a saved outline that belong to its kind; anything unreadable is left out, and the outline opens as before there were two. */
function restoredOutlineKind(p: { kind?: unknown; draft?: unknown; chat?: unknown; other?: unknown }): { kind?: OutlineKind; draft?: { brief: string; length: number }; chat?: string; other?: { storyboard: ConsultantStoryboard; chat: string } } {
    if (p.kind !== 'summarise' && p.kind !== 'persuade') return {};
    const d = p.draft as { brief?: unknown; length?: unknown } | null | undefined;
    const o = p.other as { storyboard?: unknown; chat?: unknown } | null | undefined;
    const other = o && typeof o === 'object' ? validateStoryboard(o.storyboard) : null;
    return {
        kind: p.kind,
        ...(d && typeof d.brief === 'string' && typeof d.length === 'number' ? { draft: { brief: d.brief, length: d.length } } : {}),
        ...(typeof p.chat === 'string' ? { chat: p.chat } : {}),
        ...(other?.ok && typeof o?.chat === 'string' ? { other: { storyboard: other.value, chat: o.chat } } : {}),
    };
}

/** The saved storyline note no longer holds what was written to it. */
const STORYLINE_EDITED = 'storyline-edited';

/** One designer batch call (8 slides at most); the same order as an IR refine. */
const DESIGNER_TIMEOUT_MS = 180_000;

/** What the chat window lends the handler (all optional, so tests can build it bare). */
export interface PresentationHandlerHooks {
    /** Redraw the input's placeholder and Send label (the Plan choice changes them). */
    refreshInput?: () => void;
    /** Show the saved presentations, from inside the create panel. */
    openSaved?: () => void;
    /** Send `text` as the person's message, with the chat's own progress and Cancel (the outline switch). */
    send?: (text: string) => void;
}

export class PresentationModeHandler implements ChatModeHandler {
    constructor(private readonly hooks: PresentationHandlerHooks = {}) {}

    readonly mode: ChatMode = 'presentation';

    // Deck state — single source of truth (TD-SSR-02 foundation). Fields are
    // mutated in place via `this.deck.*`; pushVersion + the monotonic epoch live
    // on the store. See PresentationDeckStore.
    private readonly deck = new PresentationDeckStore();

    // Brand
    private brandEnabled = false;
    private brandTheme: BrandTheme | null = null;
    /** The brand file `brandTheme` was read from; another or an edited file is read again. */
    private brandThemeStamp = '';
    private brandAvailable = false;
    /** The brand-guidelines file itself exists: the brand check reads its checklist, a template alone has none. */
    private brandFileAvailable = false;
    // F7 — live On-brand re-render scheduler (monotonic last-write-wins).
    // `brandReqId` is bumped on EVERY toggle request (incl. queued) so no stale
    // in-flight render can commit; `pendingBrand` holds the latest desired state
    // queued while a mutating op holds the lock or a render is in flight;
    // `lastRenderedBrandEnabled` is the reconcile baseline (the brand the current
    // deck.html was actually built with); `brandCheckboxEl` lets the failure
    // policy reconcile the checkbox from any path (toggle / flush / drain).
    private brandReqId = 0;
    private brandRendering = false;
    private pendingBrand: { brandEnabled: boolean; reqId: number } | null = null;
    private lastRenderedBrandEnabled = false;
    private brandCheckboxEl: HTMLInputElement | null = null;
    /** Latest ModalContext (stashed in renderContextPanel) so the run-controller
     *  release hook can flush a queued brand re-render without a ctx in scope. */
    private lastCtx: ModalContext | null = null;

    // Concurrency / run lifecycle — the single-flight lock, abort, thinking
    // sink, i18n bundle, and cancel hook now live in PresentationRunController
    // (TD-SSR-02 Phase 2). Accessed via this.run.*.

    // Single-flight guard for the per-slide polish modal: while a modal is
    // open, a second Polish click is a no-op rather than opening a duplicate
    // (audit-r2 H3). Cleared from the modal's onClose (audit-r3 H3).
    private activePolish: { modal: PolishSelectorModal } | null = null;

    // Cached slide fragment for the 1s elapsed ticker — lets the ticker
    // re-render progress without clobbering the slide-count text the
    // previous checkpoint wrote to the live region.
    private lastSlideFragment = '';

    /** Stable host for the version nav so restoreVersion can re-render it. */
    private versionNavHost: HTMLElement | null = null;

    // Project context
    private projectInstructions: string | null = null;
    private projectMemory: string[] = [];

    // Preview + filmstrip + slide-nav now live in PresentationCanvasView
    // (TD-SSR-02 Phase 5). The handler talks to the surface via this.canvas.*.

    // ── Scoped editing (slide-authoring-editing plan) ───────────────────────
    // Selection / editMode / editFlags + the chat-input accessory area now live
    // in EditScopeController (TD-SSR-02 Phase 6). The handler reads the active
    // scope from it in buildPrompt and routes element clicks into it.

    // ── Create-flow source state (slide-authoring-followup plan) ────────────
    // Lazily instantiated on first renderContextPanel call so we have access
    // to `ctx.app`. Disposed in `dispose()`. Subscription unsubscribe stored
    // for teardown when the create panel is replaced by the iframe.
    private sourceController: CreationSourceController | null = null;
    // Stateless web-search resolver (shared with the create panel's controller) so a
    // mid-conversation `/search` can pull fresh research without the panel's selection state.
    private sourceService: PresentationSourceService | null = null;
    // Web research the user added mid-conversation (via `/search`) while a DECK exists —
    // injected into the next deck refine as reference material. Storyline-phase searches
    // append directly to the pending storyboard's evidence catalog instead.
    private midConversationSources: PromptSource[] = [];
    private creationFlowEpoch = 1;
    // Deep clone so nested config (arrays/objects) can never alias the shared
    // module default — a shallow spread would let one handler mutate the default.
    private creationConfig: CreationConfig = structuredClone(DEFAULT_CREATION_CONFIG);
    /** The creation epoch whose `planMode` has been seeded from settings. Ensures
     *  the Plan pill defaults from the remembered `presentationPlanMode` ONCE per
     *  creation cycle, while a user pill click within the cycle is preserved. */
    private planModeSeededEpoch = -1;
    /** The creation epoch whose On-brand toggle has been set from `onBrandByDefault`. */
    private brandSeededEpoch = -1;
    /** The On-brand choice a restored in-review storyline was saved with: it stands over the default. */
    private restoredBrandChoice: boolean | null = null;
    private createPanelDispose: (() => void) | null = null;

    // ── Collaborators (TD-SSR-02 decomposition) ─────────────────────────────
    private readonly run = new PresentationRunController();
    private readonly themeResolver = new PresentationThemeResolver();
    private readonly exporter = new PresentationExporter();
    /**
     * Consultant mode (review gate): after the storyline note is written, the
     * catalog + note path + deck name are held here so each subsequent send either
     * REVISES the storyline (chat request / doc comments) or BUILDS the deck — all
     * without re-resolving sources or re-running any web search. Cleared on build.
     */
    // The WORKING storyline lives in memory (conversation state), not on disk. A
    // `.md` is materialized only on an explicit Save / Create-deck choice
    // (storyline-deferred-materialization). `savedNotePath` is set once Save has
    // written a file, so a later Save / revision updates it in place.
    /** Code slide-check findings of the current deck (slide designer framework); shadow ones are never shown. */
    private slideFindings: readonly Finding[] = [];
    private slideFindingsMode: PlanMode = 'storyline';

    private pendingStoryline: {
        catalog: EvidenceSpan[];
        storyboard: ConsultantStoryboard;
        storylineMarkdown: string;
        deckName: string;
        savedNotePath?: string;
        /** What was last written to `savedNotePath`: a note that differs was edited by hand and is never overwritten. */
        savedNoteMarkdown?: string;
        /** Which outline this is; absent = the persuading one (every outline saved before there were two). */
        kind?: OutlineKind;
        /** What a draft of the other kind needs: the request as sent, and the slide count. Absent = no switch. */
        draft?: { brief: string; length: number };
        /** The outline as last shown in the chat, so switching back shows it again. */
        chat?: string;
        /** The draft of the other kind, kept for the way back. */
        other?: { storyboard: ConsultantStoryboard; chat: string };
    } | null = null;
    private readonly editScope = new EditScopeController({
        getOperation: () => this.deriveOperation(),
        isLocked: () => this.run.isLocked(),
        onActiveSlide: (i) => { this.deck.activeSlideIndex = i; },
    });
    private readonly canvas = new PresentationCanvasView(this.deck, {
        onElementSelect: (event) => this.editScope.selectFromEvent(event),
    });

    // ── Phase progress ──────────────────────────────────────────────────────

    /** Centralized phase setter that bubbles a phase-specific message to the
     *  chat "Thinking…" placeholder when an async action is active.
     *  Also re-renders the edit accessory so the create panel / edit pills
     *  reflect the new operation gate (audit Item 5). */
    private setPhase(phase: PresentationPhase): void {
        this.deck.phase = phase;
        const label = this.getPhaseMessage(phase);
        if (label) this.run.setThinking(label);   // no-op when no op owns the sink
        this.editScope.render();
        this.refreshVersionNav();   // the version buttons follow the run lock
    }

    /** After an aborted op, leave the deck in a STABLE phase so the side-panel
     *  status line doesn't stay stuck on a transient "Generating slides…" /
     *  "Refining…". An existing deck returns to preview; an empty create flow
     *  returns to the create panel. */
    private resetPhaseAfterCancel(): void {
        this.setPhase(this.deck.html ? 'preview-ready' : 'empty');
    }

    /** Human-readable label per presentation phase. Returns null for phases
     *  the user shouldn't see a thinking text for. (F4 — i18n-driven, falls
     *  back to English if no op-scoped i18n bundle has been registered yet.) */
    private getPhaseMessage(phase: PresentationPhase): string | null {
        const t = this.run.translations;
        switch (phase) {
            case 'storyboarding': return t?.phaseStoryboarding ?? 'Drafting storyline…';
            case 'generating':   return t?.phaseGenerating ?? 'Generating slides…';
            case 'refining':     return t?.phaseRefining   ?? 'Refining presentation…';
            case 'auditing':     return t?.phaseAuditing   ?? 'Checking brand compliance…';
            case 'exporting':    return t?.phaseExporting  ?? 'Exporting…';
            case 'empty':
            case 'storyline-review':
            case 'preview-ready':
            case 'error':
                return null;
        }
    }

    // ── ChatModeHandler interface ───────────────────────────────────────────

    isAvailable(ctx: ModalContext): boolean {
        return !!ctx.plugin.llmService;
    }

    unavailableReason(t: Translations): string {
        return t.modals.unifiedChat.presentationUnavailable;
    }

    getIntroMessage(t: Translations): string {
        return t.modals.unifiedChat.introPresentation;
    }

    getPlaceholder(t: Translations): string {
        // Phase 1B F13: once a deck exists, placeholder pivots from
        // "describe" to "refine" so the textarea visibly signals the mode
        // has shifted from initial generation to iterative polish.
        const u = t.modals.unifiedChat;
        if (this.deck.html) return u.placeholderPresentationRefine;
        if (this.pendingStoryline) return u.placeholderPresentationOutlineReview;
        return this.creationConfig.planMode === 'storyline' ? u.placeholderPresentationOutline : u.placeholderPresentation;
    }

    /** What Send does now: draft an outline or make the slides (before any slides exist). */
    getSendLabel(t: Translations): string {
        const u = t.modals.unifiedChat;
        if (this.deck.html || this.pendingStoryline) return u.send;
        return this.creationConfig.planMode === 'storyline' ? u.sendDraftOutline : u.sendMakeSlides;
    }


    renderContextPanel(container: HTMLElement, ctx: ModalContext): void {
        const t = ctx.plugin.t.modals.unifiedChat;
        // Stash the latest ctx + register the lock-release flush so a brand
        // re-render queued mid-generation drains once the deck is free (F7).
        this.lastCtx = ctx;
        this.run.onRelease(() => { this.refreshVersionNav(); this.flushPendingBrandRerender(); });
        // Register as the active target for global commands (e.g. the
        // slide-picker command bound to Mod+Shift+S). The registry tracks all
        // live handlers + unregisters cleanly on dispose (no dangling pointer).
        registerPresentationTarget(this);

        // F3: dispose any prior SlideIframePreview BEFORE clearing the DOM.
        // Previously this was nested inside the `if (this.deck.html)` recreate
        // branch — transitions to empty / error / non-preview states cleared
        // the container without ever calling dispose(), leaking the iframe
        // + its listeners.
        // F5: same for the navigate deferral — cancel before the container
        // goes away so it doesn't fire against a stale preview.
        // Dispose the canvas widgets (preview + filmstrip + provider) + cancel
        // the pending nav before container.empty() so nothing fires against
        // detached DOM. Recreated below via canvas.mount() when a deck exists.
        this.canvas.dispose();
        // Drop the accessory container ref before container.empty() so a
        // render can't fire against detached DOM during the transition window.
        this.editScope.unbind();
        this.versionNavHost = null;
        // Tear down any prior CreatePanel subscription so resubscribing
        // below doesn't double-fire on controller events.
        if (this.createPanelDispose) {
            this.createPanelDispose();
            this.createPanelDispose = null;
        }

        container.empty();

        // Check brand availability
        this.brandFileAvailable = isBrandAvailable(ctx.app, ctx.plugin.settings);
        this.brandAvailable = isOnBrandAvailable(ctx.app, ctx.plugin.settings);

        this.seedBrandDefault(ctx);

        // Brand toggle — always shown, disabled with instructions if no file
        this.renderBrandToggle(container, ctx);

        // No deck yet — render the Create panel so the user can configure
        // sources / audience / length / speed before generating.
        if (!this.deck.html) {
            // Seed the Plan choice from the person's last choice ONCE per creation cycle
            // (a click within the cycle stands; a new set of slides re-seeds).
            if (this.planModeSeededEpoch !== this.creationFlowEpoch) {
                this.creationConfig.planMode = ctx.fullPlugin.settings.presentationPlanMode === 'storyline' ? 'storyline' : 'direct';
                this.planModeSeededEpoch = this.creationFlowEpoch;
            }
            this.ensureSourceController(ctx);
            const panelHost = container.createDiv({ cls: 'ai-organiser-pres-create-panel-host' });
            if (this.sourceController) {
                this.createPanelDispose = renderCreatePanel(panelHost, {
                    app: ctx.app,
                    plugin: ctx.fullPlugin,
                    controller: this.sourceController,
                    t,
                    getConfig: () => this.creationConfig,
                    onConfigChange: (next) => this.onCreationConfigChange(ctx, next),
                    ...(this.hooks.openSaved ? { onOpenSaved: this.hooks.openSaved } : {}),
                });
            }
        }

        if (this.deck.phase === 'empty') return;

        // Slide preview
        if (this.deck.html) {
            // Edit-flow accessory area — selection pill + mode pills + flags.
            // Sits above the iframe so the user sees the active scope before
            // they type the edit. The controller owns the stable container ref
            // for in-place re-render on state changes.
            const accessoryHost = container.createEl('div', {
                cls: 'ai-organiser-pres-accessory-host',
            });
            this.editScope.bind(accessoryHost, t);

            // Canvas body: filmstrip (left) + preview (fills). Wrapping them in a
            // horizontal row keeps the filmstrip inside the canvas grid cell, so
            // the side-rail grid template (modebar/canvas/rail/actions) is untouched.
            const canvasBody = container.createEl('div', { cls: 'ai-organiser-pres-canvas-body' });
            // Canvas view builds the preview + filmstrip into canvasBody and
            // projects the deck (refreshPreview). Canonical HTML (no data-element
            // attrs) stays in this.deck.html for prompts/exports.
            this.canvas.mount(canvasBody, {
                slidePreviewEmpty: t.slidePreviewEmpty,
                slideBgHoverTooltip: t.slideBgHoverTooltipTemplate,
                slideThumbnails: ctx.plugin.t.presentationLayout.slideThumbnails,
                slideThumbnailItem: ctx.plugin.t.presentationLayout.slideThumbnailItem,
            });
            // Checks owed to this preview (or in flight on the one it replaced) run on it now.
            this.onPreviewMounted();
        }

        // Version navigation — rendered into a stable host so restoreVersion
        // can re-render the counter + button states in place.
        this.versionNavHost = container.createEl('div', { cls: 'ai-organiser-pres-version-host' });
        this.refreshVersionNav();

        // Phase status — F4: i18n-driven instead of hardcoded English literals.
        const phaseText = this.getPhaseStatusText(t);
        if (phaseText) {
            container.createEl('div', { cls: 'ai-organiser-pres-status', text: phaseText });
        }
        if (this.deck.phase === 'error' && this.deck.lastError) {
            const el = container.createEl('div', { cls: 'ai-organiser-pres-error' });
            el.textContent = this.deck.lastError;
        }
    }

    /** A new Plan choice is remembered for next time and changes what Send says. */
    private onCreationConfigChange(ctx: ModalContext, next: CreationConfig): void {
        const planChanged = next.planMode !== this.creationConfig.planMode;
        this.creationConfig = next;
        if (!planChanged) return;
        ctx.fullPlugin.settings.presentationPlanMode = next.planMode;
        void ctx.fullPlugin.saveSettings();
        this.hooks.refreshInput?.();
    }

    /** F4: single source of truth for side-panel status text, maps phase
     *  → i18n key. Returns null for phases with no visible status line. */
    private getPhaseStatusText(t: Translations['modals']['unifiedChat']): string | null {
        switch (this.deck.phase) {
            case 'storyboarding': return t.phaseStoryboarding;
            case 'storyline-review': return t.phaseStorylineReview;
            case 'generating': return t.phaseGenerating;
            case 'refining':   return t.phaseRefining;
            case 'auditing':   return t.phaseAuditing;
            case 'exporting':  return t.phaseExporting;
            default:           return null;
        }
    }

    /**
     * SINGLE, consistent post-mutation commit — every path that produces a new
     * deck (refine / whole-deck polish / selective polish) routes through here
     * so the preview, version timeline, reliability, quality state, and phase
     * never drift between paths. (Generation interleaves a brand audit but runs
     * the same steps inline.) Fixes the prior drift where polish skipped the
     * reliability + background quality scan.
     */
    private commitDeckMutation(opts: {
        deckIr: SlideDeckIr;
        html: string;
        versionLabel: string;
        llmCtx: LLMFacadeContext;
        signal: AbortSignal;
        resetActiveSlide?: boolean;
    }): void {
        if (opts.resetActiveSlide) this.deck.activeSlideIndex = 0;
        // Slide findings describe the deck they were computed on; a refined or polished deck drops them.
        this.slideFindings = [];
        this.deck.deckIr = opts.deckIr;
        this.deck.html = opts.html;
        this.canvas.refreshPreview();
        this.deck.pushVersion(opts.versionLabel);
        this.updateReliability();
        this.runQualityCheck();
        this.editScope.clear();
        this.setPhase('preview-ready');
        void this.runBackgroundQualityScan(opts.llmCtx, opts.signal);
    }

    buildPrompt(query: string, history: string, ctx: ModalContext): Promise<SendResult> {
        if (this.run.isLocked()) {
            return Promise.resolve({ prompt: '', directResponse: ctx.plugin.t.modals.unifiedChat.presentationBusy });
        }

        return Promise.resolve({
            prompt: '',
            streamingSetup: {
                start: async (streamCb) => {
                    this.cancelActiveOperation();
                    // begin() takes the lock, mints the AbortController, and
                    // stashes the thinking sink + i18n for setPhase's lifetime.
                    const abort = this.run.begin((m) => streamCb.updateThinking?.(m), ctx.plugin.t.modals.unifiedChat);

                    // Render Cancel button in the thinking indicator so the
                    // user always has an escape hatch during long generations.
                    streamCb.showCancelButton?.(() => this.cancelActiveOperation());

                    try {
                        const llmCtx = this.getLLMContext(ctx);
                        const theme = await this.getTheme(ctx);
                        const noteContent = this.truncateNoteContent(ctx);
                        const projectPrefix = this.buildProjectContextPrefix();
                        const effectiveQuery = projectPrefix ? `${projectPrefix}\n\n${query}` : query;

                        const runCtx: RunContext = {
                            ctx, streamCb, abort, llmCtx, theme,
                            effectiveQuery, history, originalQuery: query, noteContent,
                        };
                        if (!this.deck.html) {
                            return await this.runGenerate(runCtx);
                        }
                        const selection = this.editScope.getSelection();
                        if (selection) {
                            return await this.runScopedEdit(runCtx, selection, this.editScope.getEditMode(), this.editScope.getEditFlags());
                        }
                        return await this.runRefine(runCtx);
                    } finally {
                        this.run.end(abort);
                    }
                },
            },
        });
    }

    // ── Generation + refinement (extracted to keep buildPrompt lean) ─────────

    private async runGenerate(r: RunContext): Promise<StreamingResult> {
        // Mid-conversation web research: `/search <query>` pulls fresh sources into an
        // in-progress storyline (vs. only at creation). Handled before generation routing.
        const searched = await this.tryHandleSearchCommand(r);
        if (searched) return searched;
        // Storyline-first decks draft a storyline before slides — show the right
        // phase from the start (a pending storyline that BUILDS resets to
        // 'generating' in handlePendingStoryline). Direct decks generate slides.
        this.setPhase(
            this.creationConfig.planMode === 'storyline' && !this.pendingStoryline
                ? 'storyboarding'
                : 'generating',
        );
        // Structured-IR is the only generation path: produce a typed deck IR,
        // render it to preview HTML deterministically, and keep the IR for a
        // faithful PPTX export. On failure we surface an explicit error (no
        // silent HTML fallback) so a deck is always IR-backed.
        return await this.generateIr(r);
    }

    /**
     * Mid-conversation web research. `/search <query>` (aliases `/research`, `/web`)
     * pulls fresh web sources while a storyline OR deck exists, WITHOUT re-running
     * creation: storyline-phase searches append evidence spans to the pending
     * storyboard's catalog (the next revise re-grounds with them); deck-phase searches
     * accumulate as reference material injected into the next refine. Returns a
     * confirmation result, or null for a normal (non-search) chat turn.
     */
    private async tryHandleSearchCommand(r: RunContext): Promise<StreamingResult | null> {
        const query = parseSearchCommand(r.originalQuery);
        if (!query) return null;
        // Only meaningful once iterating — a deck or a pending storyline must exist.
        if (!this.pendingStoryline && !this.deck.html) return null;
        const t = r.ctx.plugin.t.modals.unifiedChat;
        if (!this.sourceService) return { finalContent: t.slideSearchUnavailable };

        this.run.setThinking(t.slideSearching.replace('{query}', query));
        const resolved = await this.sourceService.resolve(
            [{ kind: 'web-search', ref: query }],
            { signal: r.abort.signal },
        );
        if (r.abort.signal.aborted) return { finalContent: r.ctx.plugin.t.modals.unifiedChat.generationCancelled };
        const found = resolved.usable.filter((s) => s.content.trim().length > 0);
        if (found.length === 0) return { finalContent: t.slideSearchNoResults.replace('{query}', query) };

        const settings = r.ctx.fullPlugin.settings;
        // Surface WHAT was found (result titles) so the user can direct its use — the
        // hint is only actionable if they can see the new evidence.
        const titles: string[] = [];
        for (const s of found) {
            for (const line of s.content.split('\n')) {
                const m = line.match(/^#+\s+(.+)$/);
                if (m && m[1].trim()) titles.push(m[1].trim());
            }
        }
        const count = titles.length || found.length;
        const findingsBlock = titles.length > 0 ? '\n' + titles.slice(0, 5).map((tt) => `- ${tt}`).join('\n') : '';
        const header = t.slideSearchFound.replace('{count}', String(count)).replace('{query}', query);

        if (this.pendingStoryline) {
            const provider = settings.serviceType === 'local' ? 'local' : settings.cloudServiceType;
            // New ids only: the outline's slides cite the ids that are there.
            // Searches share what the sources left of the budget, with a quarter on top so that a full source still leaves room for one.
            const old = this.pendingStoryline.catalog;
            const room = computeSourceBudgetChars(provider, mainCapabilityModel(settings)) * 1.25 - old.reduce((n, s) => n + s.text.length, 0);
            const { catalog: newSpans, cut } = gatherOutlineSources(undefined, found, Math.max(0, Math.floor(room)), nextSpanId(old));
            this.pendingStoryline.catalog = [...old, ...newSpans];
            return { finalContent: [`${header}${findingsBlock}`, cutLine(cut, t), t.slideSearchHintStoryline].filter(Boolean).join('\n') };
        }
        this.midConversationSources.push(...found);
        return { finalContent: `${header}${findingsBlock}\n${t.slideSearchHintDeck}` };
    }

    /**
     * Structured-IR generation. Returns a `StreamingResult` — success (deck
     * rendered + previewed) or an explicit error message. Never throws, never
     * falls back to raw-HTML generation (the deck is always IR-backed).
     */
    private async generateIr(r: RunContext): Promise<StreamingResult> {
        const t = r.ctx.plugin.t.modals.unifiedChat;
        // Drive the same progress UI + teardown as the streaming path so the
        // long single IR call shows live elapsed feedback (not a static spinner)
        // and the progress bar is cleared on completion.
        const controller = this.createProgressController(
            r.abort, r.streamCb, t, GENERATION_SOFT_BUDGET_MS, GENERATION_HARD_BUDGET_MS, undefined,
        );
        this.renderProgress(r.streamCb, t, 0, undefined, 0);
        const elapsedTimer = this.startElapsedTicker(controller, r.streamCb, t, undefined);
        try {
            // Capture brand intent BEFORE any async resolve (Gemini-G1) so the deck
            // commit records the brand the HTML was actually built with, even if the
            // user toggles On-brand mid-generation.
            const requestedBrand = this.brandEnabled;
            const exportTheme = await this.themeResolver.resolve(r.ctx, requestedBrand);
            const settings = r.ctx.fullPlugin.settings;

            let irResult: Result<SlideDeckIr>;
            const fromOutline = this.pendingStoryline;
            if (this.pendingStoryline) {
                // Outline review: each send either revises the outline (and returns
                // early, staying in review) or, on an exact build word, builds the
                // slides. No source re-resolution / web search.
                const res = await this.handlePendingStoryline(r);
                if ('early' in res) {
                    // Every early return stays in review (a failed read or revision too).
                    if (this.pendingStoryline) this.setPhase('storyline-review');
                    return { finalContent: res.early };
                }
                irResult = res;
            } else {
                // Resolve attached sources (notes / web-search / folders) — this is
                // what actually runs the web search — and thread them into generation.
                let sources: PromptSource[] = [];
                if (this.sourceController) {
                    // Model-aware budget so substantial sources reach generation
                    // untruncated on cloud models, instead of a flat 40K-char cap.
                    const provider = settings.serviceType === 'local' ? 'local' : settings.cloudServiceType;
                    const totalBudgetChars = computeSourceBudgetChars(provider, mainCapabilityModel(settings));
                    // Option A: ground any web-search query in the deck's attached
                    // notes + prompt before dispatching (gated; default on).
                    const groundWebSearchQuery = settings.presentationGroundWebSearch
                        ? this.buildWebSearchGrounder(r.llmCtx)
                        : undefined;
                    const resolved = await this.sourceController.resolveForSubmit({
                        signal: r.abort.signal,
                        // An outline shares the budget itself, after cleaning the sources, and says what did not fit.
                        totalBudgetChars: this.creationConfig.planMode === 'storyline' ? Number.POSITIVE_INFINITY : totalBudgetChars,
                        groundWebSearchQuery,
                        deckDescription: r.originalQuery,
                    });
                    if (resolved.ok) sources = resolved.value.usable;
                }
                if (this.creationConfig.planMode === 'storyline') {
                    // Per-deck Plan = storyline: write a grounded storyline (ghost deck)
                    // first; gate='review' opens it for sign-off and returns early.
                    const consultant = await this.runConsultantStage(r, sources);
                    if ('early' in consultant) return { finalContent: consultant.early };
                    irResult = consultant;
                } else {
                    // Same provider-aware slide cap as the storyline path (H1) — the direct
                    // IR deck is one JSON response too, so an over-large config would truncate.
                    const directProvider = settings.serviceType === 'local' ? 'local' : settings.cloudServiceType;
                    const directCappedLength = Math.min(this.creationConfig.length, maxStoryboardSlides(directProvider, mainCapabilityModel(settings)));
                    irResult = await generateDeckIr(r.llmCtx, {
                        ...(await this.brandIconOption(r.ctx, requestedBrand)),
                        userQuery: r.effectiveQuery,
                        noteContent: r.noteContent,
                        conversationHistory: r.history,
                        outputLanguage: settings.summaryLanguage,
                        targetLength: directCappedLength,
                        audience: this.creationConfig.audience,
                        sources,
                        signal: r.abort.signal,
                        patterns: irPatternVocabulary(this.featurePolicy(r.ctx, 'direct')),
                        policy: this.featurePolicy(r.ctx, 'direct'),
                        // D6: a 429 backoff surfaces as a status line in the thinking sink.
                        onRetryStatus: (seconds) => this.run.setThinking(
                            r.ctx.plugin.t.llmGateway.statusRateLimited.replace('{seconds}', String(seconds)),
                        ),
                    });
                }
            }
            if (r.abort.signal.aborted) return { finalContent: t.generationCancelled };
            // Straight to slides: the code checks run once on the finished IR (§2.5); they never change it.
            if (irResult.ok && !fromOutline && this.creationConfig.planMode !== 'storyline') {
                this.slideFindings = checkDirectDeck(irResult.value, this.featurePolicy(r.ctx, 'direct'));
                this.slideFindingsMode = 'direct';
            }
            if (!irResult.ok) {
                logger.error('Presentation', `[IR-gen] generation failed: ${irResult.error}`);
                this.setPhase('error');
                this.deck.lastError = irResult.error;
                return { finalContent: t.slideGenerateFailed.replace('{error}', irResult.error) };
            }

            const brandIcons = await this.previewIcons(r.ctx, irResult.value, requestedBrand);
            if (r.abort.signal.aborted) return { finalContent: t.generationCancelled };
            const built = buildHtmlFromDeckIr(
                irResult.value, exportTheme, r.theme.css, r.ctx.plugin.settings.summaryLanguage,
                r.ctx.plugin.t.progress.presentation.slideRenderFailed, this.renderOptions(r.ctx, exportTheme, brandIcons),
            );
            if (!built.ok) {
                logger.error('Presentation', `[IR-gen] IR→HTML render failed: ${built.error}`);
                this.setPhase('error');
                this.deck.lastError = built.error;
                return { finalContent: t.slideGenerateFailed.replace('{error}', built.error) };
            }

            this.commitNewDeck({
                ir: irResult.value,
                builtHtml: built.value,
                label: r.originalQuery,
                renderedBrandEnabled: requestedBrand,
            });
            // Built from an outline: it leaves review only now that the slides exist.
            if (fromOutline && this.pendingStoryline === fromOutline) this.pendingStoryline = null;

            if (this.brandEnabled && r.theme.auditChecklist.length > 0) {
                this.setPhase('auditing');
                await this.runAudit(r.llmCtx, r.theme, r.abort.signal);
            }

            this.runQualityCheck();
            this.setPhase('preview-ready');
            // Storyline (consultant) decks (Cluster D): route the visual quality scan
            // through the INDEPENDENT visual critic (a different model family) so the
            // layout review is independent of the generator; direct decks use main.
            let scanCtx = r.llmCtx;
            let scanModel = '';
            if (this.creationConfig.planMode === 'storyline') {
                const visual = await this.resolveRoleRun(r, 'visual_critic');
                scanCtx = visual.context;
                scanModel = visual.modelOverride;
                // A downgraded visual critic ran on main, so its independence is not established (audit R6 M1).
                if (visual.downgrade) this.announceCritic(r, visual.downgrade, 'unknown');
            }
            void this.runBackgroundQualityScan(scanCtx, r.abort.signal, scanModel);

            const title = extractDeckTitle(built.value);
            const count = countSlides(built.value);
            return { finalContent: t.slidesCreated.replace('{title}', title).replace('{count}', String(count)) };
        } catch (e) {
            if (r.abort.signal.aborted) return { finalContent: t.generationCancelled };
            const msg = e instanceof Error ? e.message : String(e);
            logger.error('Presentation', `[IR-gen] threw: ${msg}`);
            this.setPhase('error');
            this.deck.lastError = msg;
            return { finalContent: t.slideGenerateFailed.replace('{error}', msg) };
        } finally {
            // Aborted runs return early above without committing — clear the
            // transient 'generating' phase so the side-panel status line doesn't
            // linger on "Generating slides…" after cancel. (Success → already
            // 'preview-ready'; non-abort failure → 'error'; both left intact.)
            if (r.abort.signal.aborted) this.resetPhaseAfterCancel();
            window.clearInterval(elapsedTimer);
            controller.dispose();
        }
    }

    // ── Outline-first pipeline (storyboard → outline → slides) ──────────────

    /**
     * Resolve the storyboard-generator role (plan Cluster B) to the LLM context +
     * model to run it on. Default ("Main") → the modal's main context, no override.
     * A same-provider override switches the model via `modelOverride`; a cross-provider
     * choice builds a specialist `CloudLLMService`. Any gap (no key / local / missing
     * endpoint) degrades gracefully to Main. Never throws.
     */
    private async resolveRoleRun(r: RunContext, role: PresentationRole): Promise<RoleRun> {
        return this.resolveRoleRunFor(r.ctx, r.llmCtx, role);
    }

    /** `resolveRoleRun` for a build that has no RunContext (the Create slides button, a note rebuild). */
    private async resolveRoleRunFor(ctx: ModalContext, llmCtx: LLMFacadeContext, role: PresentationRole): Promise<RoleRun> {
        const r = { ctx, llmCtx };
        const plugin = r.ctx.fullPlugin;
        const s = plugin.settings;
        const { profile, resolved } = await resolveSlideRole(plugin, role, this.deck?.featurePolicy?.reviewerFamily ?? 'main');
        if (!resolved.ok) return { context: r.llmCtx, modelOverride: '' };
        const resolvedRole = resolved.value;
        const chosen = !!s.presentationModelRoles?.independentCritic;
        // A critic whose provider could not be used ran on main: say so, never a silent swap (D3).
        if (settingForRole(role) === 'independentCritic' && resolvedRole.fellBackToMain) {
            return { context: r.llmCtx, modelOverride: '', downgrade: { reason: 'provider-unavailable', chosen, ranOn: 'main', provider: profile.provider, model: profile.model } };
        }
        if (resolvedRole.warning) logger.warn('Presentation', `${role} role: ${resolvedRole.warning}`);
        // A critic with a chosen model is routed by the capability table (llm-option-fidelity D3);
        // the generator and an unchosen ("Main") critic keep the legacy path below.
        if (settingForRole(role) === 'independentCritic' && (resolvedRole.modelOverride || resolvedRole.crossProvider)) {
            return this.routeCritic(r.ctx, r.llmCtx, resolvedRole, profile, chosen);
        }
        if (!resolvedRole.crossProvider) return { context: r.llmCtx, modelOverride: resolvedRole.modelOverride };
        if (resolvedRole.provider === 'local') return { context: r.llmCtx, modelOverride: '' };
        const context = await this.specialistContext(r.ctx, resolvedRole.provider, resolvedRole.resolvedModel);
        return { context: context ?? r.llmCtx, modelOverride: '' };
    }

    /** A service of its own for a role on another provider; null when that provider is not set up. */
    private async specialistContext(ctx: ModalContext, provider: AdapterType, modelName: string): Promise<LLMFacadeContext | null> {
        const s = ctx.fullPlugin.settings;
        const connection = await resolveProviderConnection(ctx.fullPlugin, provider);
        if (!connection) return null;
        const service = new CloudLLMService({ type: provider, modelName, ...connection,
            capabilityModel: azureCapabilityModel(s, provider, modelName) }, ctx.app);
        if (s.debugMode) service.setDebugMode(true);
        return { llmService: service, settings: s };
    }

    /**
     * Route a critic whose model was chosen: per-call override, a specialist service that
     * carries the model in its own config, or an explicit downgrade onto main. Never a
     * silent swap (llm-option-fidelity D3). The decision is read from the capability table.
     */
    private async routeCritic(ctx: ModalContext, llmCtx: LLMFacadeContext, resolvedRole: ResolvedRole, profile: { provider: string; model: string }, chosen: boolean): Promise<RoleRun> {
        const downgrade = (reason: DowngradeReason): RoleRun => ({
            context: llmCtx, modelOverride: '', downgrade: { reason, chosen, ranOn: 'main', provider: profile.provider, model: profile.model },
        });
        const decision = routeRole(resolvedRole.provider, !resolvedRole.crossProvider);
        if (decision.route === 'downgrade') return downgrade(decision.reason);
        if (decision.route === 'per-call') return { context: llmCtx, modelOverride: resolvedRole.modelOverride };
        const context = await this.specialistContext(ctx, resolvedRole.provider as AdapterType, resolvedRole.resolvedModel);
        return context ? { context, modelOverride: '' } : downgrade('provider-unavailable');
    }

    /**
     * The single reviewer notice for a run, one message for the case. A reviewer the user chose that
     * ran on main is always said. With nothing chosen, a review that turned out to be independent needs
     * no notice. Without a downgrade only a `same` or `unknown` outcome is said. At most once per run.
     */
    private announceCritic(r: RunContext, downgrade: RoleRun['downgrade'], independence: Independence): void {
        if (r.criticNoticeShown) return;
        const t = r.ctx.plugin.t;
        let text = '';
        if (downgrade?.chosen) {
            text = formatGuidance(describeError(t, downgrade.reason === 'provider-unavailable' ? 'reviewer-not-set-up' : 'reviewer-cannot-switch'));
        } else if (independence !== 'different') {
            if (downgrade) text = formatGuidance(describeError(t, 'reviewer-no-other-model'));
            else text = independence === 'same' ? t.modals.unifiedChat.criticSameModel : t.modals.unifiedChat.criticUnknownModel;
        }
        if (!text) return;
        if (downgrade) logger.debug('Presentation', `reviewer ran on main: ${downgrade.reason} -> ${downgrade.provider} ${downgrade.model}`);
        r.criticNoticeShown = true;
        new Notice(text, 10000);
    }

    /** The reviewer's own call failed, so nothing was reviewed. A review on the plain main model stays silent, as before. */
    private announceReviewerFailure(r: RunContext, critic: RoleRun): void {
        if (r.criticNoticeShown || (critic.context === r.llmCtx && !critic.modelOverride && !critic.downgrade)) return;
        r.criticNoticeShown = true;
        new Notice(formatGuidance(describeError(r.ctx.plugin.t, 'reviewer-failed')), 10000);
    }

    /**
     * Keep-if-better (§5.4) for a refine or polish the user asked for: a slide group the change made
     * worse stays as it was, with the `kept-worse` notice. Off, or on any failure: the change as made.
     */
    private keepBetter(ctx: ModalContext, before: SlideDeckIr | null | undefined, after: SlideDeckIr): SlideDeckIr {
        const policy = this.deck.featurePolicy;
        if (!before || !policy?.keepIfBetter) return after;
        const kept = keepIfBetter({ baseline: before, candidate: after, policy, planMode: 'storyline', explicitRequest: true });
        if (!kept.ok) {
            logger.warn('Presentation', `keep-if-better skipped: ${kept.error}`);
            return after;
        }
        if (kept.value.kept.length > 0) {
            logger.debug('Presentation', `kept as they were: ${kept.value.kept.map((k) => `${k.slideId} (${k.reason}: ${k.blockingRuleIds.join(',')})`).join('; ')}`);
            // Name each kept slide and what held it back (plan §15 P0), then the guidance.
            const named = kept.value.kept.slice(0, 3).map((k) => {
                const i = before.slides.findIndex((sl) => sl.id === k.slideId);
                const title = i >= 0 ? before.slides[i].title : undefined;
                const what = k.blockingDetails.length > 0 ? `: ${k.blockingDetails.slice(0, 2).join('; ')}` : '';
                return `• ${ctx.plugin.t.messages.keptSlideLabel.replace('{n}', String(i + 1))}${title ? ` "${title}"` : ''}${what}`;
            });
            const more = kept.value.kept.length > 3 ? [`• ${ctx.plugin.t.messages.keptSlidesMore.replace('{count}', String(kept.value.kept.length - 3))}`] : [];
            new Notice([formatGuidance(describeError(ctx.plugin.t, 'kept-worse')), ...named, ...more].join('\n'), 12000);
        }
        return kept.value.deck;
    }

    /**
     * The outline content contract (typed lines, one per item) is on exactly when the designer is:
     * the lines exist to feed it. Off, the outline prompt, note and parse are as before. No side effect.
     */
    private outlineContract(ctx: ModalContext): { outlineItems?: true } {
        const s = ctx.fullPlugin.settings;
        const policy = resolvePolicy({ framework: s.presentationDesignerFramework === true, overrides: s.presentationDesignerOverrides }, { planMode: 'storyline' }).policy;
        return policy.designerPass ? { outlineItems: true } : {};
    }

    /** The slide designer framework's policy for a build on `planMode` (all off while the switch is off). */
    private featurePolicy(ctx: ModalContext, planMode: PlanMode): PresentationFeaturePolicy {
        const s = ctx.fullPlugin.settings;
        const resolved = resolvePolicy({ framework: s.presentationDesignerFramework === true, overrides: s.presentationDesignerOverrides }, { planMode });
        for (const d of resolved.disabled) logger.debug('Presentation', `designer framework: ${d.member} off (${d.reason})`);
        this.deck.featurePolicy = resolved.policy;
        return resolved.policy;
    }

    /** The policy for rendering and checks: the deck's resolved policy, else today's settings (no side effect). */
    private renderPolicy(ctx: ModalContext): PresentationFeaturePolicy {
        if (this.deck.featurePolicy) return this.deck.featurePolicy;
        const s = ctx.fullPlugin.settings;
        this.lastRenderPolicy = resolvePolicy({ framework: s.presentationDesignerFramework === true, overrides: s.presentationDesignerOverrides }, { planMode: 'storyline' }).policy;
        return this.lastRenderPolicy;
    }

    /** The policy the last preview was rendered with when the deck has none of its own. */
    private lastRenderPolicy: PresentationFeaturePolicy | null = null;

    /**
     * The preview render options from the resolved policy and theme (§2.1: every off value stays absent, so
     * all-off is byte-identical). Render-check markers need `renderChecks`; the tracker and the status colours
     * follow the policy and the brand's house style.
     */
    private renderOptions(ctx: ModalContext, exportTheme: ExportTheme, brandIcons: BrandIconSet): DeckHtmlOptions {
        const policy = this.renderPolicy(ctx);
        return { ...(policy.renderChecks ? { markers: true } : {}), ...houseStyleOptions(policy, exportTheme), ...(brandIcons.size ? { brandIcons } : {}) };
    }

    /** The brand icons the preview draws for `deck` (none off-brand). */
    private previewIcons(ctx: ModalContext, deck: SlideDeckIr, brandEnabled = this.brandEnabled): Promise<BrandIconSet> {
        if (!brandEnabled) return Promise.resolve(new Map());
        return resolveDeckBrandIcons(ctx.app, ctx.fullPlugin.settings, brandEnabled, deck);
    }

    /** The prompt option naming the brand folder's own icons; empty (today's prompt) when there are none. */
    private async brandIconOption(ctx: ModalContext, brandEnabled = this.brandEnabled): Promise<{ brandIcons?: string[] }> {
        if (!brandEnabled) return {};
        const names = await listDeckBrandIconNames(ctx.app, ctx.fullPlugin.settings, brandEnabled);
        return names.length ? { brandIcons: names } : {};
    }

    /** The designer's model call: the slide_designer role (default: the outline writer's model), cached prefix. */
    private async designerLlm(ctx: ModalContext, llmCtx: LLMFacadeContext, signal: AbortSignal | undefined): Promise<DesignerLlm> {
        const role = await this.resolveRoleRunFor(ctx, llmCtx, 'slide_designer');
        return async (stablePrefix, body, opts) => {
            const res = await summarizeText(role.context, body, {
                stablePrefix,
                maxTokens: opts.maxTokens,
                label: opts.label,
                signal,
                timeoutMs: DESIGNER_TIMEOUT_MS,
                disableThinking: true,
                ...(role.modelOverride ? { modelOverride: role.modelOverride } : {}),
            });
            if (!res.success || !res.content) return err(res.error || 'designer: empty response');
            return ok(res.content);
        };
    }

    /**
     * Build the slides from an approved outline under the framework policy: today's
     * deterministic build while it is off; the designer pass (with its call ceiling said
     * up front) and the code checks when it is on. A skipped designer says so once.
     */
    private async buildOutlineDeck(
        ctx: ModalContext,
        llmCtx: LLMFacadeContext,
        storyboard: ConsultantStoryboard,
        catalog: readonly EvidenceSpan[],
        signal: AbortSignal | undefined,
    ): Promise<Result<StorylineBuildResult>> {
        const policy = this.featurePolicy(ctx, 'storyline');
        const t = ctx.plugin.t.modals.unifiedChat;
        const designer = policy.designerPass ? await this.designerLlm(ctx, llmCtx, signal) : undefined;
        const built = await buildStorylineDeck(storyboard, catalog, policy, {
            designer,
            signal,
            onCallCeiling: (calls) => {
                if (calls > 0) new Notice(t.designerCallCeiling.replace('{count}', String(calls)), 6000);
            },
        });
        if (built.ok) {
            this.slideFindings = built.value.findings;
            this.slideFindingsMode = 'storyline';
            if (built.value.designerSkipped) {
                logger.warn('Presentation', `designer pass skipped: ${built.value.designerSkipped}`);
                new Notice(formatGuidance(describeError(ctx.plugin.t, 'designer-pass-skipped')), 8000);
            }
        }
        return built;
    }

    /**
     * Cluster B (D5): the storyboard GENERATOR's effective model. An explicit
     * `storyboard_generator` role override wins; otherwise the Speed pill upgrades
     * the MAIN provider (Deep=Opus, Fast=main) — but only when the generator runs on
     * the main context (a cross-provider role keeps its own model). Never the critic.
     */
    private resolveStoryboardModel(r: RunContext, gen: RoleRun): string {
        const s = r.ctx.fullPlugin.settings;
        return resolveStoryboardModelOverride({
            roleOverride: gen.modelOverride,
            isMainContext: gen.context === r.llmCtx,
            isLocal: s.serviceType === 'local',
            adapterType: s.cloudServiceType,
            speedTier: this.creationConfig.speedTier,
            mainModel: mainCapabilityModel(s),
            chosenModels: chosenAzureClaudeIds(s),
        });
    }

    /**
     * Build the independent-critic `StoryboardJudge` (plan Cluster D) bound to the
     * resolved critic role (a DIFFERENT model family from the generator, per the
     * resolver's independence invariant). Returns undefined if the critic can't be
     * resolved — the deterministic structural audit then stands alone.
     */
    private async buildCritic(r: RunContext, catalog: EvidenceSpan[], kind: OutlineKind): Promise<StoryboardJudge> {
        // The critic is a storyline step: its checklist and reviewer family come from the storyline policy.
        this.featurePolicy(r.ctx, 'storyline');
        const critic = await this.resolveRoleRun(r, 'structural_critic');
        return buildStoryboardJudge(critic.context, catalog, {
            signal: r.abort.signal,
            ...(this.deck.featurePolicy?.criticChecklist ? { criticChecklist: true } : {}),
            kind,
            outputLanguage: r.ctx.fullPlugin.settings.summaryLanguage,
            ...(critic.modelOverride ? { modelOverride: critic.modelOverride } : {}),
            getGeneratorFidelity: () => r.generatorFidelity,
            onIndependence: (independence) => this.announceCritic(r, critic.downgrade, independence),
            onFailure: () => this.announceReviewerFailure(r, critic),
        });
    }

    /**
     * Run the storyboard stage: build the evidence catalog from the resolved
     * sources, generate a grounded + audited storyboard, then either (review gate)
     * write the dot-dash storyline note for sign-off and signal an early return,
     * or (auto-build) translate straight to a deck IR. Never throws.
     */
    private async runConsultantStage(r: RunContext, sources: PromptSource[]): Promise<{ early: string } | Result<SlideDeckIr>> {
        const settings = r.ctx.fullPlugin.settings;
        const t = r.ctx.plugin.t.modals.unifiedChat;
        // Model-aware char budget so the catalog (and thus the prompt) stays bounded
        // for the configured model / Azure TPM, instead of an unbounded injection (audit H12).
        const provider = settings.serviceType === 'local' ? 'local' : settings.cloudServiceType;
        const { catalog, cut } = gatherOutlineSources(r.ctx.options.noteContent, sources, computeSourceBudgetChars(provider, mainCapabilityModel(settings)));
        // Cap the request at what this provider can emit in ONE storyboard JSON response,
        // so an over-large config can never silently overflow the model's output budget
        // and truncate ("no JSON object found"). The UI advises the same cap up front.
        const slideCap = this.outlineSlideCap(r.ctx);
        const cappedLength = Math.min(this.creationConfig.length, slideCap);
        if (cappedLength < this.creationConfig.length) {
            logger.warn('Presentation', `storyboard slide count capped ${this.creationConfig.length} → ${cappedLength} (provider ${provider} output budget)`);
        }
        // The person's own words decide the kind, never the project text in front of them.
        const kind = outlineKindFor(r.originalQuery);
        const draft = { brief: r.effectiveQuery, length: cappedLength };
        const stage = await this.draftOutline(r, catalog, kind, draft);
        if (!stage.ok) return err(stage.error);

        // The outline lives IN MEMORY (conversation state) until the person Saves it or
        // creates the slides; it is posted in the chat for review. Straight to slides is
        // the way to skip the review, so an outline is always reviewed.
        const chat = this.outlineForChat(t, stage.value.storyboard, stage.value.audit, catalog, kind, cutLine(cut, t));
        this.pendingStoryline = {
            catalog,
            storyboard: stage.value.storyboard,
            storylineMarkdown: stage.value.storylineMarkdown,
            deckName: outlineTitle(r.originalQuery),
            kind, draft, chat,
        };
        this.setPhase('storyline-review');
        return { early: chat };
    }

    /** The most slides the main model can write in one outline. */
    private outlineSlideCap(ctx: ModalContext): number {
        const s = ctx.fullPlugin.settings;
        return maxStoryboardSlides(s.serviceType === 'local' ? 'local' : s.cloudServiceType, mainCapabilityModel(s));
    }

    /** One draft of the outline of a kind, reviewed and (when the policy has it) repaired. */
    private async draftOutline(r: RunContext, catalog: EvidenceSpan[], kind: OutlineKind, draft: { brief: string; length: number }): Promise<Result<StoryboardStageResult>> {
        // Storyline drafting, not slide generation — surface the right phase label
        // (the side panel + thinking indicator otherwise say "Generating slides…").
        this.setPhase('storyboarding');
        const t = r.ctx.plugin.t;
        const gen = await this.resolveRoleRun(r, 'storyboard_generator');
        const judge = await this.buildCritic(r, catalog, kind);
        const stage = await runStoryboardStage(gen.context, draft.brief, catalog, {
            outputLanguage: r.ctx.fullPlugin.settings.summaryLanguage,
            ...this.outlineContract(r.ctx),
            kind,
            targetLength: draft.length,
            maxLength: this.outlineSlideCap(r.ctx),
            signal: r.abort.signal,
            intro: t.modals.unifiedChat.outlineNoteIntro,
            modelOverride: this.resolveStoryboardModel(r, gen),
            onFidelity: (f) => { r.generatorFidelity = f; },
            judge,
            onRetryStatus: (seconds) => this.run.setThinking(t.llmGateway.statusRateLimited.replace('{seconds}', String(seconds))),
        });
        return stage.ok ? ok(await this.repairOutline(r, gen, catalog, stage.value, kind)) : stage;
    }

    /**
     * The outline switch: the other kind from the same sources and request. The outline that was there is kept, so the way back is
     * instant. A failed or cancelled draft changes nothing.
     */
    private async switchOutline(r: RunContext, pending: NonNullable<PresentationModeHandler['pendingStoryline']>, usedNote: string): Promise<{ early: string }> {
        const t = r.ctx.plugin.t.modals.unifiedChat;
        const kind = otherKind(pending.kind ?? 'persuade');
        if (!pending.draft) return { early: t.outlineSwitchUnavailable };
        // Shown again as it stands now, with the edits that were made in its note
        const left = { storyboard: pending.storyboard, chat: !pending.chat ? this.outlineForChat(t, pending.storyboard, null, pending.catalog, pending.kind ?? 'persuade') : pending.chat };
        let next = pending.other;
        if (!next) {
            const stage = await this.draftOutline(r, pending.catalog, kind, pending.draft);
            if (r.abort.signal.aborted) { this.setPhase('storyline-review'); return { early: t.generationCancelled }; }
            if (!stage.ok) { this.setPhase('storyline-review'); return { early: t.storylineReviseFailed.replace('{error}', stage.error) }; }
            next = { storyboard: stage.value.storyboard, chat: this.outlineForChat(t, stage.value.storyboard, stage.value.audit, pending.catalog, kind) };
        }
        pending.other = left;
        pending.kind = kind;
        pending.storyboard = next.storyboard;
        pending.storylineMarkdown = storyboardToMarkdown(next.storyboard, { kind, intro: t.outlineNoteIntro });
        pending.chat = next.chat;
        r.streamCb.updateMessage?.(next.chat);   // shown with the change itself, before the note is written: closing now loses nothing
        const syncNote = await this.syncOutlineNote(r.ctx, pending);
        this.setPhase('storyline-review');
        return { early: [usedNote, syncNote, next.chat].filter(Boolean).join('\n\n') };
    }

    /**
     * The storyline round (§2.2 step 4), only with `autoRepair` including storyline: one author
     * call fixes the verifiable findings, kept only if code finds it better. The revised outline's
     * checks are re-run without the reviewer (it is not re-called to verify a repair).
     */
    private async repairOutline(r: RunContext, gen: RoleRun, catalog: EvidenceSpan[], value: StoryboardStageResult, kind: OutlineKind): Promise<StoryboardStageResult> {
        const policy = this.featurePolicy(r.ctx, 'storyline');
        if (roundsAllowed(policy, 'storyline') === 0) return value;
        let revisedStage: StoryboardStageResult | undefined;
        const kept = await repairStoryline(value.storyboard, value.audit.findings, policy, async (sb, request, comments) => {
            const rv = await reviseStoryboard(gen.context, sb, request, comments, catalog, {
                outputLanguage: r.ctx.fullPlugin.settings.summaryLanguage,
                ...this.outlineContract(r.ctx),
                kind,
                signal: r.abort.signal,
                intro: r.ctx.plugin.t.modals.unifiedChat.outlineNoteIntro,
                modelOverride: this.resolveStoryboardModel(r, gen),
            });
            if (!rv.ok) return rv;
            revisedStage = rv.value;
            return ok(rv.value.storyboard);
        });
        return revisedStage && kept === revisedStage.storyboard ? revisedStage : value;
    }

    /** The outline as the chat shows it: the chat's own instructions, the same slides and checks as the note. */
    private outlineForChat(t: Translations['modals']['unifiedChat'], storyboard: ConsultantStoryboard, audit: StructuralAuditResult | null, catalog: readonly EvidenceSpan[], kind: OutlineKind, extra = ''): string {
        let missing = '';
        try {
            // Making a case means choosing, so only a section it does not touch at all is named there
            missing = leftOutLine(leftOutOf(catalog, storyboard).filter((l) => kind === 'summarise' || !l.points), t);
        } catch (e) {
            logger.warn('Presentation', `outline coverage failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        return storyboardToMarkdown(storyboard, { bySlide: audit?.bySlide, kind, intro: [t.outlineChatIntro, extra, missing].filter(Boolean).join('\n\n') });
    }

    /**
     * The saved outline note is the source of truth once it exists: before a revision or a
     * build, read it and take the person's edits into the working outline. `used` names the
     * note when edits were taken; an unreadable note is an error, and nothing is built from
     * the stale copy. A note that was moved or deleted drops the link and the chat copy stands.
     */
    private async adoptSavedOutlineEdits(
        ctx: ModalContext,
        pending: NonNullable<PresentationModeHandler['pendingStoryline']>,
    ): Promise<Result<{ used?: string }>> {
        if (!pending.savedNotePath) return ok({});
        const file = ctx.app.vault.getAbstractFileByPath(pending.savedNotePath);
        if (!(file instanceof TFile)) { pending.savedNotePath = undefined; return ok({}); }
        const name = (file.path.split('/').pop() ?? file.path).replace(/\.md$/, '');
        let current: string;
        try { current = await ctx.app.vault.read(file); } catch (e) {
            return err(ctx.plugin.t.modals.unifiedChat.outlineNoteUnreadable.replace('{name}', name).replace('{error}', e instanceof Error ? e.message : String(e)));
        }
        const normalise = (s: string): string => s.replace(/\r\n/g, '\n').trimEnd();
        const ours = [pending.storylineMarkdown, pending.savedNoteMarkdown ?? pending.storylineMarkdown].map(normalise);
        if (ours.includes(normalise(current))) return ok({});
        const parsed = markdownToStoryboard(current, { items: this.outlineContract(ctx).outlineItems === true });
        if (!parsed.ok) {
            return err(ctx.plugin.t.modals.unifiedChat.outlineNoteUnreadable.replace('{name}', name).replace('{error}', parsed.error));
        }
        pending.storyboard = parsed.value.storyboard;
        pending.storylineMarkdown = current;
        pending.chat = undefined; // it showed the outline before these edits
        // The note now holds what the outline is, so a later revision may update it in place.
        pending.savedNoteMarkdown = current;
        return ok({ used: name });
    }

    /**
     * Review-gate iteration: each send while a storyline is pending either BUILDS
     * the deck (a clear build/approval command) or REVISES the storyline (any other
     * message + the doc's reviewer comments) and stays in review. Builds clear the
     * pending state; revisions and failures keep it so the user can keep iterating
     * or fix the doc. `{ early }` = return this chat message now (no deck this turn).
     */
    private async handlePendingStoryline(r: RunContext): Promise<{ early: string } | Result<SlideDeckIr>> {
        const pending = this.pendingStoryline;
        const t = r.ctx.plugin.t.modals.unifiedChat;
        if (!pending) return err('no pending storyline');
        const request = r.originalQuery;

        // A saved note is the source of truth: take its edits first, or stop on an unreadable note.
        const adopted = await this.adoptSavedOutlineEdits(r.ctx, pending);
        if (!adopted.ok) return { early: adopted.error };
        if (r.abort.signal.aborted) return { early: t.generationCancelled };   // stopped or closed during the note read
        const usedNote = adopted.value.used ? t.outlineNoteEditsUsed.replace('{name}', adopted.value.used) : '';

        if (looksLikeBuildCommand(request)) {
            // BUILD from the working outline (with the note's edits) and the kept catalogue.
            // Write the note copy (best-effort; the build still succeeds if it fails).
            const built = await this.buildOutlineDeck(r.ctx, r.llmCtx, pending.storyboard, pending.catalog, r.abort.signal);
            if (r.abort.signal.aborted) return { early: t.generationCancelled };
            if (!built.ok) return err(t.storylineBuildFailed.replace('{error}', built.error));
            // The outline stays pending until the slides are committed, so a cancel or a
            // failed render leaves it in review rather than losing it.
            await this.saveStorylineNote(r.ctx, pending).catch((e) =>
                logger.warn('Presentation', `[storyline] provenance copy failed: ${e instanceof Error ? e.message : String(e)}`));
            return ok(built.value.deck);
        }

        const kind = pending.kind ?? 'persuade';
        if (request.trim() === t[this.switchLabel(kind)]) return this.switchOutline(r, pending, usedNote);

        // REVISE the working outline, re-post, and stay in review. The change comes from
        // the chat message; edits in a saved note were taken in above.
        this.setPhase('storyboarding');
        const gen = await this.resolveRoleRun(r, 'storyboard_generator');
        const judge = await this.buildCritic(r, pending.catalog, kind);
        const revised = await reviseStoryboard(gen.context, pending.storyboard, request, [], pending.catalog, {
            outputLanguage: r.ctx.fullPlugin.settings.summaryLanguage,
            ...this.outlineContract(r.ctx),
            kind,
            intro: t.outlineNoteIntro,
            signal: r.abort.signal,
            modelOverride: this.resolveStoryboardModel(r, gen),
            onFidelity: (f) => { r.generatorFidelity = f; },
            judge,
            onRetryStatus: (seconds) => this.run.setThinking(
                r.ctx.plugin.t.llmGateway.statusRateLimited.replace('{seconds}', String(seconds)),
            ),
        });
        if (r.abort.signal.aborted) return { early: t.generationCancelled };
        if (!revised.ok) return { early: t.storylineReviseFailed.replace('{error}', revised.error) };
        pending.storyboard = revised.value.storyboard;
        pending.storylineMarkdown = revised.value.storylineMarkdown;
        pending.chat = this.outlineForChat(t, revised.value.storyboard, revised.value.audit, pending.catalog, kind);
        r.streamCb.updateMessage?.(pending.chat);   // as in the switch: what is shown is what is kept
        const syncNote = await this.syncOutlineNote(r.ctx, pending);
        this.setPhase('storyline-review'); // clear the transient "Drafting outline…" label
        return { early: [usedNote, syncNote, pending.chat].filter(Boolean).join('\n\n') };
    }

    /**
     * If the user already saved a .md, keep it in step with the outline shown. AUXILIARY (audit M11): a failed write must NOT
     * mis-report a successful revision as a failure. It is said in the reply (the returned line): the chat shows the outline, the note
     * does not have it yet, and the next save writes it.
     */
    private async syncOutlineNote(ctx: ModalContext, pending: NonNullable<PresentationModeHandler['pendingStoryline']>): Promise<string> {
        if (!pending.savedNotePath) return '';
        try {
            const f = ctx.app.vault.getAbstractFileByPath(pending.savedNotePath);
            if (f instanceof TFile) await this.saveStorylineNote(ctx, pending);
            else pending.savedNotePath = undefined; // moved/deleted — drop the stale link
            return '';
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            logger.warn('Presentation', `[storyline] saved-note sync failed (outline still shown): ${msg}`);
            return ctx.plugin.t.modals.unifiedChat.outlineNoteSyncFailed.replace('{error}', msg);
        }
    }

    /** The label of the switch button on an outline of `kind`; sent as the message, it is the switch. */
    private switchLabel(kind: OutlineKind): 'actionOutlineSummarise' | 'actionOutlinePersuade' {
        return kind === 'summarise' ? 'actionOutlinePersuade' : 'actionOutlineSummarise';
    }

    /** Materialize / update the outline `.md` for `pending` (the Save action, a
     *  revision, the build copy). Updates `savedNotePath` in place unless it changed since
     *  it was read (edits are taken in before every revision and build, so only an edit made
     *  meanwhile); then that note stays and a new one is written. The catalogue is kept in
     *  memory for the note, so a later build from the note keeps its sources. */
    private async saveStorylineNote(
        ctx: ModalContext,
        pending: NonNullable<PresentationModeHandler['pendingStoryline']>,
    ): Promise<string> {
        const markdown = pending.storylineMarkdown;
        let editedByHand: string | undefined;
        if (pending.savedNotePath) {
            const existing = ctx.app.vault.getAbstractFileByPath(pending.savedNotePath);
            if (existing instanceof TFile) {
                if (await this.updateStorylineNote(ctx, existing, markdown, pending.savedNoteMarkdown)) {
                    pending.savedNoteMarkdown = markdown;
                    rememberOutlineCatalogue(existing.path, pending.catalog);
                    return existing.path;
                }
                editedByHand = existing.path;
            }
        }
        const path = await this.writeStorylineNote(ctx, markdown, pending.deckName);
        pending.savedNotePath = path;
        pending.savedNoteMarkdown = markdown;
        rememberOutlineCatalogue(path, pending.catalog);
        if (editedByHand) {
            const fileName = (p: string): string => p.split('/').pop() ?? p;
            new Notice(ctx.plugin.t.modals.unifiedChat.storylineEditsKept
                .replace('{name}', fileName(editedByHand))
                .replace('{newName}', fileName(path)), 10000);
        }
        return path;
    }

    /** Storyline notes never touch a protected folder; the error says what to do next. */
    private assertStorylineWritable(ctx: ModalContext, op: 'create' | 'modify', path: string): void {
        if (assertWritable(ctx.plugin.settings.protectedFolders, op, path).ok) return;
        throw new Error(formatGuidance(describeError(ctx.plugin.t, 'protected-path')));
    }

    /** Overwrite the saved note only while it still holds `lastWritten` (or already holds
     *  `markdown`). Returns false, writing nothing new, for a note edited since. */
    private async updateStorylineNote(ctx: ModalContext, file: TFile, markdown: string, lastWritten: string | undefined): Promise<boolean> {
        this.assertStorylineWritable(ctx, 'modify', file.path);
        const normalise = (s: string): string => s.replace(/\r\n/g, '\n').trimEnd();
        const ours = [markdown, ...(lastWritten === undefined ? [] : [lastWritten])].map(normalise);
        const written = await applyNoteEdit(ctx.fullPlugin, {
            kind: 'composite',
            filePath: file.path,
            baseline: lastWritten ?? markdown,
            // Compared inside the atomic write, so an edit made meanwhile is never lost.
            recompute: (current) => ours.includes(normalise(current)) ? ok({ content: markdown }) : err(STORYLINE_EDITED),
        }, { review: false });
        if (written.ok) return true;
        if (written.error === STORYLINE_EDITED) return false;
        throw new Error(formatGuidance(describeError(ctx.plugin.t, written.error)));
    }

    /** Write the outline `.md` to the slides folder, named by the outline's short title. */
    private async writeStorylineNote(ctx: ModalContext, markdown: string, title: string): Promise<string> {
        const folder = getPresentationOutputFullPath(ctx.plugin.settings);
        // The folder setting is user text: check it before creating anything.
        this.assertStorylineWritable(ctx, 'create', `${folder}/x`);
        if (!ctx.app.vault.getAbstractFileByPath(folder)) await ctx.app.vault.createFolder(folder);
        const safe = outlineTitle(title);
        let path = `${folder}/${safe} — outline.md`;
        for (let i = 1; ctx.app.vault.getAbstractFileByPath(path) && i <= 999; i++) {
            path = `${folder}/${safe} — outline ${i}.md`;
        }
        this.assertStorylineWritable(ctx, 'create', path);
        await ctx.app.vault.create(path, markdown);
        // Auto-saved, NOT force-opened: the storyline is reviewed/iterated IN the
        // chat (it's posted as the assistant's reply); the .md is the synced
        // background artifact (survives modal close + hand-editable if the user
        // navigates to it), not a pane shoved in front of them.
        return path;
    }

    /** Polish an IR-backed deck by refining the IR (keeps it canonical). An error means
     *  nothing was committed; a cancelled or superseded run is the caller's to detect. */
    private async polishDeckIr(
        ctx: ModalContext,
        llmCtx: LLMFacadeContext,
        theme: BrandTheme,
        abort: AbortController,
        superseded: () => boolean = () => false,
    ): Promise<Result<void>> {
        if (!this.deck.deckIr) return err('polish-unavailable'); // an HTML-only session has nothing to refine
        this.runQualityCheck();
        const findings = this.deck.qualityResult?.findings ?? [];
        const polishRequest = findings.length > 0
            ? `Polish the deck. Improve clarity and fix these issues:\n${findings
                .map(f => `[${f.severity}] ${f.slideIndex !== undefined ? `Slide ${f.slideIndex + 1}: ` : ''}${f.issue} → ${f.suggestion}`)
                .join('\n')}`
            : 'Polish the deck: tighten wording, sharpen the visual hierarchy, and ensure one idea per slide. Keep the facts and the slide count unchanged.';
        const brandEnabled = this.brandEnabled;
        const exportTheme = await this.themeResolver.resolve(ctx, brandEnabled);
        const refined = await refineDeckIr(llmCtx, {
            ...(await this.brandIconOption(ctx, brandEnabled)),
            currentDeck: this.deck.deckIr,
            userRequest: polishRequest,
            outputLanguage: ctx.plugin.settings.summaryLanguage,
            signal: abort.signal,
            patterns: irPatternVocabulary(this.deck.featurePolicy),
            policy: this.exhibitPolicy(),
        });
        if (abort.signal.aborted || superseded()) return ok(undefined);
        if (!refined.ok) {
            logger.error('Presentation', `[IR-polish] failed: ${refined.error}`);
            return err('polish-failed');
        }
        const polished = this.keepBetter(ctx, this.deck.deckIr, refined.value);
        const brandIcons = await this.previewIcons(ctx, polished, brandEnabled);
        if (abort.signal.aborted || superseded()) return ok(undefined);
        const built = buildHtmlFromDeckIr(polished, exportTheme, theme.css, ctx.plugin.settings.summaryLanguage, ctx.plugin.t.progress.presentation.slideRenderFailed, this.renderOptions(ctx, exportTheme, brandIcons));
        if (!built.ok) {
            logger.error('Presentation', `[IR-polish] IR→HTML failed: ${built.error}`);
            return err('polish-failed');
        }
        this.commitDeckMutation({
            deckIr: polished,
            html: built.value,
            versionLabel: ctx.plugin.t.modals.polishSelector.versionLabelAll,
            llmCtx,
            signal: abort.signal,
        });
        return ok(undefined);
    }

    /**
     * IR refine for subsequent rounds — edits the deck IR so it stays the
     * canonical artifact (and export stays faithful). Returns a definitive
     * `StreamingResult` (success or explicit error); never falls back to a
     * raw-HTML refine. Never throws.
     */
    private async refineIr(r: RunContext): Promise<StreamingResult> {
        const t = r.ctx.plugin.t.modals.unifiedChat;
        if (!this.deck.deckIr) return { finalContent: t.slideRefineNoDeck };
        const controller = this.createProgressController(
            r.abort, r.streamCb, t, REFINEMENT_SOFT_BUDGET_MS, REFINEMENT_HARD_BUDGET_MS, undefined,
        );
        this.renderProgress(r.streamCb, t, 0, undefined, 0);
        const elapsedTimer = this.startElapsedTicker(controller, r.streamCb, t, undefined);
        try {
            const brandEnabled = this.brandEnabled;
            const exportTheme = await this.themeResolver.resolve(r.ctx, brandEnabled);
            const refined = await refineDeckIr(r.llmCtx, {
                ...(await this.brandIconOption(r.ctx, brandEnabled)),
                currentDeck: this.deck.deckIr,
                userRequest: r.effectiveQuery,
                outputLanguage: r.ctx.plugin.settings.summaryLanguage,
                signal: r.abort.signal,
                patterns: irPatternVocabulary(this.deck.featurePolicy),
            policy: this.exhibitPolicy(),
                // Mid-conversation `/search` research, if any, grounds this edit.
                extraSources: this.midConversationSources.length > 0 ? this.midConversationSources : undefined,
            });
            if (r.abort.signal.aborted) return { finalContent: t.generationCancelled };
            if (!refined.ok) {
                logger.error('Presentation', `[IR-refine] failed: ${refined.error}`);
                this.setPhase('error');
                this.deck.lastError = refined.error;
                return { finalContent: t.slideRefineFailed.replace('{error}', refined.error) };
            }
            const next = this.keepBetter(r.ctx, this.deck.deckIr, refined.value);
            const brandIcons = await this.previewIcons(r.ctx, next, brandEnabled);
            if (r.abort.signal.aborted) return { finalContent: t.generationCancelled };
            const built = buildHtmlFromDeckIr(next, exportTheme, r.theme.css, r.ctx.plugin.settings.summaryLanguage, r.ctx.plugin.t.progress.presentation.slideRenderFailed, this.renderOptions(r.ctx, exportTheme, brandIcons));
            if (!built.ok) {
                logger.error('Presentation', `[IR-refine] IR→HTML failed: ${built.error}`);
                this.setPhase('error');
                this.deck.lastError = built.error;
                return { finalContent: t.slideRefineFailed.replace('{error}', built.error) };
            }
            this.commitDeckMutation({
                deckIr: next,
                html: built.value,
                versionLabel: r.originalQuery,
                llmCtx: r.llmCtx,
                signal: r.abort.signal,
            });
            const count = countSlides(built.value);
            return { finalContent: t.slideRefineApplied.replace('{n}', String(count)) };
        } catch (e) {
            if (r.abort.signal.aborted) return { finalContent: t.generationCancelled };
            const msg = e instanceof Error ? e.message : String(e);
            logger.error('Presentation', `[IR-refine] threw: ${msg}`);
            this.setPhase('error');
            this.deck.lastError = msg;
            return { finalContent: t.slideRefineFailed.replace('{error}', msg) };
        } finally {
            if (r.abort.signal.aborted) this.resetPhaseAfterCancel();
            window.clearInterval(elapsedTimer);
            controller.dispose();
        }
    }

    private async runRefine(r: RunContext): Promise<StreamingResult> {
        // `/search <query>` mid-edit pulls fresh web research into the deck's refine
        // context (injected as reference material on the next edit) — handled first.
        const searched = await this.tryHandleSearchCommand(r);
        if (searched) return searched;
        this.setPhase('refining');
        const t = r.ctx.plugin.t.modals.unifiedChat;
        if (!this.deck.html || !this.deck.deckIr) return { finalContent: t.slideRefineNoDeck };
        // IR is the only refine path — edits the deck IR so it stays canonical
        // and the PPTX export stays faithful. Explicit error on failure (no
        // silent HTML-refine fallback).
        return await this.refineIr(r);
    }

    /** Scoped (targeted) edit path — invoked when the user has clicked an
     *  element/slide in the iframe and submitted an edit instruction. Routes to
     *  the IR slice-refine (`refineDeckIrSelective`) on the selected slide(s);
     *  the deck stays IR-backed. (Legacy HTML scoped editing — refineHtmlScoped
     *  + SlideDiffModal accept/reject + web-search context — was retired with
     *  the HTML engine; undo is via the version timeline.)
     */
    private async runScopedEdit(
        r: RunContext,
        scope: SelectionScope,
        mode: EditMode,
        _flags: EditFlags,
    ): Promise<StreamingResult> {
        this.setPhase('refining');
        const t = r.ctx.plugin.t.modals.unifiedChat;
        if (!this.deck.html || !this.deck.deckIr) return { finalContent: t.slideEditNoDeck };

        // Targeted edit is now an IR slice-refine on the selected slide(s) —
        // IR-native (the deck stays canonical) and consistent with per-slide
        // Polish. Element-level precision degrades to slide-level; undo via the
        // version timeline. (Web-search-in-scoped-edit + DOM drift detection
        // were HTML-path features dropped with the legacy engine.)
        const start = scope.slideIndex;
        const end = scope.kind === 'range' && scope.slideEndIndex !== undefined ? scope.slideEndIndex : start;
        const indices: number[] = [];
        for (let i = Math.min(start, end); i <= Math.max(start, end); i++) {
            if (i >= 0 && i < this.deck.deckIr.slides.length) indices.push(i);
        }
        if (indices.length === 0) return { finalContent: t.slideEditNoDeck };

        const elementHint = scope.kind === 'element' && scope.elementKind
            ? ` Focus the change on the ${scope.elementKind} element.` : '';
        const modeHint = mode === 'design'
            ? ' Change only the visual design / layout, not the wording.' : '';
        const instruction = `${r.effectiveQuery}${elementHint}${modeHint}`.trim();

        const controller = this.createProgressController(
            r.abort, r.streamCb, t, REFINEMENT_SOFT_BUDGET_MS, REFINEMENT_HARD_BUDGET_MS, undefined,
        );
        this.renderProgress(r.streamCb, t, 0, undefined, 0);
        const elapsedTimer = this.startElapsedTicker(controller, r.streamCb, t, undefined);
        try {
            const brandEnabled = this.brandEnabled;
            const refined = await refineDeckIrSelective(r.llmCtx, {
                ...(await this.brandIconOption(r.ctx, brandEnabled)),
                currentDeck: this.deck.deckIr,
                selections: indices.map(slideIndex => ({ slideIndex, instruction })),
                outputLanguage: r.ctx.plugin.settings.summaryLanguage,
                signal: r.abort.signal,
                patterns: irPatternVocabulary(this.deck.featurePolicy),
            policy: this.exhibitPolicy(),
            });
            if (r.abort.signal.aborted) return { finalContent: t.generationCancelled };
            if (!refined.ok) {
                logger.error('Presentation', `[IR-scoped-edit] failed: ${refined.error}`);
                this.setPhase('error');
                this.deck.lastError = refined.error;
                return { finalContent: t.slideEditFailed.replace('{error}', refined.error) };
            }
            const exportTheme = await this.themeResolver.resolve(r.ctx, brandEnabled);
            const next = this.keepBetter(r.ctx, this.deck.deckIr, refined.value);
            const brandIcons = await this.previewIcons(r.ctx, next, brandEnabled);
            // Clear or dispose during these awaits force-releases this run: re-check before committing.
            if (r.abort.signal.aborted || !this.run.owns(r.abort)) return { finalContent: t.generationCancelled };
            const built = buildHtmlFromDeckIr(next, exportTheme, r.theme.css, r.ctx.plugin.settings.summaryLanguage, r.ctx.plugin.t.progress.presentation.slideRenderFailed, this.renderOptions(r.ctx, exportTheme, brandIcons));
            if (!built.ok) {
                this.setPhase('error');
                this.deck.lastError = built.error;
                return { finalContent: t.slideEditFailed.replace('{error}', built.error) };
            }
            this.commitDeckMutation({
                deckIr: next,
                html: built.value,
                versionLabel: r.originalQuery,
                llmCtx: r.llmCtx,
                signal: r.abort.signal,
            });
            const count = countSlides(built.value);
            return { finalContent: t.slideEditApplied.replace('{n}', String(count)).replace('{drift}', '') };
        } catch (e) {
            if (r.abort.signal.aborted) return { finalContent: t.generationCancelled };
            const msg = e instanceof Error ? e.message : String(e);
            logger.error('Presentation', `[IR-scoped-edit] threw: ${msg}`);
            this.setPhase('error');
            this.deck.lastError = msg;
            return { finalContent: t.slideEditFailed.replace('{error}', msg) };
        } finally {
            if (r.abort.signal.aborted) this.resetPhaseAfterCancel();
            window.clearInterval(elapsedTimer);
            controller.dispose();
        }
    }


    /** Build a LongRunningOpController wired to the modal's streaming
     *  callbacks. Soft budget triggers the extend card; hard budget triggers
     *  abort + system notice. */
    private createProgressController(
        abort: AbortController,
        streamCb: StreamingCallbacks,
        t: Translations['modals']['unifiedChat'],
        softMs: number,
        hardMs: number,
        expected: number | undefined,
    ): LongRunningOpController {
        return new LongRunningOpController({
            softBudgetMs: softMs,
            hardBudgetMs: hardMs,
            expected,
            abortController: abort,
            onProgress: (current, exp, elapsedMs) => {
                this.renderProgress(streamCb, t, current, exp, elapsedMs);
            },
            onSoftBudget: (elapsedMs) => {
                // One-shot soft prompt. If the modal doesn't implement
                // requestBudgetExtension (optional hook), we treat it as
                // "user didn't cancel" and let generation run to the hard
                // cap — defensive per plan §6.
                if (!streamCb.requestBudgetExtension) return;
                void this.promptExtend(streamCb, t, abort, elapsedMs, softMs, hardMs);
            },
            onHardBudget: () => {
                const budgetMinutes = Math.round(hardMs / 60_000);
                streamCb.addSystemNotice(
                    t.generationHardCapped.replace('{budgetMinutes}', String(budgetMinutes)),
                );
            },
            onDispose: () => {
                // Forward dispose to the modal's cancel hook so the extend
                // card auto-dismisses. Idempotent: handle is cleared after use.
                this.run.consumeCancelHook();
            },
        });
    }

    /** Awaits the modal's extend-card and wires the result back to the
     *  abort controller. Extracted so `onSoftBudget` stays sync-looking. */
    private async promptExtend(
        streamCb: StreamingCallbacks,
        t: Translations['modals']['unifiedChat'],
        abort: AbortController,
        elapsedMs: number,
        softBudgetMs: number,
        hardBudgetMs: number,
    ): Promise<void> {
        if (!streamCb.requestBudgetExtension) return;
        const choice = await streamCb.requestBudgetExtension({
            elapsedMs,
            softBudgetMs,
            hardBudgetMs,
            // Modal registers a cancel fn; we stash so the controller's
            // dispose() (completion / hard cap) can force-dismiss the card.
            onRegisterCancelHook: (fn) => { this.run.registerCancelHook(fn); },
        });
        if (choice === 'cancel') {
            abort.abort();
            streamCb.addSystemNotice(t.generationCancelled);
        }
    }

    /** Write the split DOM progress (live-region slide count + aria-hidden
     *  elapsed). Caches the current slide fragment so the 1s elapsed ticker
     *  can update elapsed without clobbering the slide text. */
    private renderProgress(
        streamCb: StreamingCallbacks,
        t: Translations['modals']['unifiedChat'],
        current: number,
        expected: number | undefined,
        elapsedMs: number,
    ): void {
        const slideFrag = this.formatSlideFragment(t, current, expected);
        const elapsedFrag = t.presentationElapsedSeconds
            .replace('{elapsed}', String(Math.floor(elapsedMs / 1000)));
        this.lastSlideFragment = slideFrag;

        if (streamCb.updateProgressSplit) {
            streamCb.updateProgressSplit(slideFrag, elapsedFrag);
        } else {
            // Fallback: combine for modals that only implement updateThinking.
            streamCb.updateThinking?.(`${slideFrag} ${elapsedFrag}`);
        }
    }

    private formatSlideFragment(
        t: Translations['modals']['unifiedChat'],
        current: number,
        expected: number | undefined,
    ): string {
        if (current === 0) return t.presentationStarting;
        if (expected !== undefined) {
            return t.presentationProgress
                .replace('{current}', String(current))
                .replace('{expected}', String(expected));
        }
        return t.presentationProgressNoTotal.replace('{current}', String(current));
    }

    /** 1s interval that re-renders progress with the cached slide fragment +
     *  updated elapsed. Returns the interval id for cleanup. */
    private startElapsedTicker(
        controller: LongRunningOpController,
        streamCb: StreamingCallbacks,
        t: Translations['modals']['unifiedChat'],
        expected: number | undefined,
    ): number {
        return window.setInterval(() => {
            const current = controller.getLastProgress();
            this.renderProgress(streamCb, t, current, expected, controller.getElapsedMs());
        }, 1000);
    }

    getActionDescriptors(_t: Translations): ActionDescriptor[] {
        const hasDeck = !!this.deck.html;
        const ready = this.deck.phase === 'preview-ready';
        const locked = this.run.isLocked();

        // Outline review: the outline lives in memory until saved. Save outline (a note the
        // person can edit; then Open note), and Create slides as the primary action.
        if (this.pendingStoryline && !hasDeck) {
            const saved = !!this.pendingStoryline.savedNotePath;
            const label = this.switchLabel(this.pendingStoryline.kind ?? 'persuade');
            return [
                ...(this.pendingStoryline.draft && this.hooks.send
                    ? [{ id: 'switch-outline-kind', labelKey: label, tooltipKey: `${label}Tooltip`, isEnabled: !locked, requiresEditor: false }] : []),
                saved
                    ? { id: 'open-outline-note', labelKey: 'actionOpenOutline', tooltipKey: 'actionOpenOutlineTooltip', isEnabled: !locked, requiresEditor: false }
                    : { id: 'save-storyline-note', labelKey: 'actionSaveOutline', tooltipKey: 'actionSaveOutlineTooltip', isEnabled: !locked, requiresEditor: false },
                { id: 'create-deck-from-storyline', labelKey: 'actionCreateSlides', tooltipKey: 'actionCreateSlidesTooltip', isEnabled: !locked, requiresEditor: false, isDefault: true },
            ];
        }

        // Before slides exist there is nothing to act on: no slide actions at all.
        if (!hasDeck) return [];

        // One Export slides button with the two formats; Clear (the modal's own button)
        // discards the slides, so there is no second Discard. None needs an open editor.
        const enabled = ready && !locked;
        const actions: ActionDescriptor[] = [{
            id: 'export-slides',
            labelKey: 'actionExportSlides',
            tooltipKey: 'actionExportSlidesTooltip',
            isEnabled: enabled,
            requiresEditor: false,
            menu: [
                { id: 'export-html', labelKey: 'actionExportHtml' },
                { id: 'export-pptx', labelKey: 'actionExportPptx' },
            ],
        }];
        if (this.brandEnabled && this.brandFileAvailable) {
            actions.push({ id: 'check-brand', labelKey: 'actionCheckBrand', tooltipKey: 'actionCheckBrandTooltip', isEnabled: enabled, requiresEditor: false });
        }
        actions.push({ id: 'polish', labelKey: 'actionPolish', tooltipKey: 'actionPolishTooltip', isEnabled: enabled, requiresEditor: false });
        return actions;
    }

    getWaitNote(t: Translations): string | null {
        return this.pendingStoryline && !this.deck.html ? t.modals.unifiedChat.outlineBusy : null;
    }

    async handleAction(actionId: string, ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        switch (actionId) {
            case 'save-storyline-note': return this.handleSaveStorylineNote(ctx, callbacks);
            case 'switch-outline-kind': {
                if (this.run.isLocked()) { callbacks.notify(ctx.plugin.t.modals.unifiedChat.presentationBusy); return; }
                if (this.pendingStoryline) this.hooks.send?.(ctx.plugin.t.modals.unifiedChat[this.switchLabel(this.pendingStoryline.kind ?? 'persuade')]);
                return;
            }
            case 'open-outline-note': return this.openOutlineNote(ctx, callbacks);
            case 'create-deck-from-storyline': return this.handleCreateDeckFromStoryline(ctx, callbacks);
            case 'export-pptx': return this.exportPptx(ctx, callbacks);
            case 'export-html': return this.exportHtmlFile(ctx, callbacks);
            case 'check-brand': return this.handleBrandAudit(ctx, callbacks);
            case 'polish': return this.handlePolish(ctx, callbacks);
        }
    }

    /** "Save outline" (review): write the working outline as a note the person can edit
     *  (a second save updates the same note). Stays in review; Open note replaces Save. */
    private async handleSaveStorylineNote(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        const t = ctx.plugin.t.modals.unifiedChat;
        const pending = this.pendingStoryline;
        if (!pending) { callbacks.notify(t.storylineNoteRequired); return; }
        // Never beside a revision or a switch: it would write the outline that is being replaced.
        if (this.run.isLocked()) { callbacks.notify(t.presentationBusy); return; }
        const held = this.run.lock();
        try {
            // Edits made in the note since the last save are taken in first, never overwritten.
            const adopted = await this.adoptSavedOutlineEdits(ctx, pending);
            if (!adopted.ok) { callbacks.notify(adopted.error); return; }
            if (this.pendingStoryline !== pending) return;   // cleared during the read
            const path = await this.saveStorylineNote(ctx, pending);
            const name = path.split('/').pop() ?? path;
            callbacks.notify(t.storylineSaved.replace('{name}', name));
            callbacks.rerenderActions();
        } catch (e) {
            callbacks.notify(t.storylineWriteFailed.replace('{error}', e instanceof Error ? e.message : String(e)));
        } finally {
            this.run.unlock(held);
        }
    }

    /** "Open note" (review, after Save outline): on desktop the note opens in its own window
     *  beside the chat; on a phone, where the chat covers the screen, the chat closes (its
     *  state is kept) and the note opens. Create slides from this outline builds from it later. */
    private async openOutlineNote(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        const t = ctx.plugin.t.modals.unifiedChat;
        const path = this.pendingStoryline?.savedNotePath;
        const file = path ? ctx.app.vault.getAbstractFileByPath(path) : null;
        if (!(file instanceof TFile)) {
            if (this.pendingStoryline) this.pendingStoryline.savedNotePath = undefined;
            callbacks.notify(t.storylineNoteRequired);
            callbacks.rerenderActions();
            return;
        }
        if (Platform.isMobile) {
            callbacks.closeModal?.();
            await ctx.app.workspace.getLeaf(true).openFile(file);
            return;
        }
        await ctx.app.workspace.openPopoutLeaf().openFile(file);
    }

    /** "Create slides" (review): build from the working outline, with any edits in its
     *  saved note, then re-render so the create form is replaced by the preview. */
    private async handleCreateDeckFromStoryline(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        await this.buildPendingStoryboard(ctx, callbacks);
        // buildPendingStoryboard clears pendingStoryline + sets the deck on success;
        // re-render so the side panel switches from the create form to the preview.
        callbacks.rerenderContext?.();
    }

    /** Build the slides from the working outline (a saved note's edits taken in first) with
     *  the kept catalogue, commit them, then update the note copy. Shares the commit
     *  transaction with `buildFromStorylineNote` via `commitBuiltDeck`. Never throws. */
    private async buildPendingStoryboard(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        const t = ctx.plugin.t.modals.unifiedChat;
        const pending = this.pendingStoryline;
        if (!pending) { callbacks.notify(t.storylineNoteRequired); return; }
        if (this.run.isLocked()) { callbacks.notify(t.presentationBusy); return; }
        // Held from before the note is read: the edits taken in must not land in a revision that started meanwhile.
        const held = this.run.begin(() => { /* the designer pass, when on, is the only model call */ }, t);
        try {
            const adopted = await this.adoptSavedOutlineEdits(ctx, pending);
            if (!adopted.ok) { callbacks.notify(adopted.error); return; }
            // The note read is async: Clear may have come meanwhile.
            if (this.pendingStoryline !== pending || !this.run.owns(held)) return;
            const deck = await this.buildOutlineDeck(ctx, this.getLLMContext(ctx), pending.storyboard, pending.catalog, this.run.signal ?? undefined);
            if (!this.run.owns(held)) return;
            if (!deck.ok) { callbacks.notify(t.storylineBuildFailed.replace('{error}', deck.error)); return; }
            if (!(await this.commitBuiltDeck(ctx, deck.value.deck, pending.deckName, held))) return;
            // Provenance .md copy (best-effort — the deck is already committed).
            await this.saveStorylineNote(ctx, pending).catch((e) =>
                logger.warn('Presentation', `[storyline] provenance copy failed: ${e instanceof Error ? e.message : String(e)}`));
            if (this.pendingStoryline === pending) this.pendingStoryline = null;   // a cleared chat may hold a new outline by now
        } catch (e) {
            callbacks.notify(t.buildFromStorylineFailed.replace('{error}', e instanceof Error ? e.message : String(e)));
        } finally {
            this.run.end(held);
            this.flushPendingBrandRerender();
        }
    }

    onClear(): void {
        this.cancelActiveOperation();
        this.slideFindings = [];
        this.canvas.clearNavigateTimeout();  // F5
        this.deck.html = null;
        this.deck.deckIr = null;
        this.deck.versions = [];
        this.deck.versionIndex = -1;
        this.deck.activeSlideIndex = 0;
        this.deck.qualityResult = null;
        this.deck.lastError = null;
        this.deck.phase = 'empty';
        // Clear any in-review storyline (latent leak: a pending storyline used to
        // survive Clear/Discard, leaving the review CTAs + gate stuck).
        this.pendingStoryline = null;
        this.restoredBrandChoice = null;
        this.midConversationSources = []; // drop mid-conversation `/search` research
        // Scoped-editing state — clear selection and reset mode/flags so a
        // fresh deck doesn't inherit stale scope from the previous one.
        this.editScope.reset();
        // Increment epoch + reset source controller so the next creation
        // cycle starts clean and conversation history from the prior cycle
        // can be filtered out of generation prompts (audit Gemini-r2-G3 +
        // r5-G3 + r6-G1).
        this.creationFlowEpoch++;
        if (this.sourceController) this.sourceController.reset();
        this.creationConfig = structuredClone(DEFAULT_CREATION_CONFIG);
    }

    dispose(): void {
        this.cancelActiveOperation();
        this.canvas.dispose();
        this.editScope.dispose();
        this.versionNavHost = null;
        if (this.createPanelDispose) {
            this.createPanelDispose();
            this.createPanelDispose = null;
        }
        if (this.sourceController) {
            this.sourceController.dispose();
            this.sourceController = null;
        }
        this.creationFlowEpoch++;
        unregisterPresentationTarget(this);
    }

    /** Public seam for the global slide-picker command (Mod+Shift+S).
     *  Returns true if the picker was opened, false if no deck is loaded. */
    hasDeck(): boolean {
        return this.deck.html !== null;
    }

    /**
     * Layout state for the side-rail workspace controller (plan: slides-side-rail).
     * `hasDeck` gates the grid (stays true through transient loading/error phases
     * so the layout doesn't flicker); `deckVersion` bumps on every committed
     * mutation (generate/refine/polish/restore push a version) so the controller
     * can resync deterministically.
     */
    getLayoutState(): { hasDeck: boolean; deckVersion: number; reviewingStoryline: boolean } {
        return {
            hasDeck: this.deck.html !== null && this.deck.phase !== 'empty',
            deckVersion: this.deck.deckEpoch,
            // While a storyline is in review (no deck), the transcript holds the
            // posted storyline — the create-mode layout must NOT collapse it.
            reviewingStoryline: this.pendingStoryline !== null && this.deck.html === null,
        };
    }

    /** Used by the slide-picker command to read deck HTML. */
    getDeckHtml(): string | null {
        return this.deck.html;
    }

    /** Set selection from outside (slide-picker command, Mod+Shift+S). Updates
     *  the edit-scope selection AND scrolls the preview to the picked slide —
     *  unlike the iframe-click path (where the clicked slide is already in view),
     *  a command-palette pick must navigate the preview there (TD-SSR-05). */
    selectSlideFromCommand(slideIndex: number): void {
        if (!this.deck.html) return;
        this.deck.activeSlideIndex = slideIndex;
        this.canvas.navigateToSlide(slideIndex);
        this.editScope.setSelection({ kind: 'slide', slideIndex });
    }

    /** Test seam — exposed for unit tests that drive the handler without going
     *  through the iframe's postMessage path. Forwards to the edit-scope controller. */
    setSelectionForTesting(scope: SelectionScope | null): void {
        this.editScope.setSelectionForTesting(scope);
    }

    /** Test seam — read the current selection without mutating. */
    getSelection(): SelectionScope | null {
        return this.editScope.getSelection();
    }

    /** Lazy controller construction — runs on first renderContextPanel so
     *  we have `ctx.app`. Idempotent. */
    private ensureSourceController(ctx: ModalContext): void {
        if (this.sourceController) return;
        const research = new ResearchSearchService(ctx.fullPlugin);
        // Adapter: ResearchSearchService takes string[] queries and returns
        // SearchResult[]. The source service only needs a string-returning
        // `search`. Wrap with a thin adapter that concatenates results.
        const dispatcher = {
            search: async (query: string, _opts?: { signal?: AbortSignal }): Promise<string> => {
                const results = await research.search([query]);
                return results
                    .map(r => `# ${r.title}\n${r.url}\n${r.extractedContent ?? r.snippet ?? ''}`)
                    .join('\n\n');
            },
        };
        const service = new PresentationSourceService(ctx.app, dispatcher);
        this.sourceService = service; // reused by mid-conversation `/search`
        this.sourceController = new CreationSourceController(ctx.app, service);
        // Auto-detect active note as the first source.
        const auto = service.detectActiveNote();
        if (auto) {
            this.sourceController.addSource(auto);
            void this.sourceController.preloadAsync(0);
        }
    }

    /**
     * Build the Option-A web-search query grounder: an LLM call that rewrites
     * the user's literal search query into one anchored in the deck's prompt +
     * attached note excerpts. Returns a function that NEVER throws — the source
     * service falls back to the literal query on any failure (the `summarizeText`
     * facade already wraps errors into a non-throwing Result, and we clamp/guard
     * the output here so a junk response degrades to the literal query).
     */
    private buildWebSearchGrounder(llmCtx: LLMFacadeContext): WebSearchGroundingFn {
        return async (literalQuery, context, signal) => {
            const prompt = buildWebSearchGroundingPrompt({
                literalQuery,
                description: context.description,
                noteExcerpts: context.noteExcerpts,
            });
            const res = await summarizeText(llmCtx, prompt, { signal, maxTokens: GROUNDER_OUTPUT_TOKENS });
            if (!res.success || !res.content) return literalQuery;
            // Collapse to a single line and clamp — the prompt asks for a bare
            // query, but defend against a chatty model returning prose.
            const cleaned = res.content.trim().split('\n')[0].trim().slice(0, GROUNDED_QUERY_MAX_CHARS);
            return cleaned || literalQuery;
        };
    }

    // ── Selection state ─────────────────────────────────────────────────────
    // Owned by EditScopeController (TD-SSR-02 Phase 6). The preview's
    // onElementSelect routes into `editScope.selectFromEvent`; the pipeline
    // reads scope via `editScope.getSelection/getEditMode/getEditFlags`.

    /** Map the existing PresentationPhase to the two-axis (deckPresence,
     *  operation) view from the plan. Used by the accessory renderer to
     *  decide whether pills are interactive or disabled-with-spinner. */
    private deriveOperation(): 'idle' | 'applying' | 'error' {
        switch (this.deck.phase) {
            case 'generating':
            case 'refining':
            case 'auditing':
            case 'exporting':
                return 'applying';
            case 'error':
                return 'error';
            default:
                return 'idle';
        }
    }

    // ── Project context ─────────────────────────────────────────────────────

    setProjectContext(config: ProjectConfig | null): void {
        this.projectInstructions = config?.instructions ?? null;
        this.projectMemory = config?.memory ?? [];
    }

    clearProjectContext(): void {
        this.projectInstructions = null;
        this.projectMemory = [];
    }

    private buildProjectContextPrefix(): string {
        const parts: string[] = [];
        if (this.projectInstructions) parts.push(`Project instructions: ${this.projectInstructions}`);
        if (this.projectMemory.length > 0) parts.push(`Project context: ${this.projectMemory.join('; ')}`);
        return parts.join('\n\n');
    }

    // ── Serialization ───────────────────────────────────────────────────────

    getSerializableState(): Record<string, unknown> | null {
        if (!this.deck.html) {
            // No deck yet — but a pending (in-review) storyline IS working state worth
            // persisting (crash-safety for the review phase, now that the .md is no
            // longer written eagerly). storyboard + catalog are plain serializable JSON.
            const p = this.pendingStoryline;
            if (p) {
                return {
                    schemaVersion: 1,
                    brandEnabled: this.brandEnabled,
                    pendingStoryline: {
                        storyboard: p.storyboard,
                        catalog: p.catalog,
                        deckName: p.deckName,
                        ...(p.kind ? { kind: p.kind } : {}),
                        ...(p.draft ? { draft: p.draft } : {}),
                        ...(p.chat ? { chat: p.chat } : {}),
                        ...(p.other ? { other: p.other } : {}),
                        ...(p.savedNotePath ? { savedNotePath: p.savedNotePath } : {}),
                        ...(p.savedNoteMarkdown !== undefined ? { savedNoteMarkdown: p.savedNoteMarkdown } : {}),
                    },
                    createdAt: new Date().toISOString(),
                    lastActiveAt: new Date().toISOString(),
                };
            }
            return null;
        }
        return {
            schemaVersion: 1,
            html: this.deck.html,
            versions: this.deck.versions,
            conversation: [],
            brandEnabled: this.brandEnabled,
            // Persist the deck IR so a faithful native PPTX export + further
            // IR editing survive a reload.
            deckIr: this.deck.deckIr ?? undefined,
            // The exhibit members the deck was built under, so a reload validates it the same way.
            ...this.exhibitsForSave(),
            createdAt: this.deck.versions[0]?.timestamp
                ? new Date(this.deck.versions[0].timestamp).toISOString()
                : new Date().toISOString(),
            lastActiveAt: new Date().toISOString(),
        };
    }

    /** Exhibit members a restored deck was saved with, until the deck is rebuilt under a resolved policy. */
    private savedExhibits: { timeline: boolean; tree: boolean } | null = null;

    /**
     * The exhibit members a deck IR is validated with on refine and repair: the deck's resolved
     * policy, else (a restored deck not yet rebuilt) the members its snapshot carried.
     */
    private exhibitPolicy(): { timeline: boolean; tree: boolean } | null {
        const p = this.deck.featurePolicy;
        return p ? { timeline: p.timeline, tree: p.tree } : this.savedExhibits;
    }

    /** The exhibit members to persist: the deck's resolved policy, else what the restored snapshot carried. */
    private exhibitsForSave(): { exhibits?: { timeline: boolean; tree: boolean } } {
        const ex = this.exhibitPolicy();
        return ex && (ex.timeline || ex.tree) ? { exhibits: ex } : {};
    }

    restoreState(data: unknown): boolean {
        // Pending-storyline snapshot (working storyline, no deck): restore the
        // in-memory storyboard so Save / Create-deck / revise work after a reload.
        // The storyline message itself is restored via the normal chat history.
        const d = data as { html?: unknown; pendingStoryline?: unknown } | null;
        if (d && !d.html && d.pendingStoryline && typeof d.pendingStoryline === 'object') {
            const p = d.pendingStoryline as { storyboard?: unknown; catalog?: unknown; deckName?: unknown; savedNotePath?: unknown; savedNoteMarkdown?: unknown; kind?: unknown; draft?: unknown; chat?: unknown; other?: unknown };
            const sb = validateStoryboard(p.storyboard);
            if (!sb.ok) return false;
            const deckName = typeof p.deckName === 'string' ? p.deckName : 'Storyline';
            this.pendingStoryline = {
                catalog: Array.isArray(p.catalog) ? p.catalog as EvidenceSpan[] : [],
                storyboard: sb.value,
                storylineMarkdown: storyboardToMarkdown(sb.value, { kind: p.kind === 'summarise' ? 'summarise' : 'persuade' }),
                deckName,
                ...restoredOutlineKind(p),
                ...(typeof p.savedNotePath === 'string' ? { savedNotePath: p.savedNotePath } : {}),
                ...(typeof p.savedNoteMarkdown === 'string' ? { savedNoteMarkdown: p.savedNoteMarkdown } : {}),
            };
            const brand = (data as { brandEnabled?: unknown }).brandEnabled;
            this.restoredBrandChoice = typeof brand === 'boolean' ? brand : null;
            this.brandSeededEpoch = -1;
            this.deck.phase = 'storyline-review';
            return true;
        }

        const session = migratePresentationSession(data);
        if (!session) return false;

        this.deck.html = session.html;
        // Rehydrate the persisted deck IR (validated). New sessions always carry
        // it; a legacy session saved before structured editing loads view-only
        // (deckIr null → IR refine/polish guard out gracefully, and PPTX export
        // falls through to the dom-to-pptx path on the restored HTML).
        const rawIr = (data as { deckIr?: unknown } | null)?.deckIr;
        // A saved deck keeps the exhibits it was built with: the members that admitted its timeline
        // and tree are read back from the snapshot (a handler being restored has resolved no policy).
        const saved = (data as { exhibits?: { timeline?: unknown; tree?: unknown } } | null)?.exhibits;
        const exhibits = { timeline: saved?.timeline === true, tree: saved?.tree === true };
        const validated = rawIr != null ? validateDeckIr(rawIr, { policy: exhibits }) : null;
        // Kept for the next save, so a restored deck that is saved again keeps them.
        this.savedExhibits = exhibits.timeline || exhibits.tree ? exhibits : null;
        this.deck.deckIr = validated?.ok ? validated.value : null;
        this.deck.versions = session.versions.slice(0, MAX_VERSIONS);
        this.deck.versionIndex = this.deck.versions.length - 1;
        this.brandEnabled = session.brandEnabled;
        this.deck.activeSlideIndex = 0;
        this.deck.phase = 'preview-ready';
        this.deck.deckEpoch++;   // a restored session is a fresh deck — invalidate any cache
        return true;
    }

    // ── Export: PPTX via dom-to-pptx ────────────────────────────────────────

    private async exportPptx(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        // Phase 1B F8: replace silent returns with user-visible notices so
        // broken-state clicks don't look like the button is dead.
        if (!this.deck.html) {
            callbacks.notify('Can\'t export — no presentation generated yet.');
            return;
        }
        if (this.run.isLocked()) {
            callbacks.notify('Can\'t export right now — generation / refinement in progress.');
            return;
        }
        if (!this.canvas.isReady()) {
            callbacks.notify('Preview not ready — click into the slide panel once, then retry export.');
            return;
        }
        const held = this.run.lock();
        this.setPhase('exporting');
        callbacks.rerenderActions();

        try {
            const iframeDoc = this.canvas.getIframeDocument();
            if (!iframeDoc) throw new Error('iframe not ready');

            // Show all slides for export (remove nav-hidden class)
            const allSlides = Array.from(iframeDoc.querySelectorAll<HTMLElement>('.slide'));
            allSlides.forEach(s => s.classList.remove('pres-nav-hidden'));

            const theme = await this.themeResolver.resolve(ctx, this.brandEnabled);
            // Resolve brand assets (icons/logo) ONCE up front — bounded to the
            // icon concepts the deck actually references (plan §5a). The pure IR
            // renderer consumes the pre-resolved PNGs; warnings surface to the log.
            // A PowerPoint template, when switched on for an on-brand deck, replaces the rich path entirely (plan
            // D1, D7): its own theme, its own layouts, and a refusal with guidance when it cannot be used.
            if (this.brandEnabled && ctx.fullPlugin.settings.slideTemplateEnabled) {
                const concepts = await this.exportIconConcepts(ctx);
                const branded = await resolveBrandRenderContext(ctx.app, ctx.fullPlugin.settings, true, concepts, theme, { template: true });
                if (!branded.ok) throw new Error(formatGuidance(describeError(ctx.plugin.t, branded.error)));
                const template = branded.value.template;
                if (template) {
                    for (const w of branded.value.warnings) logger.warn('Presentation', `brand: ${w}`);
                    const policy = this.renderPolicy(ctx);
                    const { statusColors } = houseStyleOptions(policy, branded.value.theme);
                    await this.exporter.exportTemplatePptx({
                        html: this.deck.html, deckIr: this.deck.deckIr, theme: branded.value.theme, template, ctx,
                        brandAssets: branded.value.assets,
                        ...(policy.overflowPolicy === 'reflow' ? { overflowPolicy: policy.overflowPolicy } : {}),
                        ...(statusColors ? { statusColors } : {}),
                    });
                    this.canvas.navigateToSlide(this.deck.activeSlideIndex);
                    callbacks.notify(ctx.plugin.t.progress.presentation.templateExported);
                    return;
                }
            }
            const brandAssets = await this.resolveBrandAssetsForExport(ctx);
            const policy = this.renderPolicy(ctx);
            const overflowPolicy = policy.overflowPolicy;
            const { tracker, statusColors } = houseStyleOptions(policy, theme);
            await this.exporter.exportPptx({ html: this.deck.html, deckIr: this.deck.deckIr, theme, allSlides, ctx, ...(brandAssets ? { brandAssets } : {}), ...(overflowPolicy === 'reflow' ? { overflowPolicy } : {}), ...(tracker ? { tracker } : {}), ...(statusColors ? { statusColors } : {}) });

            // Restore single-slide view
            this.canvas.navigateToSlide(this.deck.activeSlideIndex);

            callbacks.notify('Exported to PPTX — check your downloads folder.');
        } catch (e) {
            const msg = e instanceof Error ? e.message : 'Export failed';
            callbacks.notify(`PPTX export failed: ${msg}`);
            logger.error('Presentation', `PPTX export failed: ${msg}`);
        } finally {
            this.setPhase('preview-ready');
            this.run.unlock(held);
            callbacks.rerenderActions();
        }
    }

    /** The icon names an on-brand export resolves: built-in ones, plus the brand folder's own. */
    private async exportIconConcepts(ctx: ModalContext): Promise<string[]> {
        const extra = this.brandEnabled ? await listDeckBrandIconNames(ctx.app, ctx.fullPlugin.settings, true) : [];
        return collectDeckIconPlacements(this.deck.deckIr, new Set(extra));
    }

    /**
     * Resolve brand assets (icons by concept, both variants) for the current
     * deck — bounded to the icons the deck references (plan §5a G1). Off-brand →
     * returns undefined (no assets). Never throws; on a resolver error it logs
     * and degrades to Lucide-only.
     */
    private async resolveBrandAssetsForExport(ctx: ModalContext): Promise<ResolvedBrandAssets | undefined> {
        if (!this.brandEnabled) return undefined;
        try {
            const concepts = await this.exportIconConcepts(ctx);
            const theme = await this.themeResolver.resolve(ctx, this.brandEnabled);
            const result = await resolveBrandRenderContext(
                ctx.app, ctx.fullPlugin.settings, this.brandEnabled, concepts, theme,
            );
            if (!result.ok) {
                logger.warn('Presentation', `brand render context failed: ${result.error}`);
                return undefined;
            }
            for (const w of result.value.warnings) logger.warn('Presentation', `brand: ${w}`);
            return result.value.assets;
        } catch (e) {
            logger.warn('Presentation', `brand asset resolution failed: ${e instanceof Error ? e.message : String(e)}`);
            return undefined;
        }
    }

    // ── Export: HTML ─────────────────────────────────────────────────────────

    private async exportHtmlFile(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        // Phase 1B F8: same treatment as exportPptx — user-visible notices.
        if (!this.deck.html) {
            callbacks.notify('Can\'t save — no presentation generated yet.');
            return;
        }
        if (this.run.isLocked()) {
            callbacks.notify('Can\'t save right now — generation / refinement in progress.');
            return;
        }
        const held = this.run.lock();
        this.setPhase('exporting');
        callbacks.rerenderActions();

        try {
            const path = await this.exporter.writeHtml(ctx, this.deck.html);
            callbacks.notify(`Saved to ${path}`);
        } catch (e) {
            const msg = e instanceof Error ? e.message : 'Export failed';
            callbacks.notify(`HTML export failed: ${msg}`);
        } finally {
            this.setPhase('preview-ready');
            this.run.unlock(held);
            callbacks.rerenderActions();
        }
    }

    // ── Brand Audit ─────────────────────────────────────────────────────────

    private async handleBrandAudit(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        if (!this.deck.html || !this.brandEnabled) return;
        if (!this.assertNotBusy(ctx, callbacks)) return;   // F4: busy feedback (was a silent return)
        const deckHtml = this.deck.html; // guarded non-null above
        // Abort any prior in-flight op BEFORE begin() mints the new controller,
        // so the cancel can't abort our own fresh signal.
        this.cancelActiveOperation();
        const abort = this.run.begin((m) => callbacks.showThinking(m), ctx.plugin.t.modals.unifiedChat);
        this.setPhase('auditing');
        callbacks.rerenderActions();

        // D3: hold the foreground gate so background indexing yields during the build.
        await ctx.fullPlugin.withForeground(async () => {
        try {
            const llmCtx = this.getLLMContext(ctx);
            const theme = await this.getTheme(ctx);

            const result = await runBrandAudit(llmCtx, deckHtml, theme, abort.signal);
            if (abort.signal.aborted) return;

            if (result.ok && result.value.violations.length > 0) {
                this.canvas.applyDomFixes(result.value.violations);
                callbacks.notify(
                    `Brand audit: ${result.value.violations.length} fix(es) applied.`
                );
            } else if (result.ok) {
                callbacks.notify('Brand audit: all checks passed.');
            } else {
                // Audit returned a failure Result (e.g. the LLM call timed out
                // or was rate-limited). Surface it — a silent "checking…" that
                // ends with no message reads as a hang to the user.
                callbacks.notify(`Brand audit could not complete: ${result.error}. Please try again.`);
            }

            this.runQualityCheck(result.ok ? result.value.violations.length : 0);
            this.setPhase('preview-ready');
        } catch (e) {
            if (!abort.signal.aborted) {
                this.setPhase('error');
                this.deck.lastError = e instanceof Error ? e.message : 'Audit failed';
                callbacks.notify(`Brand audit failed: ${this.deck.lastError}. Please try again.`);
            }
        } finally {
            this.run.end(abort);
            callbacks.hideThinking();
            callbacks.rerenderActions();
        }
        });
    }

    private async runAudit(llmCtx: LLMFacadeContext, theme: BrandTheme, signal: AbortSignal): Promise<void> {
        if (!this.deck.html) return;
        const result = await runBrandAudit(llmCtx, this.deck.html, theme, signal);
        if (result.ok && result.value.violations.length > 0 && this.canvas.isReady()) {
            // Fixes will be applied once preview renders
            // Store for later application
            this.pendingFixes = result.value.violations;
        }
    }

    private pendingFixes: import('../../services/chat/presentationTypes').DomFix[] = [];

    // ── Polish ──────────────────────────────────────────────────────────────

    private async handlePolish(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        if (this.activePolish) return;                       // single-flight: modal already open
        if (!this.deck.html) return;
        if (!this.assertNotBusy(ctx, callbacks)) return;     // F4: busy feedback (was a silent return)

        // Per-slide polish: a deck with >1 slide opens the selector modal so the
        // user can target specific slides; a single-slide deck polishes whole.
        if (this.deck.deckIr !== null && this.deck.deckIr.slides.length > 1) {
            // Run the autodetect quality scan first so the per-slide polish
            // boxes prefill with detected issues — the per-slide findings come
            // from the LLM fast scan, which may not have finished after
            // generation. Skip if we already have per-slide findings.
            if (!this.hasPerSlideFindings() && !this.run.isLocked()) {
                const held = this.run.lock();
                callbacks.showThinking(ctx.plugin.t.modals.polishSelector.analysingLabel);
                callbacks.rerenderActions();
                try {
                    await this.ensureQualityFindings(ctx);
                } finally {
                    this.run.unlock(held);
                    callbacks.hideThinking();
                    callbacks.rerenderActions();
                }
            }
            this.openPolishSelector(ctx, callbacks);
            return;
        }

        await this.runWholeDeckPolish(ctx, callbacks);
    }

    /** True when at least one finding is scoped to a specific slide — i.e. the
     *  LLM fast scan has produced the per-slide issues the polish boxes prefill
     *  from. */
    private hasPerSlideFindings(): boolean {
        return (this.deck.qualityResult?.findings ?? []).some(f => f.slideIndex !== undefined);
    }

    /** Run the autodetect quality scan (structural pass → LLM fast scan) so
     *  `this.deck.qualityResult.findings` carries per-slide issues before the polish
     *  modal opens. Best-effort: the modal still opens if the scan fails. */
    private async ensureQualityFindings(ctx: ModalContext): Promise<void> {
        this.runQualityCheck();                       // structural — sets qualityResult
        const llmCtx = this.getLLMContext(ctx);
        const abort = new AbortController();
        try {
            await this.runBackgroundQualityScan(llmCtx, abort.signal);  // LLM fast scan → per-slide findings
        } catch (e) {
            logger.warn('Presentation', `Polish pre-scan failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** Whole-deck polish (single-slide IR or legacy HTML). Unchanged behaviour
     *  extracted from the original handlePolish (plan §4.6: all-slides path
     *  stays untouched). */
    private async runWholeDeckPolish(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        if (!this.deck.html || this.run.isLocked()) return;
        // Abort any prior in-flight op before begin() mints the new controller.
        this.cancelActiveOperation();
        const abort = this.run.begin((m) => callbacks.showThinking(m), ctx.plugin.t.modals.unifiedChat);
        this.setPhase('refining');
        callbacks.rerenderActions();

        // D3: hold the foreground gate so background indexing yields during the build.
        await ctx.fullPlugin.withForeground(async () => {
        try {
            const llmCtx = this.getLLMContext(ctx);
            const theme = await this.getTheme(ctx);

            // Polish via the IR (keeps export
            // faithful). polishDeckIr runs the autodetect scan + general/issue
            // refine and routes through commitDeckMutation.
            const polished = await this.polishDeckIr(ctx, llmCtx, theme, abort);
            if (!polished.ok && !abort.signal.aborted) {
                this.setPhase('preview-ready'); // the deck is intact
                callbacks.notify(formatGuidance(describeError(ctx.plugin.t, polished.error)));
                return;
            }
            if (abort.signal.aborted) {
                // Never report success for a cancelled run, nor touch a successor's phase.
                if (!this.run.isLocked()) this.resetPhaseAfterCancel();
                return;
            }

            if (this.brandEnabled && theme.auditChecklist.length > 0) {
                this.setPhase('auditing');
                await this.runAudit(llmCtx, theme, abort.signal);
            }

            this.runQualityCheck();
            // Whole-deck mutation invalidates positional selection paths.
            // Plan §"State transitions" mandates clearing on every html mutation.
            this.editScope.clear();
            this.setPhase('preview-ready');
            callbacks.notify(
                `Polish complete. Quality: ${this.deck.qualityResult?.totalScore ?? '?'}/100`
            );
        } catch (e) {
            if (!abort.signal.aborted) {
                this.setPhase('error');
                this.deck.lastError = e instanceof Error ? e.message : 'Polish failed';
                callbacks.notify(`Polish failed: ${this.deck.lastError}`);
            }
        } finally {
            this.run.end(abort);
            callbacks.hideThinking();
            callbacks.rerenderActions();
        }
        });
    }

    /** Open the per-slide polish selector for a multi-slide IR deck. The modal
     *  owns its own submitting/error UI; the handler only mutates deck state
     *  after a Result.ok from `runPolishSubmit` (plan §4.2b). */
    private openPolishSelector(ctx: ModalContext, callbacks: ActionCallbacks): void {
        const llmCtx = this.getLLMContext(ctx);
        const deck = this.deck.deckIr!;
        // Local view of findings — NO mutation of this.deck.qualityResult here
        // (audit-r2 H1 + r3 H5). A null scan simply yields empty placeholders.
        const findings = this.deck.qualityResult?.findings ?? [];
        const tSlice = ctx.plugin.t.modals.polishSelector;

        const modal = new PolishSelectorModal(
            ctx.app,
            deck,
            findings,
            tSlice,
            {
                onSubmit: (draft, signal) => this.runPolishSubmit(ctx, llmCtx, draft, signal),
                onClose: () => {
                    if (this.activePolish?.modal === modal) this.activePolish = null;
                    callbacks.rerenderActions();
                },
            },
        );
        this.activePolish = { modal };
        try {
            modal.open();
        } catch (e) {
            // Never leave the single-flight guard stuck if open() throws —
            // otherwise every later Polish click silently no-ops.
            this.activePolish = null;
            logger.error('Presentation', `Polish modal failed to open: ${e instanceof Error ? e.message : String(e)}`);
            new Notice(ctx.plugin.t.modals.unifiedChat.polishOpenFailed);
        }
    }

    /** Run one polish submission from the selector modal. Returns a Result-like
     *  outcome the modal uses to decide close (ok) vs error-banner (err).
     *  Mutates handler state only on success (plan §2.2 invariant). */
    private async runPolishSubmit(
        ctx: ModalContext,
        llmCtx: LLMFacadeContext,
        draft: PolishSubmit,
        signal: AbortSignal,
    ): Promise<{ ok: true } | { ok: false; error: string }> {
        if (this.run.isLocked()) return { ok: false, error: ctx.plugin.t.modals.unifiedChat.presentationBusy };
        const held = this.run.lock();
        try {
            return await this.polishUnderLock(ctx, llmCtx, draft, signal, held);
        } finally {
            this.run.unlock(held);
        }
    }

    /** The polish itself. Nothing is committed once it was cancelled or its lock was taken away. */
    private async polishUnderLock(
        ctx: ModalContext,
        llmCtx: LLMFacadeContext,
        draft: PolishSubmit,
        signal: AbortSignal,
        held: RunToken,
    ): Promise<{ ok: true } | { ok: false; error: string }> {
        const tSlice = ctx.plugin.t.modals.polishSelector;
        const theme = await this.getTheme(ctx);
        const stale = (): boolean => signal.aborted || !this.run.owns(held);
        const cancelled = { ok: false as const, error: ctx.plugin.t.modals.unifiedChat.generationCancelled };

        // "All slides" → existing whole-deck IR polish, unchanged. Bridge the
        // modal's AbortSignal to the AbortController polishDeckIr expects so
        // abort semantics stay consistent across both paths (audit-r3 H4).
        if (draft.kind === 'all') {
            const localAbort = new AbortController();
            const onAbort = () => localAbort.abort();
            if (signal.aborted) localAbort.abort();
            else signal.addEventListener('abort', onAbort);
            try {
                const polished = await this.polishDeckIr(ctx, llmCtx, theme, localAbort, () => !this.run.owns(held));
                if (stale()) return cancelled;
                return polished.ok
                    ? { ok: true }
                    : { ok: false, error: formatGuidance(describeError(ctx.plugin.t, polished.error)) };
            } finally {
                signal.removeEventListener('abort', onAbort);
            }
        }

        // Selective path — wrapped in withProgressResult so the reporter owns
        // the toast (audit-r2 M1). Compute phase (refine + build HTML) runs
        // inside; commit phase runs after Result.ok and cannot fail.
        const deckWideFindings = (this.deck.qualityResult?.findings ?? []).filter(f => f.slideIndex === undefined);
        const compute = await withProgressResult<{ refined: SlideDeckIr; html: string }, 'polishing'>(
            {
                plugin: ctx.fullPlugin,
                initialPhase: { key: 'polishing' },
                resolvePhase: () => tSlice.progressLabel,
            },
            async () => {
                const brandEnabled = this.brandEnabled;
                const refined = await refineDeckIrSelective(llmCtx, {
                    ...(await this.brandIconOption(ctx, brandEnabled)),
                    currentDeck: this.deck.deckIr!,
                    selections: draft.selections,
                    deckWideFindings,
                    outputLanguage: ctx.plugin.settings.summaryLanguage,
                    signal,
                    patterns: irPatternVocabulary(this.deck.featurePolicy),
            policy: this.exhibitPolicy(),
                });
                if (!refined.ok) {
                    const code = parseRefineErrorCode(refined.error) ?? 'unexpected-exception';
                    // Map abort → cancel sentinel so the reporter shows a
                    // neutral "Cancelled", not a red "Failed".
                    if (code === 'aborted') return err('cancelled');
                    return err(tSlice.errorByCode[code] ?? tSlice.errorByCode['unexpected-exception']);
                }
                const exportTheme = await this.themeResolver.resolve(ctx, brandEnabled);
                const next = this.keepBetter(ctx, this.deck.deckIr, refined.value);
                const brandIcons = await this.previewIcons(ctx, next, brandEnabled);
                const built = buildHtmlFromDeckIr(next, exportTheme, theme.css, ctx.plugin.settings.summaryLanguage, ctx.plugin.t.progress.presentation.slideRenderFailed, this.renderOptions(ctx, exportTheme, brandIcons));
                if (!built.ok) return err(tSlice.errorByCode['invalid-deck-after-splice']);
                return ok({ refined: next, html: built.value });
            },
        );

        if (!compute.ok) {
            return { ok: false, error: compute.error };
        }
        if (stale()) return cancelled;

        // ── Commit (Result.ok only) — routed through the SAME consolidated
        // post-mutation path as refine/polish, so quality is re-scanned fresh
        // (handles split-induced index shifts) rather than hand-filtered.
        const { refined, html } = compute.value;
        // Version-history label with 1-based UI slide numbers (audit-r2 M2).
        const slideNumbers = [...draft.selections.map(s => s.slideIndex)]
            .sort((a, b) => a - b)
            .map(i => i + 1)
            .join(', ');
        const preview = (draft.selections[0]?.instruction ?? '').slice(0, 40).replace(/\s+/g, ' ').trim();
        const label = tSlice.versionLabel
            .replace('{slideNumbers}', slideNumbers)
            .replace('{preview}', preview);
        this.commitDeckMutation({ deckIr: refined, html, versionLabel: label, llmCtx, signal });

        return { ok: true };
    }

    // ── Version History ─────────────────────────────────────────────────────

    private restoreVersion(index: number): void {
        // A running mutation computed its result from the current deck: restoring now would be overwritten by it.
        if (this.run.isLocked()) return;
        if (index < 0 || index >= this.deck.versions.length) return;
        const version = this.deck.versions[index];
        this.slideFindings = [];
        this.deck.html = version.html;
        // Restore the version's IR snapshot so the deck stays IR-backed (and
        // editable/exportable). Versions captured post-IR always carry it.
        this.deck.deckIr = version.deckIr ?? null;
        this.deck.activeSlideIndex = version.activeSlideIndex;
        this.deck.versionIndex = index;
        this.deck.deckEpoch++;   // restoring swaps the whole deck — invalidate stale thumbnails
        // Restoring a version is a whole-deck swap. Selection paths that
        // resolved against the previous version may not exist (or may
        // resolve to different content) in the restored one. Clear it.
        this.editScope.clear();
        this.deck.phase = 'preview-ready';
        // Consistency: a version swap is a deck mutation — refresh the canvas
        // (refreshPreview re-rasterizes the filmstrip against the bumped epoch so
        // thumbnails reflect the restored deck, not the cached newer one) + nav.
        this.canvas.refreshPreview();
        this.refreshVersionNav();
    }

    /** Re-render the version nav in its stable host (counter + button states).
     *  Called on mount and after every restoreVersion so the UI tracks state. */
    private refreshVersionNav(): void {
        if (!this.versionNavHost) return;
        this.versionNavHost.empty();
        if (this.deck.versions.length > 1) this.renderVersionNav(this.versionNavHost);
    }

    private renderVersionNav(container: HTMLElement): void {
        const nav = container.createEl('div', { cls: 'ai-organiser-pres-version-nav' });

        const prevBtn = nav.createEl('button', { cls: 'ai-organiser-pres-version-btn', text: '◄ prev' });
        const busy = this.run.isLocked();
        prevBtn.disabled = busy || this.deck.versionIndex <= 0;
        prevBtn.addEventListener('click', () => this.restoreVersion(this.deck.versionIndex - 1));

        nav.createEl('span', {
            cls: 'ai-organiser-pres-version-counter',
            text: `v${this.deck.versionIndex + 1}/${this.deck.versions.length}`,
        });

        const nextBtn = nav.createEl('button', { cls: 'ai-organiser-pres-version-btn', text: 'Next ►' });
        nextBtn.disabled = busy || this.deck.versionIndex >= this.deck.versions.length - 1;
        nextBtn.addEventListener('click', () => this.restoreVersion(this.deck.versionIndex + 1));
    }

    // ── Brand Toggle ────────────────────────────────────────────────────────

    /**
     * With "On-brand by default" on, a new set of slides starts On-brand, once per creation cycle:
     * a click within the cycle stands. A deck that exists keeps the brand it was built with. While
     * no brand or template is available nothing is set, so one added later still counts. With the
     * setting off this does nothing.
     */
    private seedBrandDefault(ctx: ModalContext): void {
        if (!ctx.plugin.settings.onBrandByDefault || this.deck.html) return;
        if (this.brandSeededEpoch === this.creationFlowEpoch || !isOnBrandAvailable(ctx.app, ctx.plugin.settings)) return;
        this.brandSeededEpoch = this.creationFlowEpoch;
        this.brandEnabled = this.restoredBrandChoice ?? true;
        this.restoredBrandChoice = null;
        this.brandTheme = null;
    }

    private renderBrandToggle(container: HTMLElement, ctx: ModalContext): void {
        const toggle = container.createEl('div', { cls: 'ai-organiser-pres-brand-toggle' });

        if (this.brandAvailable) {
            // Brand file exists — show functional toggle
            const label = toggle.createEl('label', { cls: 'ai-organiser-pres-brand-label' });
            const checkbox = label.createEl('input', { type: 'checkbox' });
            checkbox.checked = this.brandEnabled;
            this.brandCheckboxEl = checkbox;
            // F7: toggling On-brand re-renders the live deck (preserving version +
            // active slide). handleBrandToggle is fully contained (never rejects),
            // so the listener can `void` it.
            checkbox.addEventListener('change', () => {
                void this.handleBrandToggle(ctx, checkbox.checked);
            });
            label.createEl('span', { text: ' On-brand' });
        } else {
            // No brand file — show instructions
            toggle.addClass('is-disabled');
            const label = toggle.createEl('label', { cls: 'ai-organiser-pres-brand-label' });
            const checkbox = label.createEl('input', { type: 'checkbox' });
            checkbox.checked = false;
            checkbox.disabled = true;
            label.createEl('span', { text: ' On-brand' });

            const hint = toggle.createEl('div', { cls: 'ai-organiser-pres-brand-hint' });
            const link = hint.createEl('a', { text: ctx.plugin.t.modals.unifiedChat.setUpBrand, href: '#' });
            link.addEventListener('click', (e) => { e.preventDefault(); openSettingsSection(ctx.plugin as unknown as import('../../main').default, 'sub-brand'); });
        }
    }

    // ── Deck commit + brand re-render + busy guard (presentation-demo-fixes) ──

    /**
     * Shared deck-commit CORE transaction (used by generateIr + buildFromStorylineNote).
     * Sets the new deck IR + HTML, resets the active slide, refreshes the preview,
     * pushes a version (which bumps `deckEpoch`), records the brand state the HTML was
     * built with, and updates reliability. Callers run their own tail (brand audit /
     * quality-scan ctx) because those differ between generation and storyline rebuild.
     * `renderedBrandEnabled` MUST be the value captured BEFORE the async theme-resolve
     * that produced `builtHtml` (Gemini-G1), so `lastRenderedBrandEnabled` always
     * matches the deck actually rendered.
     */
    private commitNewDeck(input: { ir: SlideDeckIr; builtHtml: string; label: string; renderedBrandEnabled: boolean }): void {
        this.deck.deckIr = input.ir;
        this.deck.html = input.builtHtml;
        this.deck.activeSlideIndex = 0;
        this.canvas.refreshPreview();
        this.deck.pushVersion(input.label);   // bumps deckEpoch
        this.lastRenderedBrandEnabled = input.renderedBrandEnabled;
        this.updateReliability();
    }

    /** F4 — shared busy guard: notify + return false when a mutating op holds the
     *  lock, so Polish / Check-Brand report busy consistently with export/save. */
    private assertNotBusy(ctx: ModalContext, callbacks: ActionCallbacks): boolean {
        if (this.run.isLocked()) {
            callbacks.notify(ctx.plugin.t.modals.unifiedChat.presentationBusy);
            return false;
        }
        return true;
    }

    /** F7 — user toggled On-brand: update intent, drop the cached theme, re-render
     *  the live deck. Contained (never rejects) so the change listener can `void` it. */
    private async handleBrandToggle(ctx: ModalContext, checked: boolean): Promise<void> {
        this.brandEnabled = checked;
        this.brandTheme = null;
        await this.executeBrandRerender(ctx, checked);
    }

    /** Contained wrapper around the scheduler that applies the failure policy on
     *  EVERY render path (toggle / flush / drain) — never rejects (Gemini/R3-H2). */
    private async executeBrandRerender(ctx: ModalContext, brandEnabled: boolean): Promise<void> {
        let outcome: 'applied' | 'queued' | 'skipped-no-deck' | 'error' = 'error';
        try {
            outcome = await this.requestBrandRerender(ctx, brandEnabled);
        } catch (e) {
            logger.warn('Presentation', `brand re-render threw: ${e instanceof Error ? e.message : String(e)}`);
            outcome = 'error';
        }
        if (outcome === 'error') this.applyBrandFailurePolicy(ctx);
    }

    /**
     * F7 scheduler — monotonic last-write-wins brand re-render of the CURRENT deck.
     * Bumps `brandReqId` on every request (incl. queued) so a stale in-flight render
     * can never commit; queues (latest-wins) while a mutating op holds the lock or a
     * render is in flight; preserves the active slide. Pure scheduler — never shows a
     * Notice (that's `applyBrandFailurePolicy`, via `executeBrandRerender`).
     */
    private async requestBrandRerender(ctx: ModalContext, brandEnabled: boolean): Promise<'applied' | 'queued' | 'skipped-no-deck' | 'error'> {
        const reqId = ++this.brandReqId;
        // Queue-first (R3-H1): record intent before the no-deck check so a toggle
        // during the FIRST generation (no deck yet) is honoured on release.
        if (this.run.isLocked() || this.brandRendering) {
            this.pendingBrand = { brandEnabled, reqId };
            return 'queued';
        }
        if (!this.deck.deckIr) return 'skipped-no-deck';
        this.brandRendering = true;
        const prevSlide = this.deck.activeSlideIndex;
        try {
            const deckIr = this.deck.deckIr;
            const exportTheme = await this.themeResolver.resolve(ctx, brandEnabled);
            const themeCss = (await resolveTheme(ctx.app, ctx.plugin.settings, brandEnabled)).css;
            const brandIcons = await this.previewIcons(ctx, deckIr, brandEnabled);
            // Cleared or replaced while the assets were read: nothing to re-theme.
            if (this.deck.deckIr !== deckIr) return 'skipped-no-deck';
            // Staleness gate: a newer toggle superseded us while resolving.
            if (reqId !== this.brandReqId) return 'queued';
            const built = buildHtmlFromDeckIr(
                deckIr, exportTheme, themeCss,
                ctx.plugin.settings.summaryLanguage,
                ctx.plugin.t.progress.presentation.slideRenderFailed, this.renderOptions(ctx, exportTheme, brandIcons),
            );
            if (!built.ok) {
                logger.warn('Presentation', `brand re-render html failed: ${built.error}`);
                return 'error';
            }
            this.deck.html = built.value;
            this.deck.deckEpoch++;   // re-theme (no version push) — invalidate thumbnails
            const count = countSlides(built.value);
            this.deck.activeSlideIndex = Math.min(prevSlide, Math.max(0, count - 1));
            this.canvas.refreshPreview();
            this.lastRenderedBrandEnabled = brandEnabled;
            return 'applied';
        } finally {
            this.brandRendering = false;
            // Drain the latest queued state (older queued states were overwritten).
            if (this.pendingBrand && !this.run.isLocked()) {
                const p = this.pendingBrand;
                this.pendingBrand = null;
                void this.executeBrandRerender(ctx, p.brandEnabled);
            }
        }
    }

    /** Reconcile UI + notify when a brand re-render fails on ANY path — works
     *  without a closure because the checkbox ref + baseline are handler state. */
    private applyBrandFailurePolicy(ctx: ModalContext): void {
        new Notice(ctx.plugin.t.modals.unifiedChat.brandRerenderFailed);
        this.brandEnabled = this.lastRenderedBrandEnabled;
        if (this.brandCheckboxEl) this.brandCheckboxEl.checked = this.lastRenderedBrandEnabled;
    }

    /** Flush a brand re-render queued while a mutating op held the lock. Wired to
     *  the run controller's release hook (fires after end()/unlock()). */
    private flushPendingBrandRerender(): void {
        if (!this.pendingBrand || this.run.isLocked() || !this.lastCtx) return;
        const p = this.pendingBrand;
        this.pendingBrand = null;
        void this.executeBrandRerender(this.lastCtx, p.brandEnabled);
    }

    /**
     * B3 — rebuild a deck from a SAVED consultant storyline note, decoupled from
     * the in-memory `pendingStoryline` gate (so it survives a modal close / reload /
     * mode switch). `buildDeckFromStoryline` is deterministic (no LLM) so this is
     * fast. Fully exception-contained — never rejects; the caller (the modal) `void`s
     * it and re-renders. Uses the kept evidence catalogue when there is one (grounding and
     * sources hold); otherwise grounding is advisory. The modal calls `renderAll()`
     * afterwards to mount the canvas with the new deck.
     */
    async buildFromStorylineNote(ctx: ModalContext, notePath: string): Promise<void> {
        const t = ctx.plugin.t.modals.unifiedChat;
        try {
            if (this.run.isLocked()) { new Notice(t.presentationBusy); return; }
            const file = ctx.app.vault.getAbstractFileByPath(notePath);
            if (!(file instanceof TFile)) { new Notice(t.storylineNoteRequired); return; }
            const md = await ctx.app.vault.read(file);
            const cls = classifyStorylineNote(md);
            if (cls.kind === 'empty') { new Notice(t.storylineNoteEmpty); return; }
            if (cls.kind !== 'ok') { new Notice(t.storylineNoteRequired); return; }
            if (this.run.isLocked()) { new Notice(t.presentationBusy); return; }   // the note read is async
            this.seedBrandDefault(ctx);   // the command can run before the panel was ever drawn

            const held = this.run.begin(() => { /* deterministic build — no thinking sink needed */ }, t);
            try {
                // The kept catalogue gives the slides their sources: this chat's, or one kept
                // for the note earlier in this session. Without one the slides have none, as before.
                const catalog = this.pendingStoryline?.savedNotePath === file.path ? this.pendingStoryline.catalog : outlineCatalogueFor(file.path);
                const policy = this.featurePolicy(ctx, 'storyline');
                const built = buildDeckFromStoryline(md, catalog, ctx.plugin.settings.summaryLanguage,
                    policy.judgementVisuals === 'always' ? {} : { judgementVisuals: policy.judgementVisuals },
                    { items: policy.designerPass });
                if (!built.ok) { new Notice(t.storylineParseFailed.replace('{error}', built.error)); return; }
                // With the designer on, the outline read from the note is designed like any other build.
                const designed = policy.designerPass
                    ? await this.buildOutlineDeck(ctx, this.getLLMContext(ctx), built.value.storyboard, catalog, this.run.signal ?? undefined)
                    : null;
                if (!this.run.owns(held)) return;
                // One failure contract with the in-chat builds: a failed build says so and commits nothing.
                if (designed && !designed.ok) { new Notice(t.storylineBuildFailed.replace('{error}', designed.error)); return; }
                const deckIr = designed ? designed.value.deck : built.value.deck;
                if (await this.commitBuiltDeck(ctx, deckIr, file.basename, held)) {
                    this.pendingStoryline = null;   // Gemini-G2: resync the live chat gate
                    new Notice(t.storylineRebuiltFromSavedNote);
                }
            } finally {
                this.run.end(held);
                this.flushPendingBrandRerender();
            }
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            logger.error('Presentation', `[build-from-storyline] threw: ${msg}`);
            new Notice(t.buildFromStorylineFailed.replace('{error}', msg));
        }
    }

    /** Shared deck-commit transaction: resolve the theme, render the IR → HTML,
     *  commit it as the live deck, run quality + the background scan. The CALLER
     *  holds the run lock. Captures brand BEFORE the async theme-resolve (Gemini-G1).
     *  Returns false (with a Notice) if the render fails, and silently if the run
     *  was cancelled or replaced while the theme resolved. */
    private async commitBuiltDeck(ctx: ModalContext, deckIr: SlideDeckIr, label: string, held: RunToken): Promise<boolean> {
        const t = ctx.plugin.t.modals.unifiedChat;
        const requestedBrand = this.brandEnabled;
        const exportTheme = await this.themeResolver.resolve(ctx, requestedBrand);
        const themeCss = (await resolveTheme(ctx.app, ctx.plugin.settings, requestedBrand)).css;
        const brandIcons = await this.previewIcons(ctx, deckIr, requestedBrand);
        if (!this.run.owns(held)) return false;
        const html = buildHtmlFromDeckIr(
            deckIr, exportTheme, themeCss,
            ctx.plugin.settings.summaryLanguage,
            ctx.plugin.t.progress.presentation.slideRenderFailed, this.renderOptions(ctx, exportTheme, brandIcons),
        );
        if (!html.ok) { new Notice(t.storylineParseFailed.replace('{error}', html.error)); return false; }
        this.commitNewDeck({ ir: deckIr, builtHtml: html.value, label, renderedBrandEnabled: requestedBrand });
        this.runQualityCheck();
        this.setPhase('preview-ready');
        void this.runBackgroundQualityScan(this.getLLMContext(ctx), this.run.signal ?? new AbortController().signal);
        return true;
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    private getLLMContext(ctx: ModalContext): LLMFacadeContext {
        return pluginContext(ctx.fullPlugin);
    }

    private async getTheme(ctx: ModalContext): Promise<BrandTheme> {
        const stamp = brandFileStamp(ctx.app, ctx.plugin.settings);
        if (this.brandTheme && this.brandThemeStamp === stamp) return this.brandTheme;
        this.brandTheme = await resolveTheme(ctx.app, ctx.plugin.settings, this.brandEnabled);
        this.brandThemeStamp = stamp;
        return this.brandTheme;
    }

    private cancelActiveOperation(): void {
        this.run.abort();
        // run.abort() signals the AbortController but does NOT clear `locked` —
        // only an operation's own finally → run.end() does. A wedged run (an op
        // whose finally never ran, e.g. an LLM call that didn't honour abort)
        // would then stay locked forever, disabling EVERY deck action
        // (Discard/Polish/Export/Save = `hasDeck && !locked`) and making
        // Clear/Discard themselves unable to recover. Force-release here so
        // user-initiated teardown ALWAYS unlocks. end() is idempotent and only
        // fires its release listener when a lock was actually held, so calling it
        // before a fresh begin() (the defensive pre-op cancels) is a safe no-op.
        this.run.end();
        // Same hazard for the per-slide polish modal — close it so its
        // in-flight LLM call aborts and onClose clears activePolish before
        // handler state is nulled (audit-r3 H4).
        if (this.activePolish) {
            this.activePolish.modal.close();
            this.activePolish = null;
        }
    }

    private truncateNoteContent(ctx: ModalContext): string | undefined {
        const content = ctx.options.noteContent;
        if (!content) return undefined;
        const provider = ctx.plugin.settings.cloudServiceType;
        const model = mainCapabilityModel(ctx.plugin.settings);
        const budget = Math.floor(getMaxContentCharsForModel(provider, model) * 0.20);
        return content.length > budget
            ? truncateAtBoundary(content, budget, '\n\n[Content truncated...]')
            : content;
    }

    /** Phase 3: classify and display reliability from sanitizer results. */
    private updateReliability(): void {
        if (!this.deck.html || !this.canvas.isReady()) return;
        const result = sanitizePresentation(this.deck.html);
        const tier = classifyReliability({
            rejectionCount: result.rejectionCount,
            hasDeckRoot: result.hasDeckRoot,
            hasSlides: result.hasSlides,
        });
        this.canvas.setReliability(tier);
    }

    private async runBackgroundQualityScan(ctx: LLMFacadeContext, signal: AbortSignal, modelOverride = ''): Promise<void> {
        if (!this.deck.html) return;
        const slideCount = countSlides(this.deck.html);
        // The IR identifies the deck across a re-theme; a deck without one is its HTML.
        const identity = (): unknown => this.deck.deckIr ?? this.deck.html;
        const scanned = identity();

        const fastResult = await runFastScan(ctx, this.deck.html, slideCount, signal, modelOverride);
        if (signal.aborted || !fastResult.ok || identity() !== scanned) return;

        // Merge with existing deterministic findings
        const merged = deduplicateFindings(
            this.deck.qualityResult?.findings ?? [],
            fastResult.value.findings
        );
        if (this.deck.qualityResult) {
            this.deck.qualityResult = { ...this.deck.qualityResult, findings: merged };
            this.canvas.setQuality(this.deck.qualityResult);
        }
    }

    /** Code slide-check findings of the current deck that `actionsFor` lets show, as quality findings. */
    private shownSlideFindings(): QualityFinding[] {
        const policy = this.deck.featurePolicy;
        if (!policy || this.slideFindings.length === 0) return [];
        const ids = this.deck.deckIr?.slides.map((sl) => sl.id) ?? [];
        return this.slideFindings
            .filter((f) => actionsFor(f, policy, this.slideFindingsMode).display)
            .map((f) => {
                const idx = f.subject.slideId ? ids.findIndex((id) => id === f.subject.slideId) : -1;
                return {
                    ...(idx >= 0 ? { slideIndex: idx } : {}),
                    category: 'structure' as const,
                    issue: f.evidence.detail,
                    suggestion: f.fixHint ?? f.ruleId,
                    severity: f.severity === 'blocker' ? 'HIGH' as const : f.severity === 'major' ? 'MEDIUM' as const : 'LOW' as const,
                };
            });
    }

    /**
     * A quality check a commit asked for while no preview was mounted (initial generation and outline
     * builds commit before the first mount). The mount runs it (`onPreviewMounted`), so the checks are
     * owed, never dropped (audit M14). Null when nothing is owed.
     */
    private owedQualityCheck: { auditViolationCount: number } | null = null;
    /** Coalescing token of the render checks: only the latest scheduled run may commit (audit M20). */
    private renderCheckToken = 0;
    /** The render check now in flight (the one that may commit), so a remount can measure the new preview. */
    private renderCheckRun: { token: number; policy: PresentationFeaturePolicy; structure: QualityFinding[]; auditViolationCount: number } | null = null;

    /**
     * The ONE place a preview mount schedules checks: an owed quality check runs now, and a render
     * check in flight against the preview this mount replaced is rescheduled on the new one (the old
     * run is superseded by the newer token). A mount with nothing owed or in flight measures nothing.
     */
    private onPreviewMounted(): void {
        const owed = this.owedQualityCheck;
        if (owed) { this.runQualityCheck(owed.auditViolationCount); return; }
        const run = this.renderCheckRun;
        if (run) void this.runRenderChecksWhenReady(run.policy, run.structure, run.auditViolationCount);
    }

    private runQualityCheck(auditViolationCount = 0): void {
        if (!this.deck.html) {
            this.deck.qualityResult = null;
            this.owedQualityCheck = null;
            return;
        }
        if (!this.canvas.isReady()) {
            this.deck.qualityResult = null;
            this.owedQualityCheck = { auditViolationCount };
            return;
        }
        this.owedQualityCheck = null;
        const doc = this.canvas.getIframeDocument();
        if (!doc) return;
        const slides = extractSlideInfo(doc);
        const findings = runStructureChecks(slides);
        this.deck.qualityResult = computeQualityScore(findings, auditViolationCount);
        // Slide checks add advisory findings only once a code is promoted and checks are shown;
        // they never change the score (plan §2.2: no v2 member changes today's score).
        const shown = this.shownSlideFindings();
        if (shown.length > 0) this.deck.qualityResult = { ...this.deck.qualityResult, findings: [...this.deck.qualityResult.findings, ...shown] };
        const policy = this.deck.featurePolicy ?? this.lastRenderPolicy;
        if (policy?.renderChecks) void this.runRenderChecksWhenReady(policy, findings, auditViolationCount);
        else if (policy?.slideChecks === 'shown' && this.lastCtx) {
            // Slide checks are shown but layout is not measured: say so, never an empty "all fine".
            this.deck.qualityResult = { ...this.deck.qualityResult, layoutStatus: this.lastCtx.plugin.t.modals.unifiedChat.layoutChecksOff };
        }
    }

    /**
     * Code-measured render checks (plan §5) on EVERY slide, once fonts and images of THIS revision
     * are ready. The preview hides all but one slide, so the slides are measured in an off-screen
     * copy (`checkDeckLayout`), whichever slide is on screen. Advisory unless `renderChecksScored`;
     * a newer render, or a newer scheduled run, discards the run. Its result REPLACES any earlier
     * layout report (`applyLayoutReport`), so a revision checked twice keeps one copy of each finding
     * (audit M20). Always leaves a status line: never a silent pass.
     */
    private async runRenderChecksWhenReady(policy: PresentationFeaturePolicy, structure: QualityFinding[], auditViolationCount: number): Promise<void> {
        const text = this.lastCtx?.plugin.t.modals.unifiedChat;
        if (!text) { logger.debug('Presentation', 'render checks skipped: no modal context'); return; }
        const token = ++this.renderCheckToken;
        this.renderCheckRun = { token, policy, structure, auditViolationCount };
        try {
            await this.measureLayoutAndApply(token, policy, structure, auditViolationCount, text);
        } finally {
            if (this.renderCheckRun?.token === token) this.renderCheckRun = null;
        }
    }

    private async measureLayoutAndApply(token: number, policy: PresentationFeaturePolicy, structure: QualityFinding[], auditViolationCount: number, text: LayoutCheckText): Promise<void> {
        // Freshness is the run token, the preview revision and the deck HTML, not the result object:
        // the fast scan may legitimately replace that object while we wait (audit C r1 M3).
        const html = this.deck.html;
        const startRevision = this.canvas.renderRevision;
        const superseded = (): boolean => token !== this.renderCheckToken || this.deck.html !== html || this.canvas.renderRevision !== startRevision || !this.deck.qualityResult;
        let report: ReturnType<typeof layoutCheckReport>;
        try {
            const { ready } = await this.canvas.whenReady();
            if (superseded()) return;
            const doc = ready ? this.canvas.getIframeDocument() : null;
            const hostDoc = doc?.defaultView?.frameElement?.ownerDocument ?? null;
            const result = doc && hostDoc
                ? await checkDeckLayout({ sourceDoc: doc, hostDoc, revealClass: PREVIEW_HIDDEN_CLASS })
                : err<RenderCheckResult>('layout-failed');
            if (!result.ok) logger.debug('Presentation', `render checks did not run: ${result.error}`);
            report = layoutCheckReport(result, text, policy.titleRules);
        } catch (e) {
            logger.debug('Presentation', `render checks failed: ${e instanceof Error ? e.message : String(e)}`);
            report = layoutCheckReport(err('layout-failed'), text, policy.titleRules);
        }
        const current = this.deck.qualityResult;
        if (superseded() || !current) return;
        this.deck.qualityResult = applyLayoutReport(current, report, policy.renderChecksScored
            ? { structure, score: (findings) => computeQualityScore(findings, auditViolationCount) }
            : undefined);
        this.canvas.setQuality(this.deck.qualityResult);
    }

}
