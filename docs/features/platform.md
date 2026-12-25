# Platform & Cross-Surface Infrastructure

> Subsystem detail moved out of [AGENTS.md](../../AGENTS.md) so the canonical
> context file stays invariant-sized. AGENTS.md keeps the one-line stub and the
> load-bearing rules; the operational depth lives here.

Repo-wide machinery the features sit on: progress reporting, per-feature gating, and the workflow-stage taxonomy that keeps settings and the command picker in step.

---

## ProgressReporter — Universal Progress Indicator

**Status**: ✅ Infrastructure + hot-list migration delivered (April 2026)

**Plan**: [docs/completed/progress-reporter.md](../completed/progress-reporter.md)

Unifies progress UX across LLM-calling code paths via one typed, phase-aware helper. Replaces the prior mix of `busyIndicator` (status bar only), `executeWithNotice` (one-shot toasts), and ad-hoc `new Notice(msg, 0) + setMessage()` copy-pasted across 8+ files.

### API

```typescript
import { withProgress, withProgressResult, ProgressReporter } from 'src/services/progress';

// Canonical call-site pattern
const r = await withProgress(
    { plugin, initialPhase: { key: 'working' }, resolvePhase: (p) => plugin.t.progress.foo[p.key] },
    async (reporter) => {
        reporter.setPhase({ key: 'fetching', params: { current: 1, total: 5 } });
        return await doWork();
    },
);
if (!r.ok) return; // reporter fired the toast — caller does NOT
use(r.value);
```

- **Three surfaces**: status-bar broker ticket (ambient) + persistent Notice (primary) + optional host-inline modal label
- **Terminal states**: `succeed() | fail(err) | cancel() | timedOut(ms)` — reporter owns all notifications
- **Typed phases**: `TKey` union narrowed to per-flow vocabulary; i18n-gated via `plugin.t.progress.{flow}.{phase}`
- **Cancellation**: optional `AbortController` → Cancel button in Notice; `reporter.signal` propagated to downstream work
- **Cancel sentinel**: `{ ok: false, error: 'cancelled' }` routes to neutral "Cancelled" toast, not red "Failed"
- **Stable DOM**: build once, mutate `.textContent` + CSS var; no focus loss, no listener leaks
- **Heartbeat watchdog**: 30s passive ping keeps status bar alive across long single-phase work; 3min leak protection

### Migrated flows (PR 2)

| Flow | Location | Pattern |
|---|---|---|
| Smart note — diagram + improve | [smartNoteCommands.ts:230](../../src/commands/smartNoteCommands.ts) | `withProgress<Phase>` with phase transitions |
| Newsletter — fetch + audio regen | [newsletterCommands.ts:43](../../src/commands/newsletterCommands.ts) | `withProgress` with per-item `triaging` phase |
| Multi-source summarize | [summarizeCommands.ts:449](../../src/commands/summarizeCommands.ts) | Persistent Notice + `setMessage` + `hideProgress()` on all exits |
| Multi-source translate (+ `translateNote`/`translateSelection`) | [translateCommands.ts](../../src/commands/translateCommands.ts) | **`withProgress` raw-phase** (waiting-state-ux Cluster B, June 2026) — shared elapsed ticker + status-bar broker + heartbeat; reporter spans the full op incl. assembly |
| Integration — resolve + merge | [integrationCommands.ts](../../src/commands/integrationCommands.ts) | **`withProgress` raw-phase** (waiting-state-ux Cluster B, June 2026) — replaced ad-hoc Notice + `showBusy`/`hideBusy`; inner catch `dispose()`s (not `fail()`) to avoid double-toast |
| YouTube summarize (pre-existing) | [summarizeCommands.ts:2277](../../src/commands/summarizeCommands.ts) | Ad-hoc persistent Notice (fixed April 2026) |

### Intentionally deferred (plan §11 Out of Scope)

- Kindle sync — already has modal-internal progress callback
- Presentation builder — already uses `GenerationProgressController` with phases
- Flashcards / canvas / generate / digitisation — already using correct ad-hoc pattern; cosmetic consolidation deferred to avoid regression risk
- `ChatModeHandler`/`FreeChatModeHandler` — modal-internal progress already good
- `embedScanCommands` custom progress-bar DOM — battle-tested
- Per-flow `ProgressPhase` unions — defined inline at each call site

### Waiting-state UX — shared elapsed indicator (✅ Complete, June 2026)

One visual language for long LLM waits. Cluster A extracted the SSOT `formatElapsed` ([elapsed.ts](../../src/services/progress/elapsed.ts)) + shared indicator ([progressIndicatorDom.ts](../../src/services/progress/progressIndicatorDom.ts)), rewired the chat thinking indicator onto it, renamed CSS to `.ai-organiser-progress-*`, and added the elapsed ticker to `ProgressReporter`'s Notice surface. **Cluster B** migrated the last ad-hoc progress notices (translate ×3 + integration resolve/merge) onto `withProgress` (see the two table rows above), dropping the nested `withBusyIndicator` in the LLM helpers (status-bar overlap rule — the broker owns one ticket). Code-audited (GPT + Gemini APPROVE) + live persona-verified (8/8: elapsed appears/ticks/clears, single status-bar ticket). Plan: [docs/completed/waiting-state-ux.md](../completed/waiting-state-ux.md).

### Tests

- `tests/progressReporter.test.ts` — 21 tests (state machine, surfaces, terminals, normalizeError)
- `tests/withProgress.test.ts` — 17 tests (Result contract, cancel sentinel, toast ownership)
- `tests/transcriptSanitizer.test.ts` — 8 tests (paste sanitizer for Minutes)

