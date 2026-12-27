# AGENTS.md

This file gives AI coding agents the context they need to work in this repository.

> **Canonical shared context.** Every AI coding agent reads this file: Claude Code,
> Copilot, Cursor, Windsurf, Codex. [CLAUDE.md](./CLAUDE.md) is a thin addendum that
> `@`-imports it and holds Claude-Code-only notes. Edit shared rules here, not there.
>
> **Layout, and why.** Codex reads only the first 32 KiB of this file, and a longer file
> is cut silently. So the rules whose loss would be a safety failure come first: the
> cross-cutting invariants, the release and version rules, and the Obsidian review-bot
> rules. They end at the `agents-md:kernel-end` marker below, and everything above it
> stays under 30 KiB. Architecture, build and subsystem detail follow the marker.
> Add new tripwires above the marker (keep it short), and add depth below the marker or
> in [`docs/features/`](docs/features/).
>
> **This file holds invariants, not dossiers.** Every agent loads it every session, so its
> size is a per-session cost. Operational detail for a subsystem (pipelines, component
> inventories, test rosters, phase histories) belongs in `docs/features/`, with a
> *what-it-is / when-you-need-it / pointer* stub in [Feature Subsystems](#feature-subsystems).
>
> **Enforced.** `node scripts/.claude-skills/check-context-drift.mjs --strict` fails on
> `ctx/oversized-agents-md` past **92 000 characters**. Condense a dossier into
> `docs/features/<domain>.md` instead of raising the cap. Raising it needs a justification
> recorded in `.claude-context-allowlist.json`.

## Cross-Cutting Invariants

Rules that bind **every** subsystem. Each was learned from a real defect, and the subsystem
doc named alongside carries the incident. Breaking one is how a silent failure gets shipped,
so treat them as more than style.

**Models and providers**
- **Don't hardcode a model version.** Use `latest-*` sentinels or the provider's own
  `*-latest` alias, resolved against the live catalog, so a model release needs no code change. Azure is the stated exception and
  says so explicitly: deployments lag, so its adapters pin concrete defaults
  (`src/core/azureDefaults.ts`, the only place).
- **Don't test a model's name at a call site.** Family and version rules live in
  `modelCapabilities.ts`, written as "this generation and later", so a new model inherits them.
- **Which AI can do a job, and what it needs, is in `src/services/aiJobs.ts` only.** A screen or menu asks `answerJob`; it never lists companies itself.
  What is not in the list is not available. Change it together with the route: `tests/aiJobsContract.test.ts` compares them. -> [azure-and-llm](docs/features/azure-and-llm.md#which-ai-can-do-which-job)
- **`useMainKeyFallback: false` for every specialist provider** with no main-LLM
  equivalent (Deepgram, Cohere visual, the narration enhancers). Without it the resolver
  silently hands out the user's main LLM key and the call 401s somewhere confusing.
  -> [azure-and-llm](docs/features/azure-and-llm.md)
- **In Azure mode there is no silent fallback to a personal key.** A missing Azure
  surface raises a clear error; it never quietly borrows another credential.
- **A misconfigured Azure provider installs `NullLLMService`** — a separate fail-closed
  class with no network path, not a flag on the real service.

**One home per helper**
- **Don't copy a function into a second file, however small.** Look in `src/utils/` (`smallHelpers.ts`, `typeGuards.ts`) and `tests/helpers/` first,
  because a fix to one copy misses the others. A red `npm run arch:drift` is cleared, never left. -> [build-and-deploy](docs/features/build-and-deploy.md#architecture-drift-what-red-means)

**Opt-in discipline**
- **A new capability ships default-off and byte-identical when off.** "Whisper stays
  forever": the existing path stays reachable and unchanged. Prove it with a test that
  pins the off-path output, not by inspection.
- **Fail closed on anything unknown** — an unrecognised feature id, capability or
  provider is disabled, never assumed available.

**Contracts and failure**
- **Return `Result<T>` from `src/core/result.ts` at service boundaries**, not a
  hand-rolled `{ success, error? }` bag. Batch operations use `BatchResult<T>`.
- **A service-boundary export does not reject past its contract.** Wrap throws into
  `Result.err`, so callers handle one failure shape.
- **Schemas degrade, they do not hard-fail.** A fixable structural or length problem
  truncates, pads or coerces; only a genuine structural break errors. An LLM repair
  retry reproduces the same mistake, so a rejecting schema turns one bad field into a
  dead generation. -> [presentation](docs/features/presentation.md)
- **Use the logger, not `console.log`.** Call `logger.debug/warn/error('Tag', msg)` from
  `src/utils/logger.ts`; debug and warn are suppressed unless `debugMode` is on, so user consoles stay quiet.

**Writes and egress**
- **Every command note-write goes through `applyNoteEdit`** — ESLint-enforced in the
  command layer, where a direct `editor.setValue` / `replaceRange` / `vault.modify` is a
  lint error. After any wait (an AI, a window) hold the note and use `writeResult`: a tab keeps its editor when another note is opened in it. -> [content-pipeline](docs/features/content-pipeline.md)
- **Outbound HTTP uses Obsidian's `requestUrl`** (via `abortableRequestUrl` where
  cancellation matters). Native `fetch` is only for SSE streaming, which `requestUrl`
  cannot do.
- **Every Azure egress is paced** through the per-deployment pacer, and the lease is held
  only for the in-flight request — never across a backoff.
- **Every write that can touch a user note honours protected folders** (`src/core/protectedPaths.ts`):
  call `assertWritable` / `assertWritableActive` / `guardActiveNote` before the write, or confine
  the write to a plugin output root. `tests/protectedWriteSites.test.ts` fails on any unclassified
  write-API call site, so a new site must be added to its manifest with a class and a reason.
  -> [vault-tools](docs/features/vault-tools.md)
- **A user-facing failure says what to do next.** Return a stable code and add it to
  `GUIDANCE_CODES` (`src/core/friendlyErrors.ts`); the compiler then requires its two-sentence
  English guidance. Show the guidance, not a raw code or exception text, because users cannot act on those. -> [vault-tools](docs/features/vault-tools.md)

**Rendering and caching**
- **New slide CSS must have its CSSOM *longhands* allowlisted** in
  `presentationSanitizePolicy.ts`. A shorthand in the allowlist is dead: the sanitizer
  enumerates longhands, which is how `gap` passed unit tests and was stripped in the real
  browser. Verify in a real render, not happy-dom.
  -> [presentation](docs/features/presentation.md)
- **A cached stable prefix must be byte-stable across calls.** No timestamps, ids or
  counters before the cache marker; volatile content strictly after it.
- **A fingerprint's inputs are its contract.** Salting one (prompt version, preprocessor
  version) invalidates every cache keyed on it — branch by mode rather than bumping a
  shared version.

**Obsidian platform**
- **Don't inject a remote `<script>`, ever** — the review bot treats it as blocking. See
  [Obsidian community-review compliance](#obsidian-community-review-compliance).
- **Feature-gated surfaces check `isFeatureEnabled(settings, id)`** — commands, views,
  settings sections, picker leaves, chat modes and background services alike.
- Call `setIcon()` before `setButtonText()` on a `ButtonComponent`; whichever runs last wins, so the other call's content is lost.
- Prefix CSS classes with `ai-organiser-`, and use `Platform.isMobile` to detect mobile (`localhost` URLs fail there).
- Canvas colours are the preset strings `'1'`-`'6'`, never hex. Bases filters use `filters:` (plural), `file.inFolder()` and `and:`/`or:`.
- Every page of the settings and every command needs a contextual Lucide icon, and no two daily actions of one menu group share one (`tests/ingestionMenusD.test.ts`), and `display()` methods are awaited so section order is deterministic.

## Git Remotes

This repo pushes to one remote:
- `origin` → Lbstrydom/ai-organiser (public)

Work on a branch and land it through a pull request to `main`, because CI and the version guard run on PRs. Don't push to `main` directly.

## Version Management

Version is stored in three places (must stay in sync):
- `package.json` → `version`
- `manifest.json` → `version`
- `versions.json` → add new entry

`npm version <x.y.z> --no-git-tag-version` bumps all three (it runs `version-bump.mjs` for `manifest.json` / `versions.json`); release PRs only. `npm run version` alone syncs only `manifest.json` / `versions.json` to `package.json`.

### Releasing (community store)

The plugin is distributed through the Obsidian community store, which reads `manifest.json` and installs the GitHub release for that version. There is no mobile/OneDrive copy step — phones and tablets update through the store like everyone else. To release:

1. `npm version <x.y.z> --no-git-tag-version` (runs `version-bump.mjs`; updates `package.json`, `manifest.json`, `versions.json`), commit via PR to `main`.
2. Tag the merge commit **without a `v` prefix** and push it: `git tag x.y.z && git push origin x.y.z`.
3. `.github/workflows/release.yml` (`npm ci` → `build:quick` → provenance attestation) publishes `main.js`, `manifest.json`, `styles.css` on the release. The store picks it up from there; merging to `main` alone ships nothing to users.
4. Check that the store took the release on the plugin's community page, [community.obsidian.md/account/plugins/ai-organiser](https://community.obsidian.md/account/plugins/ai-organiser) (needs the owner's sign-in).

**Merging is not releasing — releases are batched, and only the owner decides.** Obsidian offers users an update only when a GitHub release carries a higher `manifest.json` version, and `release.yml` runs only on a pushed version tag. Community users must not be updated every few minutes, so:
- Branches, PRs, CI and merges to `main` are ordinary work and reach no user.
- **Ask the owner before bumping `manifest.json`, `versions.json` or the `package.json` version, or creating or pushing a tag.** Neither a PR nor an agent session does this on its own, and a PR that touches them outside a release PR is sent back.
- **CI enforces it.** `.github/workflows/version-guard.yml` runs `scripts/check-version-bump.mjs` on every pull request and fails one that changes the release version in `manifest.json`, `versions.json`, `package.json` or `package-lock.json`, unless the PR carries the **`release` label**. The label is the marker (not a branch name): on a public repo only maintainers can apply a label, so an outside PR cannot exempt itself. The owner adds the label to the release PR; the check re-runs when it is added.
- A release is one release PR (version bump plus changelog) and one tag, made only on the owner's explicit go. Propose one when a meaningful batch has landed, no more than about weekly, with a three-line changelog.

## ESLint (Obsidian Review Bot Compliance)

**Config**: `eslint.config.mjs` using `eslint-plugin-obsidianmd` with `recommendedWithLocalesEn` — matches the exact config the Obsidian review bot runs on PR submissions.

**Full bot rules reference**: [docs/obsidian-review-bot.md](docs/obsidian-review-bot.md)

Run `npm run lint` before submitting PRs. Key rules:
- `sentence-case` + `sentence-case-locale-module` — every UI string and i18n value is sentence case
- `no-static-styles-assignment` — use CSS classes, not `element.style.*`
- `no-tfile-tfolder-cast` — use `instanceof TFile` checks, not `as TFile`
- `prefer-file-manager-trash-file` — use `fileManager.trashFile()`, not `vault.delete()`
- `no-explicit-any` — use `unknown` + type guards (bot rejects eslint-disable for this rule)
- `no-misused-promises` / `no-floating-promises` — all promises awaited, caught, or voided
- `import/no-nodejs-modules` — use `desktopRequire()` helper (bot rejects eslint-disable)

The precommit script runs lint + full test suite: `npm run precommit`.

## Obsidian community-review compliance

The plugin is GPL-3.0 and passes the community review bot's automated scan with **zero blocking errors** (1.0.19). These invariants have to hold after every change:

- **`minAppVersion` is `1.11.4`** (manifest.json + versions.json) — the newest Obsidian API the code uses is `SecretStorage` (v1.11.4). The `obsidianmd/no-unsupported-api` ESLint rule is enabled (`eslint.config.mjs`) and reads `minAppVersion`; using an API newer than it is a lint error. If you adopt a newer API, bump `minAppVersion` to the version the rule reports.
- **No remote `<script>` injection.** Obsidian's bot flags `document.createElement("script")` (with or without `src`) as "dynamic script injection" — a blocking error. D3 is bundled (not CDN); the old `heic2any` CDN loader was removed. Don't bring either back, because the bot blocks the release.
- **The dead `setImmediate` `<script>` polyfill is neutralised at build time.** `jszip` (via `docx`/`pptxgenjs`) bundles an IE-era `setImmediate` polyfill that does `createElement("script")` (empty, no `src`, dead in Electron). The `neutralizeSetImmediateScriptPolyfill` esbuild plugin (`esbuild.config.mjs`) swaps it to `createElement("span")` **per-occurrence**, only at sites within 60 chars of the polyfill's `onreadystatechange` signature — so a genuine script-with-`src` loader (now or in a future dep) is left intact. Verify with `grep -c 'createElement("script")' main.js`; the count is `0`. If a dependency legitimately creates a script element, the proximity guard protects it, so leave the swap narrow.
- **Release attestation**: `.github/workflows/release.yml` builds via `npm ci` (needs `.npmrc` `legacy-peer-deps=true`) + `actions/attest-build-provenance`. Tag pushes (no `v` prefix) trigger it.
- **Disclosed, accepted warnings** (non-blocking): >5 MB bundle (single-file + local ONNX + export suite), `fs`/`child_process` (FFmpeg, desktop-gated), `eval`/`new Function` (bundled-dep polyfills), opt-in newsletter `setInterval`, transitive vuln deps (xlsx/jspdf/dompurify/@xmldom/protobufjs/ws).
- **Build-artifact-level invariants** (bundle content, version-file sync) are mechanically enforced by `scripts/verify-build.mjs`, run automatically inside `esbuild.config.mjs`'s production path (before the local auto-deploy step, so a failing check blocks deploy) on every `build`/`build:quick`; also available standalone via `npm run verify:build`. See [docs/build-invariants.md](docs/build-invariants.md) for what each check verifies, why, and the commit where it was learned.

<!-- agents-md:kernel-end -->

## Build Commands

```bash
# Development build with watch mode and inline sourcemaps
npm run dev

# Production build (source type-check + tests + bundle)
npm run build

# Quick production build (source type-check + bundle, skips test types, so it is not a push gate)
npm run build:quick

# Type-check source AND tests (tsconfig.json). `build`, `test:all` and `precommit` run it;
# run `npm run build` (or `npm run typecheck`) before pushing, not `build:quick` alone.
npm run typecheck

# Release PRs only, on the owner's go (see Version Management -> Releasing):
# npm version <x.y.z> --no-git-tag-version bumps package.json, manifest.json, versions.json
```

**Build Configuration**:
- `tsconfig.json` - Full config including tests (for IDE)
- `tsconfig.build.json` - Source-only config (for production builds)

The build process uses esbuild to bundle `src/main.ts` into `main.js`. Production builds disable sourcemaps; dev builds enable inline sourcemaps.


## Architecture Overview

### Core Plugin Structure

**Entry Point**: `src/main.ts` (`AIOrganiserPlugin` class)
- Main plugin class extending Obsidian's `Plugin`
- Manages lifecycle: settings loading, LLM service initialization, command registration
- Handles tag operations: `analyzeAndTagNote()`, `showTagNetwork()`, batch processing
- Central coordinator between services, UI, and Obsidian API
- Owns the plugin-scoped singletons: `providerProfile`, `foregroundGate`, `embeddingQueue`, `embeddingCooldown` -> [platform](docs/features/platform.md)

### Service Layer Architecture

**LLM Services** (`src/services/`)
- **Base abstractions**: `LLMService` interface defines contract for all providers
- **Two service types**:
  - `LocalLLMService`: Ollama, LM Studio, LocalAI, OpenAI-compatible endpoints
  - `CloudLLMService`: Cloud providers (OpenAI, Claude, Gemini, Groq, Azure, etc.)
- **Adapter pattern** (`src/services/adapters/`): Each cloud provider has its own adapter (e.g., `claudeAdapter.ts`, `geminiAdapter.ts`) handling API-specific formatting
- **Prompt engineering** (`src/services/prompts/`): XML-structured prompts optimized for Claude/GPT

**Key service flow**:
1. Plugin calls `llmService.analyzeTags(content, candidateTags, mode, maxTags, language)`
2. Service builds prompt via `buildTagPrompt()` with mode-specific instructions
3. For cloud: Adapter formats request -> calls API -> parses response
4. Returns `LLMResponse` with `suggestedTags` and `matchedExistingTags`

Azure routing, request pacing, prompt caching and the fail-closed provider profile all
sit on this layer -> [azure-and-llm](docs/features/azure-and-llm.md).

### Provider Registries

**LLM Provider Registry** (`src/services/adapters/providerRegistry.ts`):
- `ALL_ADAPTERS`: List of all supported adapter types
- `PROVIDER_DEFAULT_MODEL`: Default model per provider
- `PROVIDER_ENDPOINT`: Default API endpoint per provider
- `buildProviderOptions(t)`: Generate dropdown options from translations

**Embedding Provider Registry** (`src/services/embeddings/embeddingRegistry.ts`):
- `EMBEDDING_DEFAULT_MODEL`: Default model per embedding provider
- `EMBEDDING_MODELS`: Available models per provider
- `getEmbeddingModelOptions(provider)`: UI-friendly labeled options

**Model catalog** (`src/core/modelCatalog.ts`): capabilities, defaults and aliases SSOT.
Embedding cross-dimension aliasing is forbidden — it would invalidate vector indexes.

### Settings & Configuration

**Settings schema** (`src/core/settings.ts`): the `AIOrganiserSettings` interface.
Settings UI is split into modular sections under `src/ui/settings/`, each extending
`BaseSettingSection`. The settings are a first page and one page per place: which page holds a
feature or a section is in `src/core/settingsPlaces.ts` only. The map is
in [platform](docs/features/platform.md#settings-ui-map).

**Settings persistence**: Loaded in `loadSettings()`, saved via `saveSettings()`, triggers service reinitialization.

**Settings migration** (`src/core/settings.ts`):
- `migrateOldSettings()`: pure function migrating stored settings to the current schema
- Called from `loadSettings()` in `main.ts` — every migration in one testable function
- Migrations must be **order-safe** and idempotent; a guarded one-shot marker
  (e.g. `thinkingDefaultOffV1`) is how a default flip preserves a deliberate opt-in

### Internationalization (i18n)

**Translation system** (`src/i18n/`):
- **English only** (`en.ts`). The i18n system stays (typed `t.*` access), but the Simplified-Chinese locale was retired 2026-06 — the EN/ZH parity maintenance burden outweighed its use. `migrateOldSettings` coerces any stored `interfaceLanguage: 'zh-cn'` -> `'en'`.
- Type-safe translations via the `Translations` interface
- Access translations: `this.t.settings.someKey` or `plugin.t.messages.someMessage`
- Interface language change requires Obsidian restart
- Re-adding a locale later = add a `Translations` impl + an entry in `src/i18n/index.ts`

**Adding new i18n strings**: add to the `Translations` interface in `types.ts` ->
implement in `en.ts` -> reference as `t.section.key`.

### Tag Utilities & Operations

**Core utilities** (`src/utils/tagUtils.ts`):
- `TagUtils.formatTags()`: Sanitizes tags (removes prefixes, enforces kebab-case)
- `TagUtils.updateNoteTags()`: Modifies frontmatter YAML, handles merge vs replace
- `TagUtils.getAllTags()`: Extracts all tags from vault frontmatter
- `TagUtils.getTagsFromFile()`: Reads predefined tags from markdown file

**Tag formatting rules**:
- Remove `#` prefix and malformed prefixes (`tag:`, `matchedExistingTags-`, etc.)
- Convert to kebab-case (spaces/special chars -> hyphens)
- Preserve `/` for nested tags (e.g., `science/biology`)

### RAG & Semantic Search

- **Vector store** (`src/services/vector/`): `SimpleVectorStore` (exact search in memory) behind an
  `IVectorStore` interface, kept on disk in small parts by `IndexFiles`; chunk-based indexing with configurable size and overlap.
- **RAG service** (`src/services/ragService.ts`): `getRelatedNotes()`,
  `retrieveContext()`, `buildRAGPrompt()`, `formatSources()`.
- **Embedding services** (`src/services/embeddings/`): `IEmbeddingService` with
  `generateEmbedding()` / `batchGenerateEmbeddings()` / `maxBatchSize`, implemented by
  OpenAI, Ollama, Gemini, Cohere, Voyage AI and a zero-setup local ONNX fallback.
  `createEmbeddingServiceFromSettings()` handles API-key inheritance.
- **Claude/Anthropic has no embeddings API** — use Voyage AI instead.
- **All indexing goes through the plugin-scoped cap-1 `embeddingQueue`**, never
  directly at the service -> [platform](docs/features/platform.md).

Search UI, the related-notes sidebar view and the visual (page-image) lane are detailed
in [chat-and-rag](docs/features/chat-and-rag.md).

### Tag Network Visualization

**Implementation** (`src/ui/views/TagNetworkView.ts`): a custom Obsidian `ItemView`
with search filtering, hover tooltips and node dragging; network data built by
`TagNetworkManager` (`src/utils/tagNetworkUtils.ts`). **D3 is bundled as submodules,
never CDN-loaded** — see [Known Constraints](#known-constraints).

## Command Registration

Commands are registered per feature in `src/commands/` (one registrar per file, gated through `REGISTER_BY_FEATURE`). Representative files:

| File | Commands |
|---|---|
| `generateCommands.ts` / `clearCommands.ts` | Tag generation and clearing for note / folder / vault |
| `summarizeCommands.ts` | URL, PDF, YouTube and audio summarization + audio recording |
| `translateCommands.ts` | Note, selection and multi-source translation |
| `smartNoteCommands.ts` | Improve note, find resources, diagrams, mermaid chat |
| `integrationCommands.ts` | Keep for later, and working in what was kept |
| `minutesCommands.ts` / `transcribeCommands.ts` | Meeting minutes + Word export; transcribe-only |
| `canvasCommands.ts` | Investigation, context and cluster boards |
| `chatCommands.ts` | Highlight chat, presentation commands |
| `flashcardCommands.ts` | Flashcard export (Anki / Brainscape) |
| `digitisationCommands.ts` / `sketchCommands.ts` | Image digitisation; built-in sketch pad |
| `kindleCommands.ts` / `newsletterCommands.ts` | Kindle sync; newsletter fetch + audio regen |
| `embedScanCommands.ts` / `quickPeekCommands.ts` | Vault hygiene scan; fast source triage |
| `webReaderCommands.ts` / `migrationCommands.ts` / `dashboardCommands.ts` | Article triage; Bases migration and dashboards |
| `utilityCommands.ts` | Collect tags, tag network |
| `oneDriveLinkCommands.ts` | Insert / refresh links to local OneDrive files |

```typescript
plugin.addCommand({
    id: 'unique-command-id',
    name: plugin.t.commands.commandName,
    icon: 'lucide-icon-name',
    callback: async () => { /* implementation */ }
});
```

All commands use i18n names and a contextual Lucide icon, and every registrar is gated
by its feature (`REGISTER_BY_FEATURE`) so a disabled feature leaks no command into the
native palette.

**Every public command is one entry in the action registry** (`src/core/actionRegistry.ts`):
its label (Ctrl+P names come from `actionName`), owning feature, stage, `kind` (daily /
setup / tool), requirement and platform. A command that is neither an action nor in
`HIDDEN_COMMANDS` fails `tests/actionRegistry.test.ts`. **The full window shows eight places**, the same
as the settings (`core/settingsPlaces.ts`), with one row for each job: `core/actionEntries.ts` says which actions stand
together, and an action in no entry fails `tests/actionEntries.test.ts`. Its data and rules are in `src/ui/fullWindow/`;
`CommandPickerModal` only draws. The workflow stages (`core/workflowStages.ts`) stay the class of features and actions
(`tests/crossSurfaceTaxonomy.test.ts`). Actions of an off feature open activation, never run. **Right-click items are contributions**: a feature calls `addMenuProvider` (`src/ui/pluginMenu.ts`, the only menu-event handler), never `menu.addItem` on its own event. **The right-click menu is short** (five rows per kind of note from `src/core/noteKind.ts`, the rest behind its last row): every `daily` action declares `menu` in the
registry (a group and a `scope`, or `'search-only'`). `scope` is a safety contract, an item runs on the
clicked thing or is not shown, so never mark an action that reads the open note `global`. Adding an action:
[platform](docs/features/platform.md#command-picker-architecture).

## Feature Subsystems

Each row is a subsystem whose operational depth lives in `docs/features/`. Read the
linked file **before changing that subsystem** — the invariants that would otherwise be
violated silently (fail-closed gates, byte-identical-when-off guarantees, schema
degradation rules, audit findings that shaped the design) are recorded there, not here.
Repo-wide rules that bind *every* subsystem are in
[Cross-Cutting Invariants](#cross-cutting-invariants).

### [Presentation & Slides](docs/features/presentation.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Consultant-quality slides | Storyboard -> reviewable dot-dash outline (saved note is the source of truth) -> IR deck, with deterministic evidence grounding | Touching storyboard generation, grounding, or the storyline round-trip |
| AI chat + presentation builder | The chat mode, deck model, and generate -> audit -> refine pipeline | Changing deck generation or the build actions |
| Depth controls | Speed pill + per-call `modelOverride`; the Claude-path override fix | Routing a call to a different model, or enabling thinking per-call |
| Per-slide polish | All-or-nothing selective refine of chosen slides | Changing refine validation or the polish selector |
| Reliability fixes | Brand re-render, busy guard, storyline rebuild command | Debugging a wedged deck lock or a stale brand toggle |
| Side-rail workspace | Canvas-dominant layout, filmstrip, mobile bottom sheet | Changing slides-mode layout or thumbnails |
| Sanitizer (DOMPurify) | The trust boundary for LLM-generated slide HTML | Adding CSS or markup to a slide renderer — **see the CSSOM longhand rule below** |
| Brand fidelity | Vault brand pack -> export theme, safe areas, font embedding | Changing PPTX/DOCX theming or brand asset handling |

### [Azure Providers & LLM Plumbing](docs/features/azure-and-llm.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Azure AI Foundry providers | `azure-claude` + `azure-openai`, routing modes, per-capability flexibility | Touching Azure endpoints, deployments, or api-version handling |
| Azure audio adapters | In-region Azure AI Speech vs private gpt-audio, behind a compliance policy gate | Adding a TTS or diarization path |
| 429 throttling | Per-deployment RPM pacer + Azure-aware retry across every egress | Adding any new outbound Azure call |
| LLM gateway-lite | Fail-closed provider profile, foreground gate, embedding queue | Changing service init, indexing contention, or call attribution |
| Anthropic prompt caching | The `stablePrefix` contract and the stable/volatile split discipline | Adding a call site with a large reusable prefix |

### [Audio, Transcription & Meeting Minutes](docs/features/audio-and-minutes.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Audio recording | MediaRecorder capture with mobile-safe mime negotiation | Changing capture or post-recording cleanup |
| Speaker-aware transcription | Audio attach trio, speaker review panel, deterministic action attribution | Changing the attach pipeline or speaker handling |
| Deepgram diarization (v2) | Opt-in acoustic diarization behind two independent gates | Adding a diarization provider |
| Read-this-note enhancement | Opt-in LLM pre-stage that runs before TTS | Changing narration preprocessing or its fingerprint |
| Meeting minutes | Personas, GTD overlay, dictionaries, chunked generation | Changing minutes prompts or output |
| Controller architecture | Document / dictionary / audio controllers behind the minutes modal | Adding a controller or changing its result contract |

### [Research & Content Capture](docs/features/research-and-capture.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Web research assistant | Decompose -> search -> triage -> extract -> synthesize, with budgets and quality scoring | Changing the research pipeline or adding a provider |
| Claude web search | Single-call native web search replacing the four-call pipeline | Changing the Claude search branch or its citations |
| Web reader | Bulk URL triage into notes ready for summarization | Changing article triage |
| Quick peek | One-paragraph triage of embedded sources with action cards | Changing fast triage |
| Kindle sync | Clippings import + Amazon cloud sync over `requestUrl` | Changing highlight import or auth |
| Kindle Scribe import | Default-off: PDFs shared to a Drive or OneDrive folder become one note per book or notebook, additions only, AI after a click, older copies to the bin only when proven safe | Touching `services/scribe/`, the note markers or anything that moves a file |
| Newsletter digest | Apps Script fetch -> triage -> daily brief + optional podcast | Changing fetch, brief generation, or the scheduler |
| Newsletter story memory | Consumption-aware cross-day recall + local-news fairness, so a running story compresses instead of repeating | Changing recall, the story ledger, the brief prompt, or listen tracking |
| Newsletter read signal | Opt-in second consumption channel (explicit command, Reading-view read-through): the written brief stops retelling prior-day stories the reader read; credit by content hash, brief prompt untouched, audio and catch-up read-blind | Touching read credit, the recall join, the detector, or anything that could let reading suppress audio |
| Newsletter catch-up audio | Elective audio: one synthesised episode since the last audio (modes `on-demand` default / `smart-daily` / `daily` = the original pipeline, byte-identical); the episode note IS the coverage record, "heard" is a durable ack not the 7-day watermark | Touching newsletter audio, coverage, the episode note, the operation record, or the Newsletters picker group |

### [Chat, Attachments & Semantic Retrieval](docs/features/chat-and-rag.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Free chat + projects | Attachments, project persistence, memory, conversation compaction | Changing chat prompt assembly — **the stable/volatile split is load-bearing** |
| Smart document indexing | Large-attachment RAG with project / temporary / truncate choice | Changing attachment indexing |
| Mermaid chat | Conversational diagram editing with versions, diff, templates, export | Changing diagram generation or export |
| Visual search | Cohere v4 page-image lane over embedded PDFs (default off) | Changing visual indexing or the RAG merge |

### [Vault Intelligence Tools](docs/features/vault-tools.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Obsidian Bases | Structured frontmatter metadata, migration, dashboards | Changing metadata properties or dashboard templates |
| Canvas toolkit | Investigation / context / cluster boards as `.canvas` files | Changing layouts or board generation |
| Find embeds | Vault hygiene scan with reference counts and orphan detection | Changing the embed scanner |
| Protected folders | User-chosen folders the plugin never modifies; one guard at every write seam | Adding any code that writes, renames, trashes or creates anywhere |
| Attachment helper | Canvas-aware scan, large-file and duplicate views, suggest-a-home, safe trash (extends Find embeds) | Changing trash eligibility or the results modal |
| Setup kit | Guided setup modal, status row, folder list editor, friendly errors, shared by every opt-in feature | Adding a feature that needs first-run setup |
| Agent index | Deterministic, privacy-scoped JSONL note index for AI coding tools (no LLM, no network), signed recoverable publication, pasteable agent instructions | Changing the index projection, scope rules or publication |
| Excalidraw drawings | `toModelText` (`src/utils/excalidrawContent.ts`) keeps a drawing note's words and drops its compressed blob wherever note text feeds a model or index; never applied to text that is written back; no integration with the plugin (decision recorded) | Adding a reader of note text for a model or index, or touching drawing files |

### [Drive Folder Inventory](docs/features/cloud-inventory.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Drive folder inventory | Read-only listing of user-approved Drive folders into an owned, marker-delimited block in a vault note, via the user's own Apps Script | Changing the script template, the block format or refresh |
| Drive large-file offload | Desktop-only move of a large file into Drive for desktop, typed link rewrites, signed resumable journal, destructive commit barrier before the trash | Touching offload steps, the canvas write port or anything that trashes after a rewrite |
| Apps Script client | Shared `appsScriptClient.ts`: endpoint validation, secret-in-body POST, bounded retries, stable error codes | Adding any call to a user-owned Apps Script |

### [Inbox Sweep & Google Tasks](docs/features/inbox-sweep.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Inbox sweep | Pre-LLM fail-closed exclusion guard, evidence-verified extraction, review-first approval, durable outbox and owned report sections | Changing what may reach the model, the prompt, or the commit order |
| Google Tasks export | One-way, idempotent export of approved tasks through the user's own script locked to one list | Changing the script template, the export batches or the setup bootstrap |
| Help me file notes | Default-off filing of inbox notes (`noteFilingOn`): one core shared with the sweep's filing, the window with at most three suggested folders and Undo, **Add to a note** (two notes written with a record and recovery, `addToNote.ts`; what counts as handled is `handledNote.ts` only), `aio-later` (rule in `laterDate.ts`), links by meeting id, meeting records that follow a move | Touching `moveCore`, `fileNote`, `followMove`, the set-aside rule or the task link (**off must stay byte-identical**) |

### [Weekly Rhythm](docs/features/weekly-rhythm.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Return dates (Bring back on), agenda services | One default-off switch `weeklyRhythm` (`weeklyRhythmOn`, same inbox condition as filing): `aio-later` counts on any note, a **Back today** group on the waiting page, a filed note keeps a future date, `bring-back-on` command and window, optional Later folder (`laterFolder`, one owning computer, `bringBackNow`) and Feeds folder (`feedsFolder`); `laterOn` = filing or rhythm; off must stay byte-identical. Agenda services: person notes found by one exact name (`personNotes`), one topic line in the note's Agenda section through `applyNoteEdit` (`raiseTopic`, Undo, **closing a window makes its raises final**), the report reader and the `Waiting for <name>:` form, which every reader of `Waiting:` must take too. Windows: **Raise with…** in both review windows (`RaiseHost`; the window owns the Undo order). `aio-attendees` (`attendeeLinks`): four events only, confirmed names with one exact note, never at start or in the background; `toModelText` removes it, Last met is drawn and never written **Weekly review** (`weekly-review`, a mode of the waiting page): six steps over the same readers (`weeklyReviewModel`/`weeklyReviewService`/`weeklyReviewSteps`), a failed source says so with Try again and is never an empty list, the walk writes nothing. **Open from last time** (`aio-same-meeting`, `aio-taken-off`): what the last note of a recurring meeting left open, drawn on its notes and on the waiting page; series only by a click, silence never closes a point. | Touching `aio-later` readers, the Back today group, `takeLater`'s `keepFuture`, anything that decides whether a return date counts, a person's note or its topics, or a reader of a waiting line |

### [Capture Inbox](docs/features/capture-inbox.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Capture inbox | The Clarify step before the sweep: reading of captures already in the inbox folders (attached audio always transcribed), review-first, the original changed only by the user's choice (insertion at Accept, including a task section for tasks found in a recording or image, and one status-value change for Mark as processed) and never moved, a plain note organised without any write to it, the user's text kept as typed, held captures kept out of the sweep, one inbox and one privacy policy shared with the sweep | Changing what reaches a provider, the journal, the Accept write, task detection, `sweepRunPolicy`, or the shared setup steps |

### [Vault Upkeep](docs/features/vault-upkeep.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Vault upkeep sweep | Optional single-flight scheduler that proposes (stale index, differing Drive inventories, attachment findings); runs never write a note | Changing the scheduler, the tasks, the review, or anything that could write during a run |

### [Agent Connectors](docs/features/agent-connectors.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Connect an AI app | Guides for Claude Desktop, Codex and command-line agents that state what each route enforces (connecting the whole vault as a folder is unscoped and acts without asking); a chat-project vault map built from the index scope; a generated Claude plugin package (skills plus the connector); the plugin never edits another app's config | Changing a guide, a snippet, the export, or any claim about what is enforced |
| Read-only connector | A dependency-free local MCP server (both protocol eras) that serves only notes inside the index scope; scope read per request and fail-closed; revocation published and verified; `.mcpb` bundle for Claude Desktop, file plus TOML for Codex; opt-in, default-off save-back tools that create new files only in the Import from Claude source folder, and ask-first confirmations (a gate that restricts something already offered moves under a NEW scope key) | Touching the server source (**mirror any change to `isInIndexScope`**), the scope publisher, containment, or the bundle |

### [AI Workspaces](docs/features/ai-workspaces.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| AI workspaces | Default-deny sharing allow-list (`aiShareFolders`), a per-project workspace record and owned block, deterministic instructions and a dated context pack; a preview bound to a snapshot (hashes + policy revision) stands before any copy or write; the plugin sends nothing. Opt-in desktop **live pack**: approved notes only, rewritten in place into one Drive for desktop file outside the vault, durable revocation to a stub | Changing what may be shared, the pack or instructions bytes, the preview binding, the live pack writer or its consent, or the `## Handoff` contract |

### [Import from Claude](docs/features/claude-import.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Claude importer | Desktop-only, default-off copy of new .md/.txt files from a Google Drive for desktop folder (an untrusted mailbox, read only) into a vault inbox folder; byte-identical copies, sha256 dedup with a write-ahead record, fail-closed admission, hand-backs routed to the existing review only for exactly one known, unprotected project; one instructions line while on | Touching the source reader, the admission rules, the write-ahead record, hand-back routing, or the instructions line (**off must stay byte-identical**) |

### [Import Plaud Meetings](docs/features/plaud-import.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Plaud importer | Desktop-only, default-off picker over the user's own Plaud CLI (`recent`, `transcript`, and `audio` in the opt-in audio mode; no shell): imports the raw transcript into the inbox with `source: plaud`, `plaud-id`, `recorded`, or ("Import as audio", default off, the transcript path byte-identical) the recording's audio, whose short-lived signed link is a secret never stored or logged, for the capture inbox to transcribe with the user's own provider; a ledger skips what was imported, linked or hidden; write-ahead intents with cautious recovery; no LLM provider. A guided setup window is the only code that may run `npm install -g @plaud-ai/cli` or `plaud login` (explicit click only, a closed command set in `plaudSetup.ts` that no scheduled path imports); the connector `PlaudCliPort` stays list, transcript and audio | Touching the CLI runner or its supervisor, the setup window, the transcript grammar, the record or its recovery, or anything that writes an imported note |
| Link to an inbox note | A transcript file plus an owned `<!-- aio:plaud -->` block inserted through `applyNoteEdit`; the capture inbox reads the file as a `transcript` attachment (audio-attach pattern, no provider call) so tasks reach the sweep exactly once; every capture change is gated on a validated transcript and byte-identical otherwise | Touching `transcriptRoots`, `segmented`, `usableText`/`spokenTasks` options, the Accept refusal while off, or link eligibility |

### [Meeting and Voice-note Pipeline](docs/features/meeting-pipeline.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Plaud meeting pipeline | Opt-in, consent-bound processing of imported recordings (and, behind `meetingTranscriptImport`, Teams/Zoom/Meet transcript exports, which skip transcription, and, behind `meetingInboxEnabled`, files put in one synced meeting inbox folder) into meeting and voice notes (`aio-meeting-id` claim, journal, glance cards, Actions with block ids), a scheduled list-only check, **Review meeting actions** on every device through the sweep outbox (revisioned ledger, one decision file per device, an export id made from meeting, action and send so nothing is sent twice), and **Share this meeting…** (a short version checked line by line, then copied or saved as Word); **Add to this meeting** (`meetingDocuments`: one window for files, attendee pictures and the note made during the meeting, which is **held from every inbox reader** (`heldForMeeting`) until one click joins it; ticked extracts from slides and documents, the summary never sees them; with `meetingTaskList` also a team's shared task list compared with the talk, **whose rows never become actions**), **Add a call transcript to this meeting** (`meetingAddTranscript`: the Teams, Zoom or Meet transcript of a recorded call, compared locally, kept in its own `(added)` file; the recording's transcript never changes), **Read the whole meeting at once** (`meetingReadWhole`: minutes and actions from one call, with the words behind each looked up in code), **Update this meeting note** (`meetingNoteChanges`: one window for quick changes and the remake; one box, checked cards per change, action edits through the ledger lock, the rest into a "My notes" file; never changes a Google task), **Notes in levels** (`meetingLevelsLayout`: a short page with folded topics, a second check of the transcript, an information-meeting layout; nothing generated stands without the talk), **Full or brief by part** (`meetingPartCoverage`: in that window a Full / Brief switch per part of the meeting, kept in the note's `aio-parts`; code applies it, no model hears it; the remake reuses the last reading), optional wait for speaker names before the summary, with people files (one per computer, combined on reading, no sync service assumed); default off, off byte-identical | Touching consent or egress, the journal, the note writer, the claim seams in the capture inbox and sweep (**both key-based**), the actions ledger, the meeting-only outbox fields, or people files (**a new reader of vault files must leave them and the decision files out**: `tests/peopleFileReaders.test.ts`) |

### [Projects, Operations and the Google Script Row](docs/features/projects.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Project service | The only code that knows what a project is: `aio-id` / `aio-role` identity, adopt an existing note by one reviewed insertion, duplicate detection, one source-to-project resolver, the shared `paraRoots` setting (validated only) and the shared project picker | Touching project identity, adding a project consumer (**add it to `projectServiceActive` and `operationIndexActive`, once**), or any code that needs "which project is this" |
| Operation index | Per-operation summary files reconciled with the authoritative domain journals; cross-device blocking and an explicit take-over; lazy storage | Adding a long-running operation that should show up as interrupted, or touching the cross-device rules |
| Google script row | `normaliseModulePing` capability checks (legacy v1 gets its v1 capabilities) and one status row in Integrations | Adding a script module or a feature that needs a script capability |

### [Content Pipeline & Note Writes](docs/features/content-pipeline.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| Document extraction | Office / PDF / RTF / TXT extraction from vault files and URLs | Adding a source format |
| Large-content ingestion | Quality-aware chunking and hierarchical map-reduce | Changing chunk thresholds or the orchestrator |
| Smart digitisation | Multimodal image -> markdown, sketch pad, media compression | Changing the multimodal pipeline |
| Multi-source translate | Multi-source orchestration | Changing the flow |
| Kept for later | `keptSection.ts` is the only reader of `## Kept for later` (and the older `## Pending Integration`); no AI or index is given it as the person's own text (`toModelText`); working it in adds beside the person's sentences and never changes them | Touching the kept or References headings, a reader of note text, or either window |
| Document export | PDF / DOCX / PPTX behind the shared export theme | Changing export output |
| Note-edit write seam | `applyNoteEdit` — **the only way a command mutates a note** | Any command that writes to a note |
| Reviewed edits | Inline diff review before a write lands | Changing the review modal |

### [Platform & Cross-Surface Infrastructure](docs/features/platform.md)

| Subsystem | What it is | Read it when |
|---|---|---|
| ProgressReporter | `withProgress` / `withProgressResult` — the one progress surface | Adding a long-running LLM flow |
| Feature toggles | Per-feature on/off gating; `isFeatureEnabled` is the SSOT | Adding a feature or a gated surface |
| Unified feature taxonomy | Workflow stages of features and actions, CI-enforced | Adding a feature or a picker leaf |
| Settings UI map | The first page, the pages, the ticks of "What do you want to do?", "More options", the search | Adding a feature, a settings section, or a setting |
| Command picker architecture | The full window: places, entries, favourites, search | Adding, moving or renaming an action |
| Process view | Read-only projection of what waits for the person (captures, AI hand-backs, held tasks), one adapter per owner, rows open the owner's own window; exists only while a feeding feature is on | Adding a group, an adapter, or a row action |

## Important Implementation Patterns

### Modal Naming Convention
- Modal files: `[Feature]Modal.ts` in `src/ui/modals/`
- Class names: `[Feature]Modal` extending Obsidian's `Modal`

### Prompt Engineering Standards

All prompts use XML-style structure:
```
<task>What to do</task>
<requirements>Constraints and rules</requirements>
<output_format>Expected format with examples</output_format>
```

Keep this structure for every new prompt so prompts stay consistent across providers and parseable.

### Claude Adaptive Thinking

**Claude adaptive thinking** (`claudeAdapter.ts`, capability checks in `modelCapabilities.ts`): Opus and Sonnet from 4.6 support adaptive thinking (`claudeSupportsAdaptiveThinking`; Haiku excluded). The `claudeThinkingMode` setting (`standard` default | `adaptive`) controls it: in adaptive mode `applyThinkingParams()` sends `thinking: { type: 'adaptive' }` and raises `max_tokens` to at least 64000. Models that think when `thinking` is omitted (Opus and Sonnet 5.x, Haiku 5.5: `claudeThinksByDefault`) get `output_config.effort: 'low'` and a 4096 `max_tokens` floor on a standard-mode request (`claudeAlwaysThinkingParams`), because thinking shares `max_tokens`; `thinking: { type: 'disabled' }` is never sent (it is a 400 on Opus 5.5 and Sonnet 5.5). No Claude request sends `temperature` / `top_p` / `top_k`: Claude rejects them, and OpenAI-shaped builders drop them for a Claude model id (`isClaudeModelId`). `parseResponseContent()` skips thinking blocks; `parseStreamingChunk()` skips `thinking_delta` events.

### Tag Sanitization Pipeline

Sanitize every LLM output, since models return malformed tags:
1. Extract tags from response (handle JSON, markdown, plain text)
2. Apply `formatTags()` to strip malformed prefixes
3. Normalize to kebab-case
4. Remove duplicates and empty strings

### Frontmatter Handling

Read frontmatter through `metadataCache`. Commands write through `applyNoteEdit`; only the low-level helpers in `src/utils/` (e.g. `TagUtils.updateNoteTags`) call `vault.modify()` directly:
- Parse YAML with `js-yaml` library
- Preserve non-tag frontmatter fields
- Handle edge cases: no frontmatter, malformed YAML, empty tags

### Error Handling

- `TagOperationResult` is the legacy outcome type of the tag operations in `main.ts`; new code returns `Result<T>` (see Cross-Cutting Invariants)
- Show user-friendly notices via `Notice` class
- **Logging**: Use `logger.debug('Tag', msg)` / `logger.warn()` / `logger.error()` from `src/utils/logger.ts` — never use `console.log` directly. Debug/warn output is suppressed unless `debugMode` is enabled; errors always log.
- Graceful degradation: a failed operation returns `Result.err` with a stable code, never a throw past the service boundary

### RAG Integration Patterns

**Semantic Search Enablement**:
- Check `plugin.settings.enableSemanticSearch` before RAG operations, so a disabled feature does no work
- Verify `plugin.vectorStore` exists before calling RAG methods
- Provide graceful fallback if RAG unavailable

**API Key Inheritance Chain** (`getEmbeddingApiKey`, SecretStorage first, then the settings):
1. The search key (`embeddingApiKey`)
2. A key of the search company (`providerSettings[provider]?.apiKey`)
3. The main key, only when the main AI is that same company. Never one company's key for another; without a key nothing is sent


## Testing Approach

```bash
npm test              # Run Vitest unit tests
npm run test:watch    # Watch mode
npm run test:coverage # With coverage report
npm run test:auto     # Run automated integration tests (no Obsidian required)
npm run precommit     # lint + full test suite
```

What `test:auto` covers and the manual steps are in [docs/features/build-and-deploy.md](docs/features/build-and-deploy.md).

## Code Organization Principles

### Modular Settings UI
Each settings section is a separate class extending `BaseSettingSection`. A new one goes in `src/ui/settings/settingsSections.ts` (title, class), `src/core/settingsPlaces.ts` (its page and card) and `SECTION_FEATURE` or `INFRA_SECTIONS`; `tests/settingsPlaces.test.ts` fails when one is missing.

### Service Adapters
New cloud providers require:
1. Create adapter in `src/services/adapters/[provider]Adapter.ts`
2. Extend `BaseAdapter` (`baseAdapter.ts`) — there is no separate `CloudServiceAdapter` interface
3. Add to `AdapterType` type, `ALL_ADAPTERS` (`providerRegistry.ts`), and the `createAdapter()` switch in `index.ts`
4. Update settings UI dropdown
5. The adapter is automatically covered by `tests/adapterConformance.test.ts` (registry-driven — no test file edits needed). See [docs/adapter-conformance-contract.md](docs/adapter-conformance-contract.md) for the full derived contract.

### Command Pattern
Commands are isolated in `src/commands/` by category. New commands follow pattern:
```typescript
plugin.addCommand({
    id: 'unique-command-id',
    name: plugin.t.commands.commandName,
    icon: 'lucide-icon-name',
    callback: async () => { /* implementation */ }
});
```

## Critical Files for Modifications

- **Adding features**: Start with `src/main.ts` to understand plugin flow
- **Prompt changes**: Edit `src/services/prompts/` (tagPrompts, summaryPrompts, structuredPrompts)
- **UI modifications**: `src/ui/settings/AIOrganiserSettingTab.ts` and section files
- **New LLM providers**: `src/services/adapters/` and update `cloudService.ts`
- **Tag processing logic**: `src/utils/tagUtils.ts`
- **Note writes**: `src/services/noteEdit/applyNoteEdit.ts` — the only sanctioned write seam for commands (ESLint-enforced); `src/utils/editorUtils.ts` holds the low-level helpers it builds on
- **Integration prompts**: `src/services/prompts/integrationPrompts.ts`
- **RAG features**: `src/services/ragService.ts`, `src/services/vector/vectorStoreService.ts`
- **Semantic views**: `src/ui/views/RelatedNotesView.ts`
- **Bases integration**: `src/utils/frontmatterUtils.ts`, `src/services/migrationService.ts`, `src/services/dashboardService.ts`
- **Metadata handling**: `src/core/constants.ts`, `src/utils/responseParser.ts`
- **Translations**: `src/i18n/en.ts` (English-only; zh-cn retired 2026-06)
- **Logging**: `src/utils/logger.ts` — centralised Logger singleton (use `logger.debug/warn/error('Tag', msg)`)
- **Result type**: `src/core/result.ts` — `Result<T>` discriminated union for service boundaries
- **Event cleanup helper**: `src/ui/utils/domUtils.ts` — `listen()` helper for modal event listener cleanup
- **Modal conventions**: `src/ui/modals/_conventions.md` — standard lifecycle pattern for modals
- **API key resolution**: `src/services/apiKeyHelpers.ts` — `resolveSpecialistProvider()` + per-feature wrappers (pass `useMainKeyFallback: false` for a provider with no main-LLM equivalent)
- **Feature gating**: `src/core/features.ts` + `src/services/featureService.ts` — `isFeatureEnabled()` is the SSOT
- **Subsystem depth**: [`docs/features/`](docs/features/) — read the relevant file before changing a subsystem


## Known Constraints

- Obsidian API externals must match platform version (defined in `esbuild.config.mjs`)
- TypeScript compilation is strict mode with ES2020 target
- D3.js is **bundled** as submodules (`d3-selection`/`d3-force`/`d3-drag`/`d3-zoom`) for the tag-network view — not CDN-loaded. Obsidian's review bot blocks remote `<script>` injection, so don't reintroduce a CDN `<script>` loader (or a `heic2any`-style runtime script fetch). See "Obsidian community-review compliance".
- Interface language change requires Obsidian restart (output languages do not)
- Tag formatting preserves `/` for nested tags but converts other special chars to hyphens
- Claude/Anthropic has no embeddings API (use Voyage AI instead)
- URL detection may include trailing punctuation (e.g., `https://example.com.` includes the period) - documented limitation in tests


## Obsidian Conventions

The full conventions are in [docs/features/obsidian-conventions.md](docs/features/obsidian-conventions.md):
Obsidian API quirks, file-format rules (`.canvas`, `.base`, `.md`), UI/UX design principles,
CSS conventions and mobile considerations. Read it before changing UI, a settings section, a
modal, or a generated file format. The tripwires that an agent would otherwise hit unprompted sit above the kernel marker, under [Cross-Cutting Invariants](#cross-cutting-invariants).


## Build, Test and Deploy Detail

Integration-test coverage, the manual test steps, the deploy path and the stale-build
checklist are in [docs/features/build-and-deploy.md](docs/features/build-and-deploy.md).
The two rules to know up front: run `npm run build` (not `build:quick`) before pushing, and
local auto-deploy is skipped in a linked git worktree. Users are served only by community-store
releases, never by a local deploy.

## Documentation

**Subsystem detail** lives in [`docs/features/`](docs/features/) — see
[Feature Subsystems](#feature-subsystems) for the index. Everything else:

| Doc | What it covers |
|---|---|
| [docs/architecture-map.md](docs/architecture-map.md) | Generated symbol index — start here to find an existing symbol before writing a new one |
| [docs/adapter-conformance-contract.md](docs/adapter-conformance-contract.md) | The contract every LLM adapter is tested against |
| [docs/build-invariants.md](docs/build-invariants.md) | What `scripts/verify-build.mjs` checks, and why each check exists |
| [docs/brand-setup.md](docs/brand-setup.md) | User guide for the vault brand pack |
| [docs/azure-test-plan.md](docs/azure-test-plan.md) | Azure provider verification plan |
| [docs/requirements-map.md](docs/requirements-map.md) | Requirement -> implementation mapping |
| [docs/features-overlap.md](docs/features-overlap.md) | Where features overlap, and why they stay separate |
| [docs/dependency-accepted-risks.md](docs/dependency-accepted-risks.md) | Transitive vulnerabilities accepted, with reasoning |
| [status.md](status.md) | Session log — what shipped, when, and how it was verified |

Plan documents (`docs/plans/`, `docs/completed/`) and the local reference docs
`docs/usertest.md`, `docs/obsidian-review-bot.md` and `docs/format-specs.md` are **gitignored by
design** — they carry working detail and are not distributed, so a fresh clone or worktree lacks them. Links to them from inside `docs/features/`
resolve only in a working checkout; that is expected, not rot.