### Transcript paste sanitizer (April 2026 hotfix)

User pasted Office 365 HTML into Minutes transcript field → hundreds of `file:///…/msohtmlclip1/…/clip_imageXXX.gif` references survived to LLM output note → Obsidian CSP blocked each one → UI freeze. Fix: [src/utils/transcriptSanitizer.ts](../../src/utils/transcriptSanitizer.ts) strips file:// refs + markdown image syntax + bare clip_imageNNN tokens on paste (input) AND in `renderMinutesFromJson` output (belt-and-braces).

## Feature Toggles (per-feature on/off gating)

**Status**: ✅ Implemented (June 2026) — Clusters A (read-side gating) + B (toggle UI).

A **Features** settings section lets each feature be turned on/off. OFF ⟹ its commands don't
register, its settings (sub)section is hidden, its picker leaves are hidden, its owned
views/gutter/context-menu items are suppressed, its chat-mode entry is dropped, and its
background services don't init. Default is **Lean** (heavy-use trio chat/research/presentation +
common writing tools on; most add-ons off). Lifecycle is **reload-to-apply** (FT-5): only enabled
features register commands/views at load; toggling persists + re-renders settings, which shows
one reload banner (no notice per switch) whose button reloads AI Organiser through
`reloadSelf`, which then opens the settings page again at the same section (`settingsPageReopener`), because Obsidian takes away the page of a plugin that is turned off. The gating predicate is the SSOT — `isFeatureEnabled(settings, id)`.

### Core components
- `src/core/features.ts` — **pure data SSOT** (deep-frozen): `FeatureId` union, `FEATURE_REGISTRY`
  (`{id, labelKey, descKey, cluster, requires[], core?, defaultOn, absorbsLegacyFlag?}`),
  `FEATURE_CLUSTERS`, `FEATURE_BY_ID`, + the five ownership maps `SECTION_FEATURE` / `SURFACE_FEATURE`
  / `CHATMODE_FEATURE` (+ `LEAF_FEATURE` = the picker leaf's `feature` field) + `INFRA_SECTIONS`.
  Display copy lives ONLY in i18n (`t.features.*`); the registry holds typed paths (L1 dedup).
- `src/services/featureService.ts` — **pure** flag logic: `isFeatureEnabled` (core OR
  `(strict-boolean flag ?? defaultOn)` AND all `requires` enabled — fail-CLOSED on unknown id /
  malformed value / cycle, path-based DFS guard so diamonds resolve), `defaultFeatureFlags`,
  `resolveEnable` (transitive auto-enable + `also`), `dependentsOf`, `resolveDisable` (refuses core).
- `src/ui/utils/featureActions.ts` — `filterEnabledActions(actions, settings)` (FT-13): one shared
  seam for in-app action lists (chat-mode map, `EnhanceNoteModal`); no-`feature` actions are kept.
- `src/ui/settings/FeaturesSettingsSection.ts` — cluster-grouped toggles, core locked ("always on"),
  enable shows "also enabled", disable-with-dependents → `FeatureDisableConfirmModal` (FT-8).
- `src/main.ts` — `applyFeatureFlags` (FT-5): **single-flight**, routes through `saveSettings`,
  **full-snapshot revert** on failure (cascade-safe), `teardownFeature` on toggle-off (FT-12:
  semantic-search disposes vector store + nulls refs + detaches related-notes view; newsletter
  stops scheduler), awaited re-render (which draws the reload banner). First-run intro Notice gated by the persisted
  `featuresIntroShown` marker (FT-7).

### Six gating sites + the procedural tab
`registerCommands` loops `REGISTER_BY_FEATURE`; the picker filters leaves by `feature` + suppresses
empty groups/categories; `main.ts` onload gates views/gutter/context-menu items + background-service
init; `UnifiedChatModal` builds its handler map from `CHATMODE_FEATURE`; the **settings tab is
procedural** — every feature-owned child section passes through `renderIfEnabled(sectionId, fn)`
(the guard IS the consumer; a render-spy reconciles the captured ids against `SECTION_FEATURE ∪
INFRA_SECTIONS`), and empty umbrellas are removed post-render via `content.children.length === 0`.

### Key patterns
- **Fail-closed (FT-4)**: an id not in the registry is disabled; a leaf with no `feature` is hidden.
- **Legacy master absorption (FT-11)**: `enableSemanticSearch`→`semantic-search`,
  `newsletterEnabled`→`newsletter` are migrated into `featureFlags` (absorb-before-default order)
  and the flag becomes the **sole** gate — every gating reader was swept to `isFeatureEnabled`.
- **FT-9b extractions**: `registerMermaidChatCommand`, `registerPresentationCommands`,
  `registerInsertRelatedNotesCommand` were lifted out of shared/core registrars so a disabled
  feature's command can't leak into the native palette.
- **Completeness invariant**: tests assert every non-core feature is referenced by ≥1 ownership
  map, every picker leaf is tagged, the live section set = `SECTION_FEATURE ∪ INFRA_SECTIONS`, and
  every `labelKey`/`descKey` resolves in `en`.

### Tests
`tests/{featureService,featureRegistry,featureServiceGating,featureActions,commandPickerFeatureGating,settingsTabFeatureGating,applyFeatureFlags,featuresSettingsSection}.test.ts`.

**Plan** (completed): [docs/completed/feature-toggles.md](../completed/feature-toggles.md) · **Audit summaries** (gitignored): `docs/completed/feature-toggles-audit-summary.md` (+ cluster-A). GPT-5.4 per-cluster audits + consolidated Gemini gate **R1 CONCERNS → R2 APPROVE** over the union diff.

## Unified Feature Taxonomy (one SSOT, two projected surfaces)

**Status**: ✅ Implemented (June 2026)

Kills the taxonomy-drift class between the **Features settings menu** and the **Command Picker**: both now derive their top-level grouping from ONE shared vocabulary, and a CI test fails the build if they disagree. Pre-existing feature-toggle ownership maps (`LEAF_FEATURE`, `SECTION_FEATURE`) made this a completion, not a rewrite.

### The SSOT — workflow stages
- `src/core/workflowStages.ts` (neutral, pure): `WorkflowStage = 'capture'|'create'|'refine'|'find'|'maintain'`, `WORKFLOW_STAGES` (display order), `FeatureBoundary = 'external-account'` (v1, single member). NO i18n labels (live in `t.workflowStages[stage]`), NO Lucide icons (live in `ui`). Stage rule: **capture pulls NEW content in; find operates over EXISTING vault content.**
- `src/core/features.ts`: `FeatureDef` carries `stage: WorkflowStage` + `boundary?: readonly FeatureBoundary[]` (replaced the old `cluster`/`FeatureCluster`/`FEATURE_CLUSTERS`). All 24 features re-staged.

### Two projections (rhyme, not identical)
- **Settings** (`src/services/featureProjection.ts` — pure, structure-only, no `t`/icon): `projectSettingsGroups(registry)` folds → Core (the `core` flag wins) → the 5 stages → **Integrations** (features whose `boundary∋'external-account'`), `defaultOn`-first within each group. `FeaturesSettingsSection` renders it; `src/ui/settings/featureStagePresentation.ts` maps group→icon/label (keeps Lucide/i18n out of `services`).
- **Picker** (`CommandPickerModal.buildCommandCategories`, built from the action registry since the navigation plan): the top level is the picker **sections**, not the stages (contract revision, docs/plans/navigation-discoverability.md decision 8). Each action declares its `stage` in the registry; All actions is ordered by stage, the stage chips filter it, and each row's stage chip shows the declared stage. "Manage"/"Essentials" retired earlier (`Essentials→Pinned`); the old stage category ids in `pickerExpandedCategoryIds` migrate to `all`.

### The drift-killer (the deliverable)
`tests/crossSurfaceTaxonomy.test.ts` asserts both surfaces are derivable from ONE declared dataset — **no UNDECLARED divergence**: every feature/leaf `stage` ∈ vocab; every top-level picker category is a section (never a stage) and every All actions row's stage chip equals its declared stage (this replaced the old "leaf stage === category id" assertion); `pinned` holds only genuine cross-listings (real stage + same object in the stage category + `canonicalCategoryId === 'pinned'`); the Integrations float is driven ONLY by `external-account` (kindle/newsletter float; **bases + notebooklm do NOT** — both are LOCAL tools, no remote-account auth); every cross-stage `leaf.stage` is an enumerated declared override; completeness (every non-core feature reachable). Any new feature/leaf placed inconsistently fails CI.

### Key patterns
- **`stage`/`boundary` are declared data.** Since the navigation plan the picker is built from the action registry (`src/core/actionRegistry.ts`), and an action's `stage` drives the All actions order, its filter chip and its row chip.
- **`external-account` = genuinely authenticates/transmits to a remote account** — never "relates to an external product." Mislabeling a local tool would pollute the settings privacy signal.
- **`stage` is required on every `ActionDef`** (the registry type); it stays optional on `PickerCommand` only because group rows carry none.

### Tests
`tests/{featureProjection,featureRegistry,crossSurfaceTaxonomy,commandPicker,commandPickerFeatureGating,settingsMigration}.test.ts`.

**Plan** (completed): [docs/completed/unified-feature-taxonomy.md](../completed/unified-feature-taxonomy.md). `/cycle` autonomous: GPT per-cluster audits + consolidated Gemini gate **APPROVE** ("brilliant architectural enforcement mechanism").


---

## Settings UI Map

Where every settings group lives, and the collapsible mechanics behind them. The
[Unified Feature Taxonomy](#unified-feature-taxonomy-one-ssot-two-projected-surfaces)
above is what keeps this map and the command picker from drifting apart.

### User Task-Based Organization


Organize by **user mental model**, not technical implementation:

**Settings:** Collapsible sections (10 groups) - Setup → Core → Advanced → Preferences → Config
```
▾ Your AI                  — What works, what is missing, the check           [open by default]
▾ AI Provider              — Configure your main LLM provider                [open by default]
▸ Specialist Providers     — Dedicated providers for YouTube, PDF, Audio, Flashcards
▸ Tagging                  — AI-powered tag generation and management
▸ Summarization            — Summary styles, personas, and output options
▸ Capture & Input          — Audio recording, image digitisation, sketch pad
    h2 Audio & Recording
    h2 Smart Digitisation
    h2 Sketch Pad
▸ Meeting Minutes          — Generate structured meeting minutes from transcripts
▸ Vault Intelligence       — Semantic search, RAG, and canvas visualizations
    h2 Semantic Search
    h2 Canvas Boards
▸ Integrations             — External tools and export options
    h2 Obsidian Bases
    h2 NotebookLM
    h2 Document Export
▸ Preferences              — Language, interface, and mobile settings
    h2 Language & Interface
    h2 Mobile
▸ Advanced                 — Configuration files and management
```
**AI provider section** (`LLMSettingsSection`) has two layouts, each with exactly one Advanced `<details>` (closed; its summary counts the settings inside that differ from defaults, list in `azureEffectiveFields.ts`):
- An Azure main provider: Connection, Chat, Search, Transcription, Read aloud, Web search, Replace a model name, Advanced.
- Otherwise: service, provider, key, model, endpoint (custom / OpenAI-compatible only), test, Replace a model name, Advanced.

A model field that changes a request is never hidden. A deployment field edits whichever stored value is in effect (`resolveDeploymentField`) and says so for a per-feature override. Opening the section writes nothing, and `tests/requestFidelityGolden.test.ts` pins request bytes: a UI change must not update that snapshot.

**Collapsible state:** Persists across re-renders via `expandedSections: Set<string>` on tab instance. Toggle listener updates Set; `createCollapsibleSection()` reads from Set on re-render.

**Sub-collapsible sections:** Umbrella groups (Capture & Input, Vault Intelligence, Integrations, Preferences) use `createSubCollapsibleSection(container, id, title, icon)` to wrap each child section class in its own nested `<details>`. The same `expandedSections` Set tracks state. CSS class `ai-organiser-settings-sub-section*` styles the nested headers; inner `h2.ai-organiser-settings-header` is hidden via CSS (sub-collapsible summary is the visual header).

**Command Picker Categories** (`CommandPickerModal.ts`) — output-anchored, two-layer:
```
Essentials   ← User-configurable favourites (max 5; default = chat / search / quick peek)
Create       ← Write + Visualise sub-groups + 3 direct leaves
Refine       ← Mutations on existing notes (flat)
Find         ← Search at top + Discover / Audit-vault sub-groups
Manage       ← Recurring + admin (flat)
```

**Modal Sections:** Inputs first → Options → Actions last

### Visual Hierarchy

**Settings structure:**
- `<details>/<summary>`: Collapsible top-level containers (with chevron indicators)
- `h1` + icon: Main sections (`createSectionHeader(title, icon, 1)`) - hidden inside collapsibles via CSS
- `h2` + icon: Subsections (`createSectionHeader(title, icon, 2)`)
- `h4` plain: Group labels (`createEl('h4')`)

**Summary sections:** Title + icon + description in collapsible header
**CSS:** `.ai-organiser-settings-section-content > h1` hidden (summary already shows title)

**Icons:** Every section/command needs contextual Lucide icon. Use `sparkles` for AI actions.

**Buttons:** Primary = `mod-cta`, destructive = `mod-warning`


### Visual Hierarchy


**Settings structure:**
- `<details>/<summary>`: Collapsible top-level containers (with chevron indicators)
- `h1` + icon: Main sections (`createSectionHeader(title, icon, 1)`) - hidden inside collapsibles via CSS
- `h2` + icon: Subsections (`createSectionHeader(title, icon, 2)`)
- `h4` plain: Group labels (`createEl('h4')`)

**Summary sections:** Title + icon + description in collapsible header
**CSS:** `.ai-organiser-settings-section-content > h1` hidden (summary already shows title)

**Icons:** Every section/command needs contextual Lucide icon. Use `sparkles` for AI actions.

**Buttons:** Primary = `mod-cta`, destructive = `mod-warning`


### Async Rendering


Await async `display()` methods to maintain order:
```typescript
await this.summarizationSection.display();  // Correct
```

### Modal UX

- **Dependency-first:** Documents → Dictionary → Audio (extract terms before transcription)
- **Inline controls:** Place actions next to affected items (Gestalt proximity)
- **Progressive disclosure:** Collapse advanced options

---

## Command Picker Architecture

### Current layout (navigation plan, 2026-11)

```
What's waiting      ← one row "What's waiting for me (N)" while something waits (opens the waiting page)
For this context   ← the menu's rows for what is open or was clicked, then what else is bound to it
Pinned             ← user favourites (max 5; default Chat / Semantic search / Quick peek)
Jobs               ← Meeting recording to minutes, Process my inbox (GuidedJobModal)
All actions        ← every ready daily action, flat, by stage; stage chips filter it
                     └ Available to turn on (n)   ← actions of off features: open activation
Setup and tools    ← every ready setup / tool action (Set up …, Manage index …)
```

- **One action registry** (`src/core/actionRegistry.ts`): one `ActionDef` per public command.
  `kind` picks the section, `stage` the order and chip, `labelKey` the one label on every
  surface (`actionName(t, id)` in every `addCommand`). `HIDDEN_COMMANDS` lists the deliberate
  exceptions (highlight colours, the picker itself). `tests/actionRegistry.test.ts` runs every
  registrar on desktop and on mobile with every feature on and fails on an unclassified id.
- **Availability** (`src/core/actionAvailability.ts`): `desktop-only` → `feature-off` →
  `needs-setup` → `missing-key` → `wrong-target` → `ready`, with every unmet reason.
- **Off features are discoverable, never runnable.** Their actions sit under "Available to turn
  on" (open until the user closes it: `pickerAvailableExpanded`). The row is operable (not
  `aria-disabled`), says "Feature off", and opens `FeatureActivationModal`: what the feature
  does, the actions it adds, the features turned on with it, its setup, "Turn on and reload".
- **Activation** (`src/services/featureActivation.ts`): one `saveSettings` holds the flags and
  the resume intent (`pendingResume`, versioned, ≤10 min); a failed write reverts both. The
  reload goes through `src/services/pluginLifecycle.ts` (Obsidian's internal plugin manager,
  checked first); without it, or if the re-enable fails, a guidance code tells the user what to
  do. After the reload the chosen action is offered once ("Continue: …"), never run.
- **Context and menus** (`src/core/contextResolver.ts`, `src/ui/pluginMenu.ts`): roles come only from path, extension, plugin-written frontmatter and settings. `src/ui/pluginMenu.ts` is the ONLY handler of `file-menu` / `files-menu` / `editor-menu`; a feature contributes with `addMenuProvider` from its registrar (so an off feature contributes nothing). Both open the short menu below: a computer beside the item, a phone or tablet on its own. The item stands on touch as a group of its own directly under the menu's label and quick buttons (`mobileSection`), because a section Obsidian does not know comes last, below the edge of the screen. Scoped targets run through `runAction` (`src/services/actionRunner.ts`) and only actions with a binding accept a file.
- **Settings that are gone** (`src/core/removedSettings.ts`, values in `src/core/fixedValues.ts`): at every load, when the file holds an old name (an older version on another device writes them back), `keepSettingsCopy` first writes `settings-before-clean-up.json` in the plugin folder (whole file at the first time, never written again, no keys; later values per name go into `settings-before-clean-up-later.json`), then `carryRemoved` takes the names out. No copy, nothing taken out. To remove a setting: add its name there, its old label to `t.settingsSearch.gone` and a changed value to `tests/removedSettings.test.ts`, which fails while any other source file reads the name.
- **Settings search and welcome**: the tab searches the live DOM on each query and restores the user's open/closed state on clear. `planSearch` (`settingsSearch.ts`) picks the part of a section where all words are found, hides the parts without them and scrolls to the best one; rows that hold every word get a mark. `planAside` adds what is not on the page: sections of features that are off, read from the language file (`sectionTexts.ts`), with a button to their switch, and settings that the app decides now by their old names (`t.settingsSearch.gone`); `FirstTimeModal` shows once on a new install (`welcomeSeen`, decided from the raw saved data).
- **The first time** (`src/ui/modals/FirstTimeModal.ts`): which AI, its key (or the address from IT, or the program on this computer, not on a phone), one check, one summary at the end of a note. Also opened by the action `open-welcome`, the row "Set up your AI" in the settings, and Summarize without a usable AI. One thing runs at a time: editing a field, Back, Stop and closing end it, and a late answer changes nothing. "It answered", "saved, not tested" and a failure are three different answers. How it checks and stores: [azure-and-llm](azure-and-llm.md#the-main-ai-check-and-store).
- **Adding an action**: one registry entry + its i18n label and description. Every surface
  picks it up; the classification test forces the decision for any new command id. A `daily`
  action must also say where it sits in the right-click menu (`menu`: a group, or
  `'search-only'`); the type and `tests/actionRegistry.test.ts` refuse one that does not.

### The short menu

```
Computer: right-click > AI organiser ▸      Phone and tablet: AI organiser… opens it on its own (a sheet on a phone)
  ● the next step, when one waits             the name of the note
  up to 5 rows in all                         ● On your computer: review the actions     ← only told
  ─────                                       rows · ─────
  ★ up to 2 own stars that fit                ★ stars · More for this note…
  More for this note… / All actions…          What's waiting, in all notes (5)
```

`planMenu` says what can run, `shortMenu` (`src/ui/shortMenu.ts`, pure) makes the rows of it, `pluginMenu.ts` only draws them. The last row
opens the full window for the same thing, which starts with the same rows (`windowRows`) and then lists everything else. The star icon on the
left and the hotkey open that window. The approved rows are a fixture, `tests/fixtures/shortMenuRows.ts`: change it only with the design.

- **Names.** `src/core/menuNames.ts` gives an action its name for the clicked thing ("Ask about this PDF"). Ctrl+P and All actions keep the registry name, which stays an alias of the row, so the search finds both. A feature's own title is used only where the table has none, such as protect or unprotect.
- **A step that only the computer can do** is shown on a phone or tablet while it waits, and a tap says where to do it. Who still has to be named is known only on the computer that runs the meeting pipeline, so on a phone that row is about the actions.
- **The main action of a PDF or picture that cannot run** (`MAIN_ACTION`) has a row "…: turn on…" (feature off) or "…: set up…" (no AI can do it). It opens `MenuOfferModal` and never runs the action itself. "Don't show this row again" is kept in `menuHiddenOffers`.
- **What the AI can do** is `answerJob` on the last look-up (`src/services/aiFactsSnapshot.ts`): made after the start and after each save, and again when a menu finds it older than 10 seconds. A menu never waits for it. Not known means that nothing is said to be missing. The job per action is in `src/core/actionAi.ts`.

**One set of rules for every way in** (`src/core/noteKind.ts`, pure). `menuFactsOf` says what is true of the clicked thing; `noteKind` picks one
kind (meeting, coming meeting, hand-back, empty, link, person, project, inbox note, note, or a file type); `rowsOf` gives the rows of that kind in
one fixed order. `planMenu` keeps the first five that can run on the clicked thing. Right-click, three dots, long-press, the full window, the
star icon and the hotkey all get their list from `planForTarget`, so the same note gives the same rows everywhere (`tests/menuWaysIn.test.ts`).
To change a row, change the table; do not rank or filter at one way in.

- **The inbox only adds.** Any kind of note in an inbox folder gets File this note, and it is never the row that falls off. A note for a coming meeting does not: its meeting takes it along.
- **Mostly a link** wins over person, project and inbox: at least one web address, and at most 400 characters beside it (`LINK_NOTE_MAX_TEXT`), in a note of at most 8,192 (`LINK_NOTE_MAX_SIZE`), so that the kind is the same before and after a note was opened. `scripts/menu-kind-counts.mjs` prints, in counts only, how the rules read a vault.
- **What lies under the pointer** (a picture, a diagram, a source) comes first for a right-click in the text. Marked text has its own list, from every way in.
- **A brief, a catch-up episode and minutes** keep their one own action first, then the list of their kind.
- **A row that cannot run is left out**, never replaced. A note that is not open has the rows of the same note when it is open; only Record is missing, because its window offers to put the recording in the open note.
- **Building a menu reads no file.** What only the text can tell is remembered (`src/services/textMarks.ts`): when a note is opened, when Obsidian reports a change, and for the small notes by one reader that starts after the layout is ready (`TextMarks.fill`, one note at a time, newest first, 2,000 at most per session). A large note that was not opened yet is an ordinary note; only whether it holds web addresses or is an outline is then unknown.

Without Obsidian's submenu API the same rows stand flat in the first menu.

- **The contract: an item runs on the thing that was clicked, or it is not there.** Each placed
  action declares its relation to the open note (`scope`, `src/core/menuGroups.ts`):
  `item` works only on the clicked thing; `global` never reads the open note, so it may be offered
  anywhere; `aware` uses the open note when there is one, so it is offered only when the open note
  was clicked, or with nothing open (and then refuses if a file was opened since).
  A wrong `scope` breaks the contract silently, so `tests/menuScope.test.ts` runs every `global`
  command and fails if it asks for the open note. The two exceptions are named there.
- **How a clicked file reaches an action** (`src/ui/menuPlan.ts`, pure): the provider's own
  binding, else the file handler in `ACTION_TARGET_HANDLERS`, else, only when the clicked file is
  the open one, the command itself, else, with `opens: true` in the registry, the clicked note is
  shown first and the command runs on it (`src/ui/openThenRun.ts`). That route checks after every
  wait that the clicked note is the open one, and runs nothing when it is not. A command with
  `opens` takes its note before its first wait, or in the window it opens at once. Prefer a handler
  when the note need not show; use `opens` when the action writes in the text or stands beside it.
  An action with neither is not offered on a closed note, and `tests/menuWaysIn.test.ts` names it
  with the reason. In the full window for a note, a folder or several files, an action found by
  searching follows the same rule: it runs on that, or says what to open first.
  A handler with `only` (`src/services/actionRunner.ts`) is for one kind of file: a PDF, a recording or a picture that was clicked.
  On a note the same action runs as its command does. Nothing of the open note is taken along, and a result goes to a note of its
  own at a click (`src/services/resultNote.ts`). Where the name would not say what happens, `menuNames.ts` gives the row its own.
  `boundOnly` keeps an action to the first of these, for a command that by itself may open something
  else (**Name meeting speakers** opens the waiting meetings first).
- **Which files an action fits** is `on`, a list of facts (`meeting`, `audio`, `handback`, …)
  computed in `menuFactsOf` (`src/ui/menuPorts.ts`) with the same tests the commands use.
- **An action that cannot run now is hidden**, not greyed out: feature off, wrong platform,
  missing index, or the command's own check says no (`commandReady`, which fails closed).
- **One home per action** (`menu.group`), the subject it belongs to; it orders what the full window lists for a thing: everything about a meeting is under Meetings and audio, whatever it does.
- **Limits** are data: at most `MENU_GROUP_MAX` per group (counted with every feature on), 5 rows at the top (`MENU_TOP_MAX`).
  Nothing is ranked by use. Search only, by choice: set-up, the pending-integration commands,
  index and vault upkeep, offload, Bases, embed scans and the smaller NotebookLM commands.
- **Labels name the outcome and where it goes** ("Review meeting actions for Google Tasks"), and
  keep the old wording as a synonym.

### Earlier layouts (mechanics still apply)

The taxonomy block below is the **pre-2026-06 layout**, kept for the mechanics it documents
(cross-listing, requirement gating, legacy aliases).

**Command Picker Categories** (`CommandPickerModal.ts`) — output-anchored, two-layer (locked 2026-05-02):
```
Essentials   ← User-configurable favourites (max 5; default = Chat / Search / Quick peek)
Create       ← Outputs (verb-anchored sub-groups + 3 direct leaves):
               • Write       (summarize, minutes, translate, export note, export minutes)
               • Visualise   (presentation, diagram, sketch, 3 canvas variants)
               • Audio narration / Flashcards / Tags (direct leaves)
Refine       ← Mutations on existing notes (improve, integrate, digitise, etc.)
Find         ← Search (chat + semantic-search at top via cross-listing) +
               • Discover    (web reader, research, find related, insert related)
               • Audit vault (find embeds, tag network, collect tags)
Manage       ← Recurring + admin: Kindle, Newsletter, recording, dashboards,
               metadata migration, NotebookLM export
```

**User-configurable Essentials** (added 2026-05-02): `settings.pickerEssentialsCommandIds` (max 5). Empty = static defaults. UI in *Settings → Preferences → Quick commands* — its own collapsible sub-section (`QuickCommandsSettingsSection`, `sub-quick-commands` registered in `INFRA_SECTIONS`, extracted from `InterfaceSettingsSection` 2026-06-07) — pick from any leaf via FuzzySuggestModal. Selected leaves keep cross-listing identity (same `PickerCommand` object reference), so search dedup still works.

**Sub-grouping**: only Create + Find. Refine and Manage stay flat (≤ 8 leaves each). Sub-group labels are action-verbs (`Write`, `Visualise`, `Discover`, `Audit vault`) — sub-groups collapse by default; user expands via chevron click.

**Cross-listing**: a starred action stands in Pinned and in All actions. Browse mode renders both; the search shows it once.

**Search of the full window** (`src/core/actionSearch.ts` decides what matches, `searchActions` in `commandPickerViewModel.ts` where it stands, `src/ui/modals/settingsResults.ts` the settings). Up to four parts, each with a heading but the first: what can run now, **Not ready yet** (a requirement, the wrong kind of note, or an AI that cannot do it: known, never guessed), **Turned off** (choosing one opens activation), **Settings** (set-up actions and tools, settings sections, and what became of settings that are gone). Every typed word must be there; a whole word beats the start of one, a name beats the other words (`synonyms`, `synonymKeys`, the names in `menuNames.ts`), and a row for the thing the window was opened for gets a bonus: only the exact name of another action comes before it. Descriptions, stages, old homes, parts of words and Obsidian's loose match are asked only when nothing else is found. Everyday words go into the action's `synonyms`; `tests/menuSearchWords.test.ts` holds 44 typed texts with the action each should find. The settings use the matching, texts and gone list of the settings page; a section added, moved or renamed there changes `SETTINGS_PLACES`, and `tests/menuSearchSettings.test.ts` draws the page and fails until it does.

**Requirement gating**: Each leaf declares `requires?: RequirementKind` (`'none' | 'active-note' | 'selection' | 'vault' | 'semantic-search'`). The picker renders an orange chip + dims the row + intercepts clicks with a Notice when the precondition isn't met. Built into `pickerRequirements.ts` with a minimal `RequirementContext` (no Obsidian `App` dependency — fully unit-testable). Context is rebuilt per render AND per click — no cache leak across the boundary.

**Backward-compat search**: Each leaf optionally declares `legacyHomes: string[]` (e.g. `'active-note-export'`); the helper auto-derives legacy aliases (`'active note'`, `'export'`) so users who learned the old taxonomy still find moved commands.

**Command Picker Architecture**: Custom `Modal` (not FuzzySuggestModal) with inline tree expansion. Pure view-model logic in `commandPickerViewModel.ts` (`buildVisibleItems`, `flattenSingleChildGroups`, `searchActions`). Browse mode = expandable tree; search mode = the parts of `searchActions` (see above), with `prepareFuzzySearch()` as the last fallback for typing errors. 38 unique commands surfaced (41 picker rows including 3 cross-listings). All commands have i18n descriptions shown on highlight.

**The picker's window on a phone** draws its own box (`ai-organiser-command-picker-box`), never Obsidian's `.prompt`. On a phone Obsidian lays a `.prompt` out as a sheet with its search box at the bottom; inside a `Modal` that box lay below the screen, and focusing it made the browser scroll the menu out of its own sheet, which left it blank. So: only the list scrolls (the box is `overflow: clip`, and the list is positioned, because an absolutely placed label inside a row otherwise stretches the box), the box ends above `--keyboard-height`, and on a phone or tablet the list takes the focus on opening, so the keyboard comes only with a tap in the search box (`tests/commandPickerFocus.test.ts`).

### Inbox menu, names and icons (flow cluster D)

- **One inbox entry.** The menu's tasks group holds **Process my inbox** (`process-inbox`) where *Find tasks in inbox*, *Read new captures* and *Review captures* used to be. Those three stay registered, are `search-only` in the menu, and stay in Ctrl+P and the picker by their own names (their old names are also search words on the new action). With no inbox folder chosen the command opens the job's checklist; otherwise it opens the waiting page at its **Inbox strip** (`inboxStrip`, pure: "28 notes: 15 meeting notes, 3 recordings to read, 10 other notes", with *Read captures (N)* and *Find tasks in N notes*, which start the existing commands and their existing consent; opening the page sends nothing). `What's waiting for me` is a daily action and the first of its group.
- **File this note** (`file-note`) is in the tasks group, scope `item` on a meeting or note, and `boundOnly`: only the contribution `registerFilingCommands` adds (`addMenuProvider`: a Markdown file inside an inbox folder, while `noteFilingOn`) puts it in the menu, so it never shows where it would only say "not in inbox"; Ctrl+P and the picker are unchanged. Outside the inbox nothing offers it. The waiting page keeps its scroll place and the focus on the inbox heading across redraws (`ProcessView.draw`); only the inbox request and "Show more" move it. A meeting note's rows are Name meeting speakers and Review meeting actions while they wait, then Update, Add, Share and, in the inbox, File this note.
- **A meeting note: one item per job.** **Share this meeting…** (`share-meeting`) opens the window with the short version, to copy or save as Word. **Add to this meeting…** (`add-to-meeting`: documents, or the call's transcript, each while its own setting is on) opens `PickActionModal`; one choice runs at once. `copy-meeting-actions`, `export-meeting-docx`, `add-meeting-documents` and `add-call-transcript` stay registered and `search-only`. On a meeting note the Meetings group lists the actions declared `on: ['meeting']` and, after them, the ones that start something new and read no open note (`scope: 'global'`: import, record, from a transcript). An action that would read the open note and is not declared for a meeting stays out (new minutes). Its top items are its own (the note's summarize and enhance do not fill a free slot).
- **Limits.** The tasks group has at most 9 declared actions (`MENU_GROUP_MAX.tasks`, lowered from 10); no other limit changed.
- **Icons: one meaning each.** No two daily actions of one menu group share an icon (`tests/ingestionMenusD.test.ts`). Page `list-todo`, Review meeting actions `list-checks`, Process my inbox and the tasks group `inbox`, File `folder-input`, Find tasks `search-check`, Read captures `scan-text`, Review captures `clipboard-check`, AI hand-back `package-check`.

## Feature guide (What AI Organiser can do)

`src/services/guide/featureGuide.ts` (pure) is the one list of what a person can do: name, one sentence, on or off, and what it still needs. It asks the owners (`isFeatureEnabled`, the filing and rhythm gates, `answerJob`, `evaluateSetup`, `captureBlocker`) and claims nothing it cannot read (a sign-in, an AI look-up that failed). Any screen that explains features draws from it; a new feature needs an entry in `GUIDE_ITEMS` (a type error otherwise). `guideNote.ts` writes the note into the output folder only when the action `open-feature-guide` is run: one owned block `aio:guide`, text outside it untouched, no AI call, no setting value.

## Process view (What's waiting for me)

`src/ui/views/ProcessView.ts` (a workspace view, command **What's waiting for me**, id `open-process`) is the one page for everything that waits for the
person. It exists, with its command and its status item, only while `plaud-import`, `capture-inbox`, `inbox-sweep` or `ai-workspaces` is on
(`processViewActive`; registered from `registerCommands` and `main.ts`, not through a per-feature registrar); with none on, nothing is registered.

- **One owner, one snapshot** (`src/services/process/waitingStore.ts`, plugin-scoped as `plugin.waitingStore`): runs the readers
  (`waitingSources.ts`), keeps one immutable `WaitingSnapshot { revision, groups, count, parts, complete, processing, reading }` and tells
  its subscribers. The page and the status item only subscribe, so the number cannot differ from the page. A request while a read runs
  makes exactly one more read; a result older than the newest published revision is dropped; a read that throws keeps the last numbers and
  marks the snapshot incomplete. Requests are coalesced (trailing, 1.5 s) unless `immediate` (the page opening, Refresh,
  `refreshProcessViews`, which now asks the store). Sources, each subscribed once and released on unload: the Plaud runtime (recordings,
  processing, names), the metadata cache and vault create/rename/delete (undecided actions, hand-back notes), the capture journal
  (`captureInboxCommands` calls `waitingStore.follow`), `saveSettings` (features and folders) and the window becoming visible.
- **Pure model** (`waitingModel.ts`): `meetingItems` (one row per meeting or voice note; main step names first, then Review actions; two
  notes sharing one id are two rows with Open only), `collectMeetingNotes` (metadata cache only, strict `meetingIdentityOf`, the review's
  protected and left-out folders by path), `recordingItems`, `buildSnapshot`, `sliceRows`. Groups, in order: new recordings, meetings,
  captures, AI hand-backs, held tasks. No vault file is read to draw the page or the count (tags, properties and terms of the review's
  keep-out policy need the text and are applied by the review itself).
- **Rules the page keeps**: opening it starts no provider call and no Google call and never claims the importing or reviewing computer
  (`tests/waitingSources.test.ts` hands it a runtime that throws on anything but a read). Rows beyond 50 per group: "Show 50 more", with the
  focus on the first new row, a limit per group. Signed out, "processing N recordings" and the "note is ready" notices stay in
  `PlaudStatusBar`; the page shows processing as a muted line, never counted.
- **One status item** (`src/ui/components/WaitingStatusBar.ts`, desktop only): "N waiting for you: …" with the two largest parts, tooltip with all of them. It replaces the
  separate names, unreviewed-actions, new-recordings and captures counts (`CaptureInboxStatusBar` is gone). Count zero with an unreadable
  part: "Waiting list incomplete"; count zero while captures are read: "Reading N captures"; hidden only when nothing waits, nothing failed
  and nothing runs.
- **Filing on the page** (`noteFilingOn`, default off; see [inbox-sweep](inbox-sweep.md#filing-a-note-from-the-waiting-page-help-me-file-notes)): a sixth group
  `filing` ("Notes to file", `inboxScan.ts`, from the same metadata-cache pass), a `file` action as the main step of a meeting row in an
  inbox folder (second button while actions wait), notes set aside with `aio-later` left out of every group and count and shown as one muted
  line with **Bring back now**, and the store's **day timer**: one timer for the next due local day, set again after every snapshot,
  released on dispose, with window focus and visibility reading again. With the setting off none of this exists: no group, no button, `aio-later`
  means nothing.
- **Shared row**: `src/ui/components/ActionRow.ts`. Not built here: the hand-back and sweep reviews using the same row, and the
  operation-index "interrupted" group.

- **Weekly review mode** (weekly rhythm switch on): the page gets a review mode (`startReview`, steps in `weeklyReviewSteps.ts`, readers in `services/rhythm/weeklyReviewService.ts`); the command `weekly-review` opens the page and starts it. See [weekly-rhythm](weekly-rhythm.md#weekly-review-cluster-g). Off, the page head and groups are unchanged.

## Saving settings

`plugin.saveSettings()` is the one way to save settings, and it rejects only when they were **not** written. A service that fails to restart afterwards is logged, not a failed save.

- **After a failed write the next one waits a moment** (`pluginDataStore`), so the caller that failed can put its value back first. All settings are written as one object, so the next save would otherwise store the value being undone.
- **A failed save is tried once more a second later** with what is live by then, so a control that ignores the result loses nothing. If that fails too the person sees `settings-unsaved`.
- **A caller that puts its own value back uses `putBack`** (`src/core/settingsRollback.ts`) or checks identity itself: a value changed since is never overwritten. For a single control use `saveSetting` (`src/ui/settings/saveSetting.ts`).
