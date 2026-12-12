# Project Status Log

## 2026-12-12 — Architecture drift and debt backlog triage

Measured the drift and debt state, closed entries with evidence, and fixed the clustered rest through three PRs.

- Direct fixes and 53 evidence-closed debt entries (#170); open debt went from 143 to 90.
- **Cluster A (#171):** visual lane epoch guard and single flight, exact-key triage route identity, suggestion checks before any rename, unused pre-analyzed tag branch removed.
- **Cluster B (#172):** speaker-label contract, properties-only link keys, verified-existence evidence for Plaud reconcile, picker focus, strict review badge, sharper test oracles.
- **Cluster C (#173):** reduced motion for every spinner and the bottom sheet, viewport-safe modal floors, keyboard-reachable rename, settings h1 specificity, resizer inside the rail, wider private-name detector.
- Each cluster was audited to two clean rounds and passed the independent final gate with no blocking findings; every new guard was shown to fail when its fix is reverted.
- Close-out: 21 further debt entries resolved with the PR and test as evidence. Open debt is now 84 (cloud ledger read through `loadAuthoritativeDebt`).
- Still open: entries that wait for #168, and the deferred items in the plan's section 12.

## 2026-12-11 — Azure GPT default → gpt-6.2-sol

`AZURE_DEFAULT_GPT_MODEL` is now `gpt-6.2-sol` (was `gpt-5.5`). Louis chose to standardise on it rather than deploy gpt-5.5 in his Foundry. This reverses the 2026-11 Azure presets call ("GPT default deliberately NOT moved to gpt-6.1-sol"): the test pin and the fresh-tenant 404 risk no longer outweigh a default that matches the deployed model.

- Catalog and dropdown gain `gpt-6.2-sol`; `gpt-5.5` stays listed for tenants that have it.
- RPM seed `gpt-6.2-sol: 250` (250K TPM at 1 RPM per 1K TPM), plus a one-time additive seed `azureDeploymentRpmSeedV3` for already-seeded maps (never overwrites a tuned row).
- No stored value is migrated: a saved `azureGPTModel` (including `gpt-5.5`) is the user's deployment name. Only users who never set one follow the new default.
- GPT-6 already takes the reasoning request shape (`openaiUsesReasoningParams`); pinned by a test for `gpt-6.2-sol`.


## 2026-11-09 — Catch-up: everything merged since 2026-10-24 (#44–#105)

This catch-up entry covers everything merged since the last one, when `status.md` stopped being updated. Releases 1.1.1, 1.1.2 and 1.1.3 shipped along the way (1.1.3 on 2026-10-26). Everything below it is on `main` but not released.

- **Capture and sweep:**
  - The Process capture inbox: the Clarify step before Sweep, default off (#48, #49, #55, #56, #58, #60).
  - The sweep review: add your own task, file the note to a PARA folder or the trash in the same review, a stray click no longer loses a review, and clipped articles are skipped (#79, #87, #88, #90, #91).
  - The sweep remembers which items it already reported, so re-sweeping never duplicates tasks (#54).
- **Google Tasks:**
  - Named lists, routing and due dates (#63).
  - A one-paste setup that creates the lists itself (#86).
  - A Google task made from a note's menu or a selection, without AI (#89).
  - The completion check ticks the sweep report line when a task is done in Google (#93).
  - Settings only, with no send button (#94).
- **Projects and AI workspaces (rollout slice 1, PRs 1–7, #62–#70):**
  - The project foundations, the sharing allow-list, workspace blocks, context packs, the Handoff review, the Process view, the combined Google script and the connector opt-in.
  - The AI processing mark never overwrites a user's status; an opt-in `aio-status` property (#92, #95, #96).
  - **Live pack** (#101): a project's pack kept current in a Google Drive for desktop file that a claude.ai project reads.
  - An empty `[[]]` no longer drops a note from the pack, and the review names any notes it leaves out (#104).
- **Navigation:**
  - The picker is built in five sections from one action registry; features that are off are listed and can be turned on from it (#97, #100).
  - One right-click AI organiser section, a For this context group, guided jobs, settings search and a welcome window (#102).
  - First-time persona fixes (#103):
    - P0: Turn on for a workspace that was never saved.
    - P1s: the inline live folder field, the dependency dialog in the Settings window, a turn-off link per section, and the search clears on close.
    - P2s.
- **Import from Claude** (#105), default off, desktop only. It copies new Markdown and text files from the Drive `From Claude` folder into `0 Inbox/From Claude` and offers the hand-back review for a known project. Tried end to end on 2026-11-09: Claude on the web and on the phone wrote a `.md` file into that Drive folder, and it synced to the PC. The importer itself is not yet tried in the real vault.
- **Providers:**
  - Claude: no sampling fields are sent, and a default-thinking guard for 5.x (#82).
  - Bedrock: rebuilt on the Messages API (#83).
  - Mermaid: the preview's syntax check uses Obsidian's own parser (#84).
- **Other fixes:**
  - Find embeds resolves links the way Obsidian does (#46, #52).
  - Excalidraw: the compressed drawing data is kept out of note text sent to AI (#45).
  - Bases dashboards use the native schema (#51).
  - Newsletter catch-up fixes (#44, #50, #53).
  - Presentation subheads and sources (#66).
- **Verified:**
  - Every PR passed CI (lint, tests, build, Obsidian submission checks), and the PRs from #101 on were persona-tested live in the vault.
  - The PKM live pack is running: 16 notes, about 62 KB, under `G:\My Drive\Apps\AI Organiser\Live packs`.
  - The persona gate was **not** measured: `UNKNOWN_REPO` (the store has no `ai-organiser` slug).
  - The context-drift check passed (`--strict`).
- Backlog 2026-11-09T15:09Z: Q1 47c/19p (+0 aged) · Q2 55c/66p (0 perm) · Q3 0 · debt 96 cloud/25 local (0 spilled) · upstream 4


## 2026-10-24 — Persona-test fixes (catch-up audio cleanup readiness, protected output folder, P3 batch)

From the 2026-10-24 full persona test (0 P0, 1 P1, 1 P2, 5 P3). Branch `claude/persona-fixes-2026-10-24-19d0c1`; no version bump.

- **P1** The opt-in catch-up audio cleanup never ran on current Obsidian (it needed `metadataCache.resolved`, which is gone). New `src/utils/metadataIndexState.ts`: link-index completeness is proven (Obsidian's own cleanliness check, the old flag, or the documented `resolved` event), never inferred from a flag or from silence; fails closed with no proof. Also used by the audio-reference test, the Drive offload eligibility gate and the protected-referrer guard (which treated a missing flag as ready). A sweep held up by the index retries on the next `resolved` event.
- **P2** A protected newsletter output folder now says so (`catchup-output-protected`) before any spend and at each write, instead of "Check your AI provider settings".
- **P3** Lookback longer than retention is said under the setting; "about 0 min" and "One day" wording; plural cleanup notice; "Check folder" shows a checking state; Start over keeps the same days; Discard of an unfinished episode asks first. Skipped: double clear-tags notice, clipped mobile dropdown, "No newsletters stored" for a digest without a brief, and the OS-level delay on a missing drive.
- Verified: unit tests (incl. a regression test that fails on the old readiness check), GPT code audit 3 rounds (H0 at the end), Gemini gate per group with full code coverage. Not verified: a live Obsidian 1.15.0 session (its behaviour was read from the app file, not measured).


## 2026-10-22 — Vault hygiene, agent index and connectors (protected folders, attachment helper, Drive inventory/offload, inbox sweep, upkeep, agent connectors)

Built autonomously on `claude/xenodochial-kapitsa-9777fb` from an audited plan (GPT plan audit 3 rounds + Gemini 2; per-cluster GPT code audits; consolidated Gemini gates). Every capability is default-off and byte-identical when off; folders are user-chosen and nothing assumes PARA.

- **Guard**: opt-in staged-file guard + hook installer (`scripts/check-private-staged.mjs`, `scripts/install-private-hook.mjs`); `.vault-private/` gitignored.
- **F1 Protected folders** + setup kit; a write-site test fails on any unclassified plugin write path.
- **F2 Attachment helper** (extends Find embeds): canvas-aware references, sizes, opt-in duplicates, suggest a home note, one-click link, trash eligibility re-validated at confirmation.
- **F3 Agent index** and **F4 Drive folder inventory** (owned-block hub notes, user-deployed Apps Script).
- **F5 Drive large-file offload** (desktop-only, journalled, md5-verified). **F6 Inbox sweep + one-way Google Tasks export** (excluded/corporate guard before any LLM call).
- **Vault upkeep sweep**: interval or manual run that proposes changes; agent instructions target `AGENTS.md`.
- **Agent connectors**: guided Claude Desktop / Codex / CLI setup, chat-project export, and a dependency-free read-only scoped MCP server with a `.mcpb` bundle and Codex config.
- Docs: `docs/features/{vault-tools,cloud-inventory,inbox-sweep,vault-upkeep,agent-connectors}.md`.

Verified (by the build session, not re-run here): 7,726 tests, lint, build, verify:build and the context-drift check pass. Final Gemini gate approved with no findings but saw only part of the 202-file diff. Coordinator scan of the whole diff found no personal or vault-derived content. Not verified: any of this in a real Obsidian session or on Android; connector setup steps for Claude Desktop and Codex are from current docs per the build session, untested on a live install. Regression-lock nudge: 103 audited code fixes have no recorded lock spec (covered by unit tests, not recorded as locks).
Backlog: unremediated acceptances 0 · persona UX gate silent (no sessions for this repo).

## 2026-10-06 — Azure API Management gateway advice (released as 1.0.30)

Field-caught 2026-10-05: a colleague set the OpenAI endpoint to an APIM host
(`*.azure-api.net`) and left the defaults. Chat/embeddings 404'd (default model-based
routing calls `/openai/v1/...`, which a gateway publishing only named-deployment routes
does not expose) and Claude / Claude web search were "unauthorized" (Claude went to the
native Foundry host with the APIM subscription key). Whisper connected because it always
uses a named deployment.

- **Advice, not automation**: `services/azure/gatewayAdvisor.ts` (pure) detects an
  `*.azure-api.net` OpenAI endpoint and lists the outstanding fixes — deployment-based
  routing, "route Claude through the OpenAI endpoint", and chat/embeddings deployment names
  seeded from the user's own model fields when blank (never overwritten, never invented).
- **UI**: an Azure-settings banner with *Apply recommended settings* / *Dismiss*
  (`azureGatewayAdviceDismissed`), plus the same one-click hint under a failed connection
  test. A non-gateway endpoint gets nothing — byte-identical when not applicable.
- Shipped as 1.0.30 (PR + tag, release workflow publishes the assets).

Verified: tsc, lint (0 errors), 6783 tests pass. The one failure is
`tests/bench/newsletterRepetition` (reads local vault briefs: 35 stories vs the >50 it
expects; unrelated). Not verified: the banner rendering in a real Obsidian session.

## 2026-10-05 — 1.0.28 rejected by the community review bot (jsPDF script loader); fixed in 1.0.29

The store scan of 1.0.28 failed with a blocking "Code creates script elements at
runtime" error. Cause: my `jspdf` 4.2.0 → 4.2.1 bump (for a critical advisory) pulled in
an unused `output('pdfobjectnewwindow')` branch that injects a CDN `<script>`. The
plugin only calls `output('arraybuffer')`, so the branch is dead, but the bot counts the
literal. `verify:build` did not catch it because its only script check knew the
setImmediate polyfill shape.

- **Fix**: new esbuild plugin `neutralizeJspdfPdfObjectLoader`
  (`scripts/jspdfPdfObjectNeutraliser.mjs`) rewrites that one `createElement("script")`
  to `"span"`, guarded by the pdfobject CDN literal appearing just before it (any other
  loader is left intact and caught by the backstop below). jspdf stays on 4.2.1.
- **Backstop**: `verify:build` gains `no-script-element-creation` — zero
  `createElement("script")` in `main.js`, any quote style — so the next differently-shaped
  instance fails the build instead of the store review. This is the "second, differently
  shaped instance" `docs/build-invariants.md` said would justify a generic check.
- Version bumped to 1.0.29 so a tag ships the fix; the 1.0.28 release stays rejected.

Verified: bundle has 0 `createElement("script")`; `build:quick` passes all four
verify:build checks; unit tests incl. new neutraliser and backstop cases. Not verified:
the store re-scan of 1.0.29 (runs after the tag).

## 2026-10-05 — Azure model pickers, Sonnet/Opus 5.5 wiring, Speech 401 diagnosability, safe dep bumps

Field-caught: Azure Claude and Claude web search 404'd because the "Default model"
dropdown wrote only `taskModels.*`, which nothing at runtime reads; `cloudModel`
(the deployment name actually sent) stayed on `claude-sonnet-4-6`, which the tenant
no longer deploys. The dropdown now also writes `cloudModel` when the main provider
is azure-claude (and reads its current value from it), and switching the main
provider resets `cloudModel` for the new surface.

- **Presets/defaults**: `claude-sonnet-5-5` / `claude-opus-5-5` added to the dropdown,
  catalog and RPM seeds (`claude-sonnet-5-5` 4968 RPM — inferred from the portal's
  4,968K TPM at opus's 1 RPM:1K TPM ratio; `claude-opus-5-5` 250; `gpt-6.1-sol` 250),
  with a one-time additive seed for already-seeded maps (`azureDeploymentRpmSeedV2`).
  Azure Claude default → `claude-sonnet-5-5`; stale `gpt-5.3-chat` registry default →
  `gpt-5.5`. GPT default deliberately NOT moved to `gpt-6.1-sol` (≈100 tests pin
  gpt-5.5; fresh tenants without it would 404). `gpt-5.6-terra` stays out of the
  public presets (tenant codename).
- **GPT / embedding fields are dropdowns** (`addAzureModelPicker`): catalog-derived
  presets (`getAzureModelPresets`) + the saved value as passthrough + "Custom
  deployment name…" revealing a text box. Applies to GPT model, Embedding model,
  Chat deployment and Embeddings deployment. `gpt-5.3-chat` is `superseded` (hidden
  from presets, still resolves).
- **Fast Transcription 401 is diagnosable**: `AzureSpeechCredential.source`
  (`dedicated` | `foundry`); a 401/403 on a Speech probe that used the Foundry
  fallback appends "set a dedicated Speech key (resource key from Keys and
  Endpoint)". Never includes the key. A 401 during real transcription surfaces a
  clear error — it does NOT fall back to Whisper (the only Whisper fall-through is at
  resolution time in non-strict mode when Speech is unconfigured; Whisper retires
  2026-12-15, so strict mode `azureSpeechRequired` is the safer setting).
- **Placeholder**: the fast-Claude deployment placeholder no longer names a retiring
  model id (`claude-haiku-4-5` → `my-fast-claude-deployment`).
- **Dependencies**: in-range `npm update` + `jspdf` 4.2.1 (critical advisory). Audit
  15 → 9 (1 critical remaining: `protobufjs` via `@xenova/transformers`, only fix is a
  downgrade). HELD BACK: `obsidian` 1.13.1 (deprecates the settings API: +74
  `no-deprecated` lint errors) and `typescript-eslint` 8.71 (+59
  `no-unnecessary-type-assertion` errors on existing `as ModelId` casts); both stay
  on their previous versions, lint 0 errors.

Verified: typecheck, lint (0 errors), 6769 unit tests, `build:quick` + deploy.
Connection test reported all green by the user on the live tenant (Claude, GPT,
embeddings, Whisper, Speech once the dedicated key was set). Not verified:
`en-GB-Ada:DragonHDLatestNeural` availability in swedencentral; the new dropdown
rendering in a real Obsidian session.

Backlog 2026-10-05T09:20Z: Q1 0c/0p (+0 aged) · Q2 0c/0p (0 perm) · Q3 0 · debt 0 cloud/25 local (0 spilled) · upstream 1

## 2026-09-24 — Opus 5.5 for direct-Claude `latest-opus`, and the always-on thinking it brings

`claude-opus-5-5` joins the direct-Claude model list, so `latest-opus`
resolves to it offline (it was capped at Opus 4.7 unless the user had
refreshed the live catalog). It is also offered in the PDF-provider
dropdown. Sonnet paths and every Azure default are unchanged: Azure task
models are deployment names on the tenant, so Opus 5.5 there needs a
`claude-opus-5-5` deployment first.

Opus 5.5 cannot turn thinking off, and that thinking counts against
`max_tokens`. The bare request path uses a 1024-token cap, and a
`disableThinking` summarize skips thinking only by omitting the field, so
on 5.5 both could spend the budget reasoning and return no text. The new
`claudeThinkingAlwaysOn` / `claudeAlwaysThinkingParams`
(modelCapabilities.ts) send `effort: low` and a 4096 floor for such a
model when thinking was not requested; they are a no-op for every other
model, so Opus 4.x, Sonnet and Haiku requests are byte-identical.

Verified: typecheck, 6759 unit tests (4 failures, all in `tests/bench/`,
which read the local Obsidian vault and fail identically without this
change), 45/45 automated tests after a production build. Lint's 2 errors
are pre-existing in AzureConfigImportModal.ts. Not verified live: a real
Opus 5.5 call through the plugin.

## 2026-09-11 — Azure Speech API key field silently never reached SecretStorage ✅

Field-caught, live, on a second device: a byte-verified-correct key pasted into "Speech API key (optional)" produced "unauthorized — check key" every time, with the exact same key working fine when used for the main "Azure API key" field on the same device minutes earlier.

### Root cause
The Speech key field's `onChange` set `settings.azureSpeechApiKey` as plaintext and called `saveSettings()`, with a comment claiming it was "migrated to SecretStorage (AZURE_SPEECH) on save." That migration only actually happens via `secretStorageService.migrateFromPlainText()` — called from exactly one place, a "Migrate" button gated on `hasPlainTextKeys()`. That gate checked `cloudApiKey`/`embeddingApiKey`/`youtubeGeminiApiKey`/`pdfApiKey`/`audioTranscriptionApiKey` — **never `azureSpeechApiKey`**. On a fresh install with no other plaintext key pending, the button never rendered at all — there was no UI path to migrate this field, ever. `resolveAzureSpeechCredential` only reads `secretStorage.getSecret(AZURE_SPEECH)`, never the plaintext setting directly, so a correctly-entered key sat inert and every Speech call silently fell back to the shared Foundry key resolution chain instead — which, on a device configured for the tracked-APIM pattern (see the Sonnet 5 / gateway-mode work below), resolves to the wrong key entirely.

The main "Azure API key" field never had this problem — it has its own dedicated `migrateAzureSecretOnLoad()`, called on every plugin reinit, independent of the generic bulk-migrate button. The Speech field was the one path that relied on the button and got missed.

### Fix
- **[src/ui/settings/AzureCapabilitiesSettingsSection.ts](src/ui/settings/AzureCapabilitiesSettingsSection.ts)** — the Speech API key field now calls `secretStorageService.setSecret(AZURE_SPEECH, ...)` directly in `onChange`, immediately, then clears the plaintext field — matching what the field's own comment already claimed happened. Falls back to plaintext with a new warning Notice when SecretStorage genuinely isn't available on the platform, rather than silently doing nothing.
- **[src/ui/settings/LLMSettingsSection.ts](src/ui/settings/LLMSettingsSection.ts)** — added `azureSpeechApiKey` to `hasPlainTextKeys()`, so anyone who already hit this bug (a value stuck in plaintext from before this fix) gets the "Migrate" button as a safety net instead of a second silent dead end.
- **[src/i18n/en.ts](src/i18n/en.ts)/[types.ts](src/i18n/types.ts)** — new `apiKeyNoSecretStorage` string.
- 3 new tests in [tests/azureCapabilitiesSettingsSection.test.ts](tests/azureCapabilitiesSettingsSection.test.ts) pinning: immediate migration + plaintext clear, no-op on empty input, and the no-SecretStorage fallback.

### Verification
Type-check clean. `npx vitest run`: 379 files / 6755 tests passed (3 new), 2/3 skipped. Production build clean, all `verify:build` checks PASS.

## 2026-09-10 (e) — Azure config export/import for team sync; default audio playback speed ✅

Two independent, generic (non-tenant-specific) features requested in the same field session.

### Azure config export/import
A team sharing one Azure resource had been syncing config field-by-field over chat (endpoint values, routing mode, deployment names) — slow and error-prone (this is exactly how the earlier `example-resource.openai.azure.com` endpoint mix-up happened). Added a generic settings snapshot mechanism, not one for a single team — any team on a shared Azure resource has the same problem.

- **[src/services/azure/azureConfigTransfer.ts](src/services/azure/azureConfigTransfer.ts)** (new) — `buildAzureConfigExport()`/`applyAzureConfigImport()`. Pure functions; export excludes `azureApiKey` and everything in SecretStorage by construction (the export shape simply has no field for it) — each person still enters their own key. Import type-checks every field from untrusted pasted JSON and skips anything malformed rather than throwing or coercing, mirroring the existing defensive style in `endpointResolver.ts`'s `capabilityDeployment`.
- **[src/ui/modals/AzureConfigImportModal.ts](src/ui/modals/AzureConfigImportModal.ts)** (new) — paste-in target, standard modal lifecycle.
- **[src/ui/settings/LLMSettingsSection.ts](src/ui/settings/LLMSettingsSection.ts)** — "Export config" (copies JSON to clipboard) / "Import config" buttons under the Azure section.
- 8 new tests, including a defense-in-depth check that an `azureApiKey` field injected into the import payload is never applied even though nothing currently produces one.

### Default audio playback speed
`audioPlayerEnhancer.ts` (speed-control buttons under every `<audio>` embed — narration, newsletter audio, meeting recordings) hardcoded its starting speed to 1×, so a listener who always wants 2× had to click it on every single clip.

- **[src/ui/components/audioPlayerEnhancer.ts](src/ui/components/audioPlayerEnhancer.ts)** — `PLAYBACK_SPEEDS` now exported (shared with the settings dropdown so the two lists can't drift); new `defaultSpeed` option on `EnhanceAudioOptions`, applied to `audio.playbackRate` and the initially-active speed button. An out-of-list value degrades to 1× rather than leaving no button active.
- **[src/core/settings.ts](src/core/settings.ts)** — new `audioDefaultPlaybackSpeed` setting, default `1` (byte-identical for every existing install).
- **[src/ui/settings/AudioNarrationSettingsSection.ts](src/ui/settings/AudioNarrationSettingsSection.ts)** — "Default playback speed" dropdown.
- **[src/main.ts](src/main.ts)** — threads the setting into the one `enhanceAudioPlayersIn()` call site.
- 4 new tests.

### Verification
Type-check clean. `node scripts/automated-tests.js`: 45/45. `npx vitest run`: 379 files / 6752 tests passed (13 new), 2/3 skipped. Production build clean, all `verify:build` checks PASS.

## 2026-09-10 (d) — Azure Speech regression from gateway mode: `getAzureApiKey('azure-claude')` overloaded two different meanings ✅

Field-caught via a live user's own vault: enabling `azureClaudeViaOpenAIGateway` (shipped earlier today) silently broke Azure AI Speech, which had nothing to do with Claude's routing at all.

### Root cause
`azureSpeechCredential.ts` resolved its shared-credential fallback via `getAzureApiKey(plugin, 'azure-claude')`, documented as "the shared Foundry key". That was true until gateway mode existed — `getAzureApiKey('azure-claude')` now means "whichever key Claude itself is currently routed to use", which in gateway mode is the dedicated OpenAI/APIM secret, not the native Foundry key. Speech is a Cognitive Services surface co-located with the Foundry resource; it always needs the native key regardless of how Claude is routed, and rejects an APIM-shaped key outright ("unauthorized").

(Separately, in the field session that surfaced this, the actual native key had also been directly overwritten via a live settings-UI race — unrelated to this bug, but it initially looked like the same symptom and cost real diagnostic time before the two were told apart via a network-level check of the literal key bytes sent on the wire.)

### Fix
- **[src/services/azure/azureKey.ts](src/services/azure/azureKey.ts)** — new `getFoundryApiKey()`: always resolves the native `AZURE_AI_FOUNDRY` secret, independent of `azureClaudeViaOpenAIGateway`. `getAzureApiKey(plugin, 'azure-claude')` keeps its gateway-aware behavior for its other four call sites (`testClaudeSurface`, `testWebSearchSurface`, the websearch capability, PDF-via-Claude) — those genuinely want "whatever key Claude is using".
- **[src/services/azure/azureSpeechCredential.ts](src/services/azure/azureSpeechCredential.ts)** — switched to `getFoundryApiKey()`.
- **[tests/azureSpeechCredential.test.ts](tests/azureSpeechCredential.test.ts)** — regression test: gateway mode on + a dedicated OpenAI secret present → Speech still resolves the Foundry key, not the OpenAI one.

### Verification
Type-check clean, 12/12 azureSpeechCredential tests (1 new). Live-verified end-to-end in the field vault: all 7 Azure surfaces green after the fix, including both Speech rows.

### Consumer Verification (previous ship)

**State: verified (content, type-check, integration suite, and the full unit-test battery — all in a fresh clone).**

- **Locator**: `a9a2bf1` on `main` (opt-in Claude-via-OpenAI-gateway routing for Azure).
- **Retrieval actually run**: `git clone --depth 2 https://github.com/Lbstrydom/ai-organiser.git` into a scratch dir — a fresh consumer-side fetch, not a local re-read.
- **Content check**: `azureClaudeAdapter.ts`/`settings.ts`/`endpointResolver.ts` in the clone diff byte-identical to the local working tree (`diff --strip-trailing-cr`; a naive diff falsely disagreed on every line — CRLF-on-disk vs LF-in-blob, not a content defect).
- **`npx tsc --noEmit -p tsconfig.build.json`** in the clone: clean, 0 errors.
- **`node scripts/automated-tests.js`** in the clone: 44/45 (the one failure is "Build produces main.js" — expected, since `npm run build` was not run in the clone; not a code defect).
- **`npx vitest run`** in the clone: 378 test files passed, 6737 tests passed, 2/3 skipped — identical to the producer-side run.
- **Not verified from the clone**: a full production build (`npm run build`) — deliberately skipped, since it would trigger the auto-deploy step and overwrite the real Obsidian vault from a throwaway clone.

## 2026-09-10 (c) — Swap Azure Claude pins to Sonnet 5 / Opus 5, custom-deployment escape hatch ✅

Field diagnosis: a live user reported "unauthorized" on Claude/websearch while chat/embeddings worked, traced to `azureOpenAIEndpoint` pointed at a native `.openai.azure.com` host instead of the API-management gateway — separately, a follow-up "deployment/endpoint not found" traced to `azureRoutingMode` still on the model-based default (the gateway only exposes the deployment-based paths). Neither needed a code change. This entry is the code change that followed: moving the shipped Azure Claude model picker off the now-superseded 4.6/4.7 pins.

### Bug found along the way: `parseClaudeModel` couldn't parse the actual 5th-gen ID format
The parser required a two-number `claude-{tier}-{major}-{minor}` pattern; Anthropic's Claude 5 generation dropped the minor segment entirely (`claude-opus-5`, not `claude-opus-5-0`). Existing tests had anticipated the two-number form continuing (`claude-opus-5-0`) and would have silently passed while the real IDs failed `parseClaudeModel` → `null` → adaptive thinking, 1M context, and dynamic web search all silently disabled for the exact models this change makes the default. Fixed by making the minor segment optional (defaults to 0), matching the precedent already set by `parseOpenAIModel`/`parseGeminiModel` in the same file. Locked with new cases in [tests/modelCapabilities.test.ts](tests/modelCapabilities.test.ts) for the bare single-number form.

### Changes
- **[src/ui/settings/LLMSettingsSection.ts](src/ui/settings/LLMSettingsSection.ts)** — the "Default model" dropdown's two pins swapped `claude-sonnet-4-6`/`claude-opus-4-7` → `claude-sonnet-5`/`claude-opus-5`; added a third "Custom deployment name…" option that reveals a free-text field. Azure deployment names are user-chosen at creation time, so the previous two-preset-only dropdown had no path for any tenant whose deployment isn't named exactly after the model id — this was already a latent gap in the public plugin, just surfaced by a naming mismatch. The passthrough-preserve behavior for an already-saved non-preset value is unchanged (still no forced migration).
- **[src/services/adapters/modelCapabilities.ts](src/services/adapters/modelCapabilities.ts)** — `parseClaudeModel`'s minor-version segment is now optional (see above).
- **[src/services/adapters/azureClaudeAdapter.ts](src/services/adapters/azureClaudeAdapter.ts)**, **[azureConnectionTest.ts](src/services/azure/azureConnectionTest.ts)**, **[providerRegistry.ts](src/services/adapters/providerRegistry.ts)** — azure-claude's concrete default model id updated to `claude-sonnet-5`.
- **[src/core/settings.ts](src/core/settings.ts)** — `DEFAULT_SETTINGS.taskModels.{tagging,summarization,chat,mermaid}` and the azure-first migration fallback updated to `claude-sonnet-5` (a generic upgrade, not tenant-specific — Sonnet 5 is Anthropic's current flagship). `DEFAULT_AZURE_DEPLOYMENT_RPM` gained `claude-sonnet-5`/`claude-opus-5` entries alongside (not replacing) the 4.6/4.7 ones, since a tenant's deployment may still be named after either generation. `taskModels.audit`/`.research` (still pinned to the older `claude-opus-4-6`) were deliberately left untouched — unrelated to this dropdown, out of scope.
- **[src/i18n/en.ts](src/i18n/en.ts)/[types.ts](src/i18n/types.ts)** — updated labels + new custom-entry field strings.
- Deliberately left alone: `azureGPTModel`'s default (`gpt-5.5`) and the GPT model field's placeholder — that field is already free text, so no code change was needed there; a tenant-specific GPT deployment codename (e.g. a Wärtsilä-only `gpt-5.6-terra`) must never become the shipped public default regardless. `src/core/modelCatalog.ts` (the direct, non-Azure Claude catalog backing `latest-sonnet`/`latest-opus`) is separately stale at 4.6/4.7 but is a bigger, distinct change affecting every non-Azure Claude user of the public plugin — out of scope here.

### Verification
Full type-check clean. `node scripts/automated-tests.js`: 45/45. `npx vitest run`: 378 files / 6739 tests passed (2 new cases added), 2/3 skipped. Production build clean, all `verify:build` checks PASS.

### Consumer Verification (previous ship)

**State: verified (content, config and the drift gate); test battery not re-run in the clone.**

- **Locator**: `0bef971` on `main` (preceded by `cc34114`, the AGENTS.md condense).
- **Retrieval actually run**: `git clone --depth 2 https://github.com/Lbstrydom/ai-organiser.git` into a scratch dir — a fresh consumer-side fetch, not a local re-read.
- **Observed in the clone**: `AGENTS.md` blob `d1ea9d14` matches the local blob exactly (the 41 788 vs 41 920 figure is LF-normalized content vs CRLF on disk, not a discrepancy); `CLAUDE.md` is 52 lines with its `@./AGENTS.md` import at line 3; `docs/features/` carries all 9 files; `package.json` exposes `skills:hydrate`; `git status` is clean, so nothing that shipped depends on an ignored or case-folded path.
- **Gate re-run against the clone**: `check-context-drift --strict` reports `OK No context drift detected` — the one gate this change exists to satisfy, verified on the fetched tree rather than inherited from the producer side.
- **Not verified from the clone**: the test battery, which would need a full `npm ci` for a markdown + one-npm-script delta. `npm run lint && npm test && npm run test:auto && npm run build:quick` ran green on the byte-identical source tree locally (0 lint errors, 6563 passed / 2 skipped, 45/45 integration, build clean with all `verify:build` checks PASS). Producer-side evidence, explicitly not inherited as consumer-side proof.
- **`skills:hydrate` was executed**, not merely added — it copied the tooling tree into this worktree successfully before being documented.

## 2026-09-10 — Opt-in Claude-via-OpenAI-gateway routing for Azure ✅

Some Azure API-management front-ends only recognize the OpenAI-style `api-key`
header on the Claude/Anthropic passthrough route, not native `Authorization:
Bearer` auth — a user whose gateway-issued key works fine for chat/embeddings/
Whisper gets an unauthorized error on Claude specifically, even though the key
is valid. Diagnosed via a live probe against a real Azure AI Foundry + API
Management deployment: the same subscription key that fails with `Bearer`
against the native Foundry host succeeds with `api-key` against the same
`/anthropic/v1/messages` operation routed through the gateway.

### Changes
- **[src/core/settings.ts](src/core/settings.ts)** — new `azureClaudeViaOpenAIGateway: boolean` setting, default `false` (byte-identical for every existing install).
- **[src/services/azure/endpointResolver.ts](src/services/azure/endpointResolver.ts)** — `getClaudeMessagesEndpoint()` targets `azureOpenAIEndpoint` instead of `azureAIEndpoint` when the setting is on.
- **[src/services/azure/azureKey.ts](src/services/azure/azureKey.ts)** — Claude resolves the same key as the OpenAI surface (dedicated `azure-openai` secret, falling back to the shared Foundry secret) when gateway mode is on.
- **[src/services/adapters/azureClaudeAdapter.ts](src/services/adapters/azureClaudeAdapter.ts)** — `getHeaders()` sends `api-key` instead of `Authorization: Bearer` in gateway mode, via a new `azureClaudeAuthHeader` config field threaded through `LLMServiceConfig` → `AdapterConfig` from `main.ts`/`cloudService.ts`.
- **[src/services/azure/azureConnectionTest.ts](src/services/azure/azureConnectionTest.ts)** — `testClaudeSurface`/`testWebSearchSurface` share a `claudeAuthHeaders()` helper so the live "Test connection" button reflects the chosen mode.
- **[src/services/research/adapters/claudeWebSearchAdapter.ts](src/services/research/adapters/claudeWebSearchAdapter.ts)** + **[researchSearchService.ts](src/services/research/researchSearchService.ts)** — web search (which shares the Claude surface) gets the same endpoint/header branch.
- **[src/ui/settings/LLMSettingsSection.ts](src/ui/settings/LLMSettingsSection.ts)** + **[src/i18n/en.ts](src/i18n/en.ts)/[types.ts](src/i18n/types.ts)** — settings toggle: "Route Claude through the OpenAI endpoint."

### Verification
Full type-check clean, 45/45 automated integration checks, 6737 unit tests
passed (2 skipped). Live-verified end-to-end against a real Azure deployment
via the plugin's own Settings UI: with the toggle off, a gateway-only key gets
`unauthorized — check key` on Azure Claude and Claude web search while OpenAI
chat/embeddings/Whisper stay connected (the exact symptom this fixes); with the
toggle on and the same key, all five of those surfaces connect. Restore to the
original key + toggle state re-verified byte-identical afterward.

### Decisions Made
- Kept the mechanism generic (no tenant/org-specific naming in code, settings copy, or docs) since this ships in the public Obsidian plugin — any Azure AI Foundry deployment fronted by an API-management gateway can hit the same header mismatch.
- Left Azure AI Speech on its existing native-key path untouched — out of scope for this change by design, not an oversight.

### Next Steps
None outstanding for this change. Rollout of the toggle to individual Azure users is an operational step outside this repo.

---

## 2026-09-04 (b) — AGENTS.md condensed to invariants; CLAUDE.md given its two real notes ✅

`check-context-drift --strict` had been reporting `ctx/oversized-agents-md` at **264 314 chars against a 92 000 cap** — 2.9x over, failing silently. Fixed by applying the progressive-disclosure split the cap exists to force, then filling in the one file the topology had left empty.

### AGENTS.md: 264 314 -> 41 788 chars
Loaded every session by every agent, so its size is a per-session cost and buried depth degrades recall of the rules that matter. It now keeps the invariants and a *what-it-is / when-you-need-it / pointer* stub per subsystem; the depth moved to [docs/features/](docs/features/) — the same shape a skill uses between its `SKILL.md` and its `references/`.

- 44 dossiers moved **verbatim** into 8 domain docs + a [README index](docs/features/README.md). Byte-preservation asserted, and every original H2 heading retained so existing references and searches still land.
- Two new sections: **Feature Subsystems** (the stub index) and **Cross-Cutting Invariants** — the repo-wide rules that were previously discoverable only by reading whichever dossier happened to mention them (`latest-*` sentinels, `useMainKeyFallback: false`, default-off/byte-identical opt-in, `Result<T>` boundaries, schemas-degrade-don't-hard-fail, the `applyNoteEdit` seam, the CSSOM longhand trap, prompt-cache prefix stability).
- **75 links re-based.** Moving the text broke every root-relative `src/...` path — they would have silently resolved under `docs/features/`. Zero unresolved links or anchors now remain outside `docs/plans/` and `docs/completed/`, which are gitignored by design.
- Four stale claims corrected, **each contradicted by another section of the same file**: D3 described as CDN-loaded (it is bundled, and the review bot blocks remote scripts), the command-picker taxonomy still showing Essentials/Manage (it is Pinned + five workflow stages), the integration-test path (`scripts/`, not `tests/`), and EN/ZH i18n parity (zh-cn retired 2026-06).

### CLAUDE.md: 8 -> 52 lines, still one allowlisted heading
It was correctly thin but recorded nothing, so two genuinely Claude-Code-only facts lived only in session memory:
- **Worktree preflight.** Claude Code runs in a linked worktree; `scripts/.claude-skills/` is gitignored, so every skill that shells into it dies on `MODULE_NOT_FOUND`. The repo had never adopted the documented remedy, so `skills:hydrate` was **added to package.json** and verified — documenting a command that did not exist would have been worse than silence. Includes the warning not to `cd` to the main checkout instead: `ship-commit.mjs` reads HEAD and branch from cwd and would attribute the wrong tree silently.
- **`#`-key memory routing.** Private per-project memory is local to one machine and invisible to every other agent, so a fact about the codebase belongs in AGENTS.md even when a Claude session surfaced it; `#`-memory is for what is true of the user and this machine.

Also added the standing warning never to copy CLAUDE.md over AGENTS.md — they are not mirrors, and after this change that mistake would destroy 42 KB of canonical context.

### Verification
`context:check` clean (import at line 3, single allowlisted H2, 52/80 lines). Lint 0 errors (273 pre-existing `prefer-active-doc` warnings), 6563 tests passed / 2 skipped, 45/45 integration tests, build clean with all `verify:build` checks PASS. No test reads AGENTS.md, so a markdown split cannot regress the suite.

### Next Steps
None outstanding.

---


## 2026-09-04 — `regenerateAudioForToday` returns `Result<T>` ✅

Contract-hygiene fix, no behaviour change. `NewsletterService.regenerateAudioForToday()` returned a hand-rolled `{ success: boolean; error?: string; path?: string }` bag instead of the repo-standard `Result<T>` from [src/core/result.ts](src/core/result.ts), which AGENTS.md names as the convention at service boundaries.

Flagged MEDIUM by a Gemini review during the newsletter story-memory work (branch `claude/newsletter-memory-local-news-9bae96`) and deliberately left out of that branch: it predates the change and is unrelated to the feature.

### Changes
- **[src/services/newsletter/newsletterService.ts](src/services/newsletter/newsletterService.ts)** — return type is `Result<{ path: string }>`; the four failure paths use `err(...)`, the success path `ok({ path })`. `path` is non-optional on the success arm, which is what removes the caller's fallback below.
- **[src/commands/newsletterCommands.ts](src/commands/newsletterCommands.ts)** — `runRegenerateAudio` checks `!result.ok`, forwards `result.value`, and reads `r.value.path` directly (the `|| ''` guard is gone).
- **[src/ui/settings/NewsletterSettingsSection.ts](src/ui/settings/NewsletterSettingsSection.ts)** — untouched. It awaits `runRegenerateAudio`, whose `Promise<void>` signature did not change, so the seam absorbed the refactor.

User-facing notices are byte-identical — the `withProgress` reporter still owns the failure toast, and the success `Notice` renders the same `{path}` substitution.

### Verification
`npm run lint && npm test && npm run build:quick` — lint 0 errors (273 pre-existing `prefer-active-doc` warnings, untouched), 6563 tests passed / 2 skipped across 365 files, build clean with all `verify:build` checks PASS.

Merged via [PR #9](https://github.com/Lbstrydom/ai-organiser/pull/9) (squash `012ad07`).

### Known drift (pre-existing, not introduced here)
`check-context-drift --strict` reports HIGH 0 / MEDIUM 1: AGENTS.md is 264 KB against a 92 KB sprawl cap. Untouched by this change and out of its scope; condensing the dossier-grade sections to pointer stubs is its own piece of work.

### Next Steps
None outstanding.

---


## 2026-08-12 (c) — Embeddings deployment set explicitly + precedence proven live ✅

Closes the loose end left by entry (b). `azureCapabilities.embeddings.deployment` was `""`, so the resolver fell through capability -> `azureDeployments.embeddings` -> the hardcoded `'text-embedding-3-large'` default. It worked, but by default rather than by configuration — a silent dependency on a fallback nobody had chosen.

**Config only — no code changed.** Set on both the per-capability SSOT and the legacy field (`text-embedding-3-large`, the value the chain was already resolving to and which is live-green on the APIM endpoint).

### Live precedence proof (CDP harness, `scripts/persona-harness/set-embeddings-deployment.mjs`, gitignored)
A happy-path re-run would have proven nothing: "green with the capability set" is also what "the capability field is ignored entirely" looks like. So precedence was driven in BOTH directions:

| Phase | capability | legacy | embeddings | chat |
|---|---|---|---|---|
| 1 | `text-embedding-3-large` | unset | ✓ pass | ✓ pass |
| 2 | `text-embedding-3-large` | `zz-not-a-real-embed-deployment` | ✓ pass | ✓ pass |
| 3 | `zz-not-a-real-embed-deployment` | `text-embedding-3-large` | ✗ **fail** — `deployment/endpoint not found` | ✓ pass |
| 4 (final) | `text-embedding-3-large` | `text-embedding-3-large` | ✓ pass | ✓ pass |

Phase 2 shows a stale legacy value cannot break embeddings; phase 3 shows the capability field is genuinely consulted rather than inert. Chat stayed green throughout — a different deployment on a different route, correctly unaffected. This matches the `the per-capability deployment SSOT wins over the legacy field` unit assertion in `tests/endpointResolver.test.ts`, now confirmed against the real APIM endpoint.

### Final vault state
`azureOpenAIEndpoint=https://example-apim.azure-api.net/foundry` · `azureRoutingMode=deployment-based` · `azureDeployments={chat: gpt-5.5, embeddings: text-embedding-3-large}` · `azureCapabilities.embeddings={mode: azure, deployment: text-embedding-3-large}` · `azureApiVersionOverride={chat, embeddings: 2025-03-01-preview}`.

### Next Steps
None outstanding.

---

## 2026-08-12 (b) — Switch to the APIM-fronted Azure endpoint (`azure-api.net/foundry`) ✅

Follow-up to the entry below, and the reason its api-version bump mattered. The user pointed the plugin at the NEW Azure config in `.env` (lines 57+): `AZURE_OPENAI_ENDPOINT=https://example-apim.azure-api.net/foundry`, `AZURE_OPENAI_API_VERSION=2025-03-01-preview`, `AZURE_OPENAI_GPT_DEPLOYMENT=gpt-5.5`; the Foundry/Claude endpoint (`example-resource.services.ai.azure.com`) is unchanged.

**The plugin could not target that endpoint at all.** Two independent hard blocks, both hit before any request was made:
1. `normalizeEndpointUrl` threw on ANY path — so the `/foundry` APIM prefix was unconfigurable, not merely mishandled.
2. `settingsValidator` anchored hosts to `*.services.ai.azure.com` / `*.openai.azure.com`; `example-apim.azure-api.net` matched neither, so config validation failed the service init.

This is exactly the "APIM front-end exposing the standard deployment-qualified API" case the upstream fix named, and the previous entry's api-version work was necessary but not sufficient for it.

### Changes
- **`src/services/azure/endpointResolver.ts`**: `normalizeEndpointUrl` now returns `scheme://host[:port][/base-path]` (trailing slashes stripped) instead of `url.origin`, so every builder concatenates its route onto the APIM prefix. The old blanket no-path rule was guarding a real footgun (pasting a full operation URL yields `…/openai/v1/openai/v1/chat/completions`), so that is kept as a narrow `\/(openai|anthropic)(\/|$)` check, and a query/fragment is now rejected outright (it would corrupt the appended `?api-version=`).
- **`src/services/azure/settingsValidator.ts`**: `hostMatchesAzureDomain` takes a suffix list; `.azure-api.net` accepted for BOTH endpoints (an APIM instance can front either surface). Anchoring is per-suffix, so `…azure-api.net.attacker.com` is still rejected. Error text updated.
- **`AGENTS.md`**: APIM base-path rule added to the Azure routing section.

### Live verification — verified, on the real APIM endpoint
Driven through the CDP harness (`scripts/persona-harness/switch-to-apim-azure.mjs`, `apim-basepath-control.mjs`, gitignored scratch). The APIM subscription key was written to SecretStorage (`ai-organiser-azure-openai-key`) — never logged, never in `data.json`.
- **All 7 surfaces green** against `https://example-apim.azure-api.net/foundry` with deployment-based routing, `chat=gpt-5.5`, `api-version=2025-03-01-preview`: Azure Claude · **Azure OpenAI chat** · **embeddings** · **Whisper** · Claude web search · Speech voice · Speech transcription.
- **Base-path control** (green alone would also be what a silently-dropped prefix looks like): stripping `/foundry` to the APIM root turned **chat, embeddings AND Whisper** to `deployment/endpoint not found` while Claude and both Speech surfaces — which live on other hosts — stayed green; restoring `/foundry` recovered all seven. The prefix is genuinely transmitted, not incidental.

### A verification bug worth recording
The first APIM run reported the PRE-FIX validator message despite a fresh build having been deployed. Cause: Obsidian loads `main.js` at launch, and the harness attaches to a running instance — **deploying a new bundle does not swap the in-memory plugin**, so an attached run silently tests the OLD code. Both harness scripts now `hotReloadPlugin()` before reading anything. Any future live check that attaches rather than launching must do the same or it is testing whatever was on disk at launch.

### Verification
6563 unit tests green (365 files; +4 cases: APIM base-path preservation, API-path rejection, query/fragment rejection, APIM carried into both deployment-qualified routes) · `tsc --noEmit` clean · `npm run lint` 0 errors · `npm run context:check` 0 HIGH.

### Consumer-side verification — verified (retro, for the previous commit `71a320c`)
The previous entry recorded this as `unverified` on the grounds that there is no package registry. That was wrong: the consumer path is a fresh clone → build → vault deploy. Done properly here — cloned `https://github.com/Lbstrydom/ai-organiser.git` at `71a320c` into a temp dir, `npm ci`, **full battery 6559 green in the clone**, and `npm run build:quick` succeeded there with all `verify:build` gates passing. That is what catches tracked-vs-ignored faults (e.g. a source or test file left uncommitted); nothing was missing.

### Next Steps
The vault is now LIVE on the APIM endpoint (deployment-based, `gpt-5.5`). `azureCapabilities.embeddings.deployment` is still `""` and takes precedence over `azureDeployments.embeddings` — it falls through to the legacy field today, but setting it explicitly is the clearer configuration.

---

## 2026-08-12 — Azure OpenAI deployment-qualified routing: api-version + emitted-URL contract ✅

Triggered by upstream `claude-engineering-skills` commit `8b284ec9` ("route GPT + embeddings through the deployment-qualified API"), which fixed a `createOpenAIClient` Azure branch that pinned `baseURL = ${endpoint}/openai/v1` and 404'd on any resource or APIM front-end exposing the standard deployment-qualified API. Task: check whether the same fix is owed here.

### Two surfaces, two answers
- **The synced upstream bundle (`scripts/.claude-skills/`, gitignored, upstream-owned)** — already carries the fix. `.sync-manifest.json` pins upstream `c40a4fd`; `lib/openai-client.mjs` routes `gpt`/`embed` through the SDK's `AzureOpenAI` client, keys the client cache on the deployment (so chat and embeddings can't share one), and splits `apiVersion: 'preview'` (v1 surface) from `DEPLOYMENT_API_VERSION_DEFAULT = '2025-03-01-preview'` (deployment-qualified). **No re-sync needed; not edited.**
- **The plugin's own Azure client (this repo's source)** — does NOT use the `openai` SDK (hand-built URLs via Obsidian `requestUrl`, so the SDK can't help), and the headline defect is structurally absent: URL construction is already centralised in the `endpointResolver` SSOT, both routing modes already exist behind the `azureRoutingMode` setting, chat and embeddings already resolve independently, and `azureTriageRouting` already rebuilds the URL for a different deployment rather than varying the body `model`. Three smaller real gaps remained.

### Changes
- **`src/services/azure/endpointResolver.ts`**: deployment-qualified chat + embeddings api-version `2024-10-21` → **`2025-03-01-preview`** (matches upstream's constant; both were already dated, so this was staleness, not the undated-sentinel bug). Split `AZURE_API_VERSIONS.embeddings` out of `.chat` — embeddings previously read `azureApiVersionOverride.chat`, so pinning chat silently repinned embeddings. New `.embeddings` override key falls back to `.chat` for back-compat. Whisper deliberately stays on `2024-10-21` (separate operation, separate cadence).
- **`src/core/settings.ts` / `src/services/azure/azureTriageRouting.ts`**: `azureApiVersionOverride` gains `embeddings?`.
- **`src/services/adapters/azureOpenAIAdapter.ts`**: `requestFormat.url` was the literal `'/openai/v1/responses'` — an operation this adapter never calls and unexpressible in deployment mode. Dead (the real URL is `getEndpoint() → config.endpoint`), but exactly the stale route metadata that hides a routing bug; now bound to the resolved endpoint. Docblock rewritten to state both emitted URL shapes.
- **`AGENTS.md`**: new "Routing modes + api-version" subsection under Azure AI Foundry Providers — the two surfaces, the api-version contract, "deployment is route state not body state", "never hardcode an operation path in an adapter", and the emitted-URL test rule.

### Verification — the point of the exercise
Upstream's bug survived a green suite for its entire life because tests asserted on `client.baseURL`/`buildURL()` while the SDK appended `/deployments/` later, inside `buildRequest`. So the assertions here target the **emitted** URL:
- **`tests/azureEmittedUrl.test.ts`** (new, 10 tests): injects a fake transport and asserts **full string equality** on the URL `requestUrl` is actually handed, end-to-end from settings, for chat + embeddings × both routing modes, plus azure-claude isolation and a chat≠embeddings deployment-collision guard.
- **Unit negative control**: reintroduced the defect (deleted the deployment-based branch) → 3 tests went red with `Received: "https://…/openai/v1/chat/completions"` — the OLD url, not an import or construction error. Restored, re-confirmed green.
- Strengthened 5 pre-existing `toContain` assertions in `tests/endpointResolver.test.ts` to `toBe` (a substring assertion stays green with a wrong prefix or query string) + 4 new cases incl. the per-capability deployment SSOT precedence.
- **6559 unit tests green** (365 files, +1 new) · `tsc --noEmit` clean · `npm run lint` 0 errors · `npm run context:check` 0 HIGH.

### Live verification — verified
Real "Test Azure connection" button (production `testAzureConnection`, real SecretStorage key, real HTTP) against `example-resource`, driven through the Playwright/CDP persona harness (`scripts/persona-harness/diag-azure-routing-live.mjs` + `diag-azure-routing-control.mjs`, both gitignored scratch). Obsidian was closed and relaunched with the debug port; settings were snapshot-restored (`ok=true`, back to `model-based` / `azureDeployments: {}`).
- **model-based (current setup)** — all 7 surfaces green.
- **deployment-based @ `2025-03-01-preview`** (chat=`gpt-5.5`, embed=`text-embedding-3-large`) — all 7 surfaces green. The bumped api-version is live-valid on the resource.
- **Green alone proved nothing**, since it's also what a failed routing-mode flip looks like. Two live controls settle it: (1) deployment-based + bogus deployment `zz-not-a-real-deployment` → `✗ Azure OpenAI chat: deployment/endpoint not found` + `✗ embeddings`, while Claude/Whisper/Speech stayed green — the deployment name is genuinely in the PATH; (2) model-based + the *same* bogus name → all 7 green, proving control 1's red came from the routing mode and not from the settings write. Settings were read back mid-phase, not just before/after, so a failed write couldn't masquerade as a pass.

### Consumer-side verification
`unverified` — blocked prerequisite: this is an Obsidian plugin with no consumer checkout or package registry to fetch back from; the shipped artifact is the vault-deployed bundle, which `npm run build:quick` auto-deployed and the live run above exercised in-process. The pushed commit itself was not re-cloned and re-tested from the remote.

### Notes / not changed
- `blockOverride = adapterType === 'azure-openai'` drops per-call `modelOverride` in BOTH routing modes. In model-based mode the body `model` is the route selector, so overrides would work — but on Azure that field must name a *deployment*, and overrides carry canonical model ids, so the current behaviour is the safer one and is deliberate (plan AD-4). Documented as a known asymmetry, not changed.
- `azureApiVersionOverride` has no settings UI (data.json hand-edit); routing mode and the two deployment-name fields are exposed. Worth a UI if per-resource api-version pinning becomes common.
- Live config note: `azureCapabilities.embeddings.deployment` is `""` and takes precedence over `azureDeployments.embeddings` in the resolver — it fell through to the legacy field so the test passed, but the capability field is the more explicit place to set it.
- Pre-existing unstaged edits (`.audit-loop/expected-schema.json`, `.gitattributes`, `docs/reference/consistency-contract.md`) predate this session and were deliberately left out of this commit.

### Next Steps
None outstanding.

---

## 2026-07-15 — OneDrive link visual embed + refresh (onedrive-link-insert extension ✅)

Extends the OneDrive link feature (previous entry) so PDFs/images and Office decks show up in the note as the actual document, not just a link — closing the gap the user flagged after shipping: "ideally we have the actual document in the note with the link from OneDrive, that would mean if the doc gets updated it can be updated here as well." Brainstormed via `/brainstorm --with-gemini` (OpenAI + Gemini independent views), synthesized, then implemented directly (no formal `/plan` — small, additive extension of an already-audited feature).

### Changes
- **`src/ui/utils/oneDriveLinkUtils.ts`** (extended): `classifyOneDriveEmbed()` routes by extension — PDF/image → native `![[embed]]`, Office (pptx/ppt/docx/doc/xlsx/xls) → `[[vault-link]]` (Electron can't render these natively; a vault-local link still survives the source file moving, unlike the old `file://` link), anything else → falls back to the original `file://`/share-link behavior. `buildOneDriveEmbedMarkerText()`/`buildOneDriveEmbedBlock()`/`parseOneDriveEmbedMarkers()` — an HTML-comment marker (`source`, `vault` path, `mtime`) that survives round-trip and rejects unsafe characters (control chars, `-->`) so a crafted path can't break the comment fence.
- **`src/services/oneDriveEmbedService.ts`** (new): `copyOneDriveFileIntoVault()` (25 MB cap, collision-safe naming via the existing `minutesUtils` vault-copy helpers — not reinvented), `findStaleOneDriveEmbeds()` (mtime comparison against the live source), `refreshOneDriveEmbed()` (re-copies bytes into the existing vault file via `vault.modifyBinary`).
- **`src/commands/oneDriveLinkCommands.ts`**: the insert flow now copies embeddable/vault-linkable files into `AI-Organiser/OneDrive Embeds/` and inserts the marker+embed block instead of a bare link (files over the cap, or unsupported types, still get the original link). New **`refresh-onedrive-embed`** command scans the active note's markers, stats each source, and — after one confirm modal naming exactly what changed — refreshes stale ones in a single `applyNoteEdit` `composite` write.
- **`src/ui/modals/OneDriveRefreshConfirmModal.ts`** (new): lists the files about to be refreshed before committing.
- **i18n**: `refreshOneDriveEmbed` command name + 10 new `oneDriveLink.*` notice/modal strings.
- **Command Picker**: `refresh-onedrive-embed` leaf under Refine (mutates an existing note).

### A real bug found and fixed during live verification
`fs.Stats.mtimeMs` can carry a fractional sub-millisecond component (observed live: `1784046442609.943`); the marker regex only matched whole digits, so a freshly-inserted embed's own marker silently failed to parse — making the refresh command report "no OneDrive embeds found" on a note that plainly had one. Fixed by rounding at the single choke point (`buildOneDriveEmbedMarkerText`) plus widening the parse regex defensively. Two regression tests added.

### Live verification
Two rounds of real-Obsidian testing via CDP + the native-dialog PowerShell helper (reused from the original feature): insert flow confirmed working end-to-end with a real PDF; the refresh flow initially looked broken (marker mtime never changed on disk) but root-caused to two compounding **test-harness** issues, not product bugs — a modal-accept race (checking for the "Review changes"/confirm modal before Obsidian had rendered it) and stale leftover leaves from earlier ad-hoc debugging. With disk-content polling and a guaranteed-fresh leaf, the refresh flow works correctly: stale embed detected → single confirm → bytes re-copied → marker mtime updated → editor and disk match. Also fixed a genuine double-confirmation UX bug found along the way: the refresh command's own confirm modal was stacking a second, redundant "Review changes" diff modal on top of itself — suppressed via `{review: false}` since the command already gates the same action.

### Verification
364 test files / 6538 unit tests green (+1 new file: `oneDriveEmbedService.test.ts`; extended `oneDriveLinkUtils`/`oneDriveLinkCommands`/`commandPicker`/`crossSurfaceTaxonomy`) · full-`tsconfig.build.json` type-check clean · `npm run lint` 0 errors · `node esbuild.config.mjs production` clean (verify-build gate + auto-deploy) · live-verified via real Obsidian (CDP + native file dialog automation).

### Next Steps
None outstanding. Shipped directly (not run through `/audit-code`+Gemini, unlike the base feature) given the extension's small surface and the live end-to-end verification already performed.

---

## 2026-07-14 — Insert OneDrive Link command (onedrive-link-insert ✅)

Cheap, no-auth way for OneDrive users to insert links to their local OneDrive files from the plugin: a new `Insert OneDrive link` command opens a modal with two independent paths — pick a local file (native OS dialog, defaulting to an auto-detected OneDrive-synced folder) or paste an existing share link (label + URL). Deliberately the "cheap" option discussed with the user (vs. a full Microsoft Graph API OAuth integration, out of scope — see `docs/completed/onedrive-link-insert.md` §8).

### Changes
- **`src/ui/utils/oneDriveLinkUtils.ts`** (new): `detectOneDriveFolders()` (scans the home directory + macOS `~/Library/CloudStorage` for OneDrive-named directories/symlinks, including NTFS junctions), `buildFileUrl()` (Windows drive-letter/UNC/POSIX → `file://` URI), `formatMarkdownLink()` (CommonMark-safe escaping, control-character stripping, angle-bracket wrapping).
- **`src/ui/utils/filePickers.ts`** (extended): `tryNativeFilePicker()` gained an optional `defaultPath`; new `isNativeFilePickerAvailable()` — checks the exact `@electron/remote` dependency the picker itself uses (not a proxy `electron`-module check), letting callers distinguish "genuinely unavailable" from "available but the dialog call failed."
- **`src/ui/modals/OneDriveLinkModal.ts`** (new): two independent sections (never a sequential "pick file → then choose type" flow — that would let a picked file's name silently pair with an unrelated pasted URL), a whole-modal `submitting` flag, a `disposed` guard for mid-flight external close.
- **`src/commands/oneDriveLinkCommands.ts`** (new): the command + the exported `runOneDriveLinkFlow` testable seam, built on the existing `applyNoteEdit`/`captureSnapshot` write seam (the command's two unbounded `await`s — the native dialog, then the modal — are exactly the async-gap pattern that seam exists for).
- **Feature registry**: `onedrive-link` (`stage: 'capture'`, `defaultOn: false` — opt-in via Settings → Features), one Command Picker leaf under Capture.
- **i18n**: `oneDriveLink` translation block (13 keys) + `insertOneDriveLink` command name.

### Process
Planned via `/plan`, audited via `/audit-plan` (3 GPT rounds + 2 Gemini rounds → Approved), implemented + audited via `/cycle --autonomous` (degenerate single-cluster path — plan was below the §11 clustering threshold). `/audit-code` ran all 6 rounds (the hard cap), fixing 10 real findings: async error boundaries around both modal callbacks, `new URL()`-based HTTPS scheme+host validation (a prefix-only regex let a degenerate `"https://"` through), control-character stripping in link display text, and — across rounds 3/5/6 — a picker-availability precheck that correctly checks `@electron/remote`'s `.dialog` (the exact thing `tryNativeFilePicker` dereferences) rather than a generic `electron`-module proxy check that could misclassify a genuine unavailability as an operational failure. Two MEDIUM findings (round 4 — "restrict pasted links to Microsoft domains," "restrict the local picker to the detected OneDrive folder") were dismissed via GPT rebuttal citing the plan's own §5 sustainability rationale: both would be the "over-engineered extreme" the plan explicitly rejected in favor of the cheap, unrestricted option. Every round also re-raised an identical hallucinated "duplicate `Translations` import" finding in `src/i18n/en.ts` — disproven each time via `grep -c` (exactly one import) + a clean `tsc -p tsconfig.json -noEmit`. The mandatory consolidated Gemini gate returned **APPROVE** ("Strong" architectural coherence, 0 new findings) and explicitly confirmed the recurring hallucination.

### Verification
364 test files / 6489 unit tests green (+50 new: `oneDriveLinkUtils`, `oneDriveLinkCommands`, extended `filePickers`/`commandPicker`) · full-`tsconfig.json` type-check clean · `node scripts/automated-tests.js` 45/45 · `npm run lint` 0 errors (272 pre-existing warnings, none newly introduced) · `node esbuild.config.mjs production` clean (verify-build gate + auto-deploy).

### Next Steps
None outstanding — feature is code-complete, tested, audited, and shipped. Ships `defaultOn: false`; users opt in via Settings → Features.

---

## 2026-07-14 — npm audit remediation Cluster D: local-ONNX embedding consent gate, live persona-verified (npm-audit-remediation ✅)

Closes the `@xenova/transformers`→`onnxruntime-web`→`protobufjs` critical-severity RCE-class chain's real user-facing surface: `LocalOnnxEmbeddingService` (the local/offline embedding fallback) is now consent-gated end-to-end, with a single construction choke point so the gate can't be bypassed by any caller. Completes `docs/plans/npm-audit-remediation.md` (Clusters A+B: xlsx CDN pin + xmldom override, already shipped; Cluster C: xmldom PPTX-path verification, already shipped `6a712b1`; this is Cluster D).

### Changes
- **Single choke point**: `resolveLocalOnnxEmbeddingService(settings, modelId?)` in `embeddingServiceFactory.ts` is now the ONLY place `LocalOnnxEmbeddingService` gets constructed — enforced at the type level (`NonLocalEmbeddingServiceConfig` excludes `'local-onnx'` from `createEmbeddingService()`'s provider union, so a bypass is a compile error, not just a runtime convention).
- **Consent state**: new `enableLocalOnnxEmbeddings` setting (default `false`), independent of `embeddingProvider` so revocation doesn't require switching providers. Migration grandfathers existing `embeddingProvider === 'local-onnx'` users as already-consented.
- **`LocalOnnxConsentModal`**: plain-language risk disclosure (names the critical-severity dependency issue, the trusted-but-not-risk-free download source, and that a cloud provider is the safer default) with explicit accept/decline — mirrors `DiarizationPrivacyModal`'s pattern.
- **`SemanticSearchSettingsSection`**: the provider dropdown and the independent toggle both route local-onnx selection through the consent modal; a persistent "not consented" banner (driven by the shared `classifyEmbeddingAvailability()` classifier, so it can never drift from the actual runtime resolution logic) offers one-click review-and-enable.
- **Closed a real consent bypass found during this work**: `FreeChatModeHandler.tryAutoBootstrapEmbeddings()` was constructing `LocalOnnxEmbeddingService` directly (`new LocalOnnxEmbeddingService()`), completely outside the gate — routed through `resolveLocalOnnxEmbeddingService()` like every other caller.
- **HuggingFace Hub model revision pin**: `localOnnxEmbeddingService.ts` pins `Xenova/all-MiniLM-L6-v2` to a specific commit SHA for supply-chain immutability.

### Live persona verification (real Obsidian, not just unit tests)
Wrote `scripts/persona-harness/persona-local-onnx-consent.mjs` and drove the actual settings UI end-to-end against the "Second Brain" vault: not-consented banner renders → toggle-on opens the modal → decline leaves consent off (banner persists) → accept persists consent (banner clears) → toggle-off revokes with no modal → the provider dropdown routes through the identical modal → declining from the dropdown path reverts the provider selection (no silent switch). All 11 assertions passed clean (0 P0/P1) after two real bugs in the *test harness itself* were found and fixed:
- Obsidian's Settings tab and the consent modal each render as **separate Electron popout windows**, and the modal specifically attaches to whichever window is currently Obsidian's "active window" — not a fixed page. A test that assumed one fixed page produced flaky false-negatives; fixed by scanning all open pages for the modal's marker classes after each action.
- Obsidian's `ToggleComponent` never sets the native `<input>` `checked` property — the real state indicator is an `is-enabled` class on the wrapping `.checkbox-container` label. A check against `input.checked` was silently wrong.
- Also caught and fixed a genuinely stale-settings artifact left in the live vault by manual debugging mid-session (`embeddingProvider` stuck on `'local-onnx'` after a test run instead of the user's real `openai` embedding key) — verified against `secretStorageService.hasSecret()` before restoring, rather than guessing.

### Obsidian community-review bot compliance (pre-ship gate)
Full `eslint` pass isolated to only-my-added lines (not the ~200 pre-existing `en.ts` sentence-case warnings scattered through untouched lines): fixed one genuine sentence-case violation (`localOnnxNotConsented` — "Settings → Semantic search" capitalized mid-sentence isn't in the rule's brand/acronym allowlist; reworded), one `@typescript-eslint/require-await` (removed `async` from `createEmbeddingService()` — no case actually awaits since local-onnx construction moved out to `resolveLocalOnnxEmbeddingService`), and the resulting `await-thenable` fallout at both call sites. Confirmed `src/main.ts`'s pre-existing `prefer-window-timers` findings (lines 987-988, 1248, 1253) sit outside every diff hunk this work touches — genuinely out of scope, left alone.

### Verification
361 test files / 6421 unit tests green · full-`tsconfig.json` type-check clean (incl. tests) · `node scripts/automated-tests.js` 45/45 · `npm run build` clean (setImmediate-polyfill-neutralised, no manifest.json literal, version-sync all agree) · live persona-test 11/11 pass, 0 P0/P1.

### Next Steps
None outstanding — plan fully implemented across all 4 clusters, audited, live-verified, and shipped.

---

## 2026-07-14 — Build gate + adapter conformance suite COMPLETE, all gates green (adapter-conformance-and-build-gate ✅)

Full autonomous clustered build (`/cycle --autonomous`) of a solo-scoped, MSc-evidence-dual-purpose plan surfaced via `/brainstorm --with-gemini` (OpenAI + Gemini independent review, then user-decided open questions): **Cluster A (B2 — build pipeline) → Cluster B (B1 — adapter conformance)**, each with its own GPT fix-gate, closed by the **consolidated Gemini gate over the union diff `3339f7d..6468cc4`**: APPROVE ("production-ready... Strong" architectural coherence, 0 residual findings).

### Changes
- **Cluster A — build pipeline gate** (`c1f9fd1`): restored `version-bump.mjs` (referenced by `package.json`'s `version` npm lifecycle script and documented in `AGENTS.md`, but absent from the repo — `npm run version` was silently broken) as a pure `computeVersionBump()` function + thin CLI wrapper; `scripts/verify-build.mjs` — a release-blocking gate checking the dead `setImmediate` `<script>` polyfill stays neutralised, the bundle carries zero `"manifest.json"` literals (Obsidian review-bot self-update false positive), and `package.json`/`manifest.json`/`versions.json` agree on the release version; `scripts/setImmediatePolyfillSignature.mjs` extracted as the single shared definition of the polyfill signature (imported by both the esbuild plugin and the new gate); the gate runs **inline inside `esbuild.config.mjs`'s production path**, before the local auto-deploy step (an ordering bug caught and fixed during Cluster A's own audit — an earlier draft chained it via a separate npm script AFTER deploy had already run); `docs/build-invariants.md` + a two-line cross-link with the existing `docs/obsidian-review-bot.md`.
- **Cluster B — adapter conformance suite** (`9769cb0`): deleted `SiliconflowAdapter` (a real class never wired into the main provider registry — dead code, confirmed via both external-model review); closed the `AdapterType → ALL_ADAPTERS` registry-drift gap with a compile-time exhaustiveness assertion (`Exclude<AdapterType, (typeof ALL_ADAPTERS)[number]>` must be `never`; the array converted to a literal tuple — verified load-bearing by temporarily removing an entry and confirming `tsc` fails, then restoring); `tests/adapterConformance.test.ts` — a registry-driven `describe.each(ALL_ADAPTERS)` Vitest suite asserting the shared `BaseAdapter` contract structurally (required methods present, `parseResponseContent()` never throws, declared multimodal/streaming capabilities produce the corresponding request shape — not just an overridden method that could be a no-op — via unique sentinel values); `docs/adapter-conformance-contract.md` with full `file:line` citations.
- **Close-out fix** (`6468cc4`): the full-project typecheck (`tsconfig.json`, which includes `tests/` — unlike `tsconfig.build.json`) caught two issues invisible to the source-only checks: a pre-existing, unrelated test (`tests/providerRegistry.test.ts`) calling `ALL_ADAPTERS.sort()` in place, no longer valid against the new readonly tuple (fixed: spread before sorting); no `allowJs` in the TS config, so importing the new `.mjs` scripts from `.ts` test files needed hand-written `.d.mts` declaration files (the extension TS resolves for `.mjs` imports).

### Gates
- Cluster A: R1 unscoped (SIGNIFICANT_ISSUES H4/M6/L2 — 6 findings were premature/false-positive, dismissed) → R2 properly-scoped-with-ledger (PASS H0/M2, both fixed: `checkVersionSync()` null-guard + broadened manifest-literal quote-style regex). 3 real bugs caught across rounds: `checkVersionSync()`'s `undefined===undefined` false-pass on empty JSON; `docs/build-invariants.md` overclaiming historical-preservation verification; the deploy-before-verify ordering bug.
- Cluster B: R1 (NEEDS_FIXES M7/L1 — 4 dismissed as false-positive/already-resolved/out-of-scope/pre-existing) → R2 with ledger (**PASS H0/M0/L0**). 4 real test-design gaps fixed: response-normalisation only checked `Array.isArray()` not value-survival/trimming; `hasOwnProperty` capability check too coupled to inheritance layout (fixed to reference-inequality against `BaseAdapter.prototype`); a fallback endpoint masking a missing registry entry; a hardcoded `length===16` assertion contradicting the suite's own "zero test-file edits" promise.
- Consolidated Gemini gate: **APPROVE**, 0 new findings, 0 wrongly dismissed, `gpt_false_positive_count: 8` (all correctly caught and dismissed by Claude across both clusters).
- Close-out: 357 test files / 6,370+ unit tests green · `tsc --noEmit` clean (both `tsconfig.build.json` and full `tsconfig.json`) · `npm run build:quick` succeeds with the new inline gate passing · `npm run lint` unchanged at 457 pre-existing problems (confirmed via `git stash` — none attributable to this work, out of scope).

### Decisions Made
- Plan-level decisions resolved via a second `/brainstorm --with-gemini` round on the plan's own open questions (both external models + Claude converged): delete `SiliconflowAdapter` (not register); add the `docs/build-invariants.md` ↔ `docs/obsidian-review-bot.md` cross-link; keep the `version-bump.mjs` restoration in scope (genuine dependency of `checkVersionSync()`) but defer its own unit tests (`tests/versionBump.test.ts`) to a manual scratch-check + dated TODO, trading a ~30min budget overrun back down to the original 3-4hr estimate.
- One Gemini-approved design point was itself superseded by evidence surfaced during implementation, not audit: the plan's response-normalisation test (per Gemini final-gate G1) assumed testing `parseResponse()` per-adapter inside the registry loop was safe; actually running a generic fixture against all 16 showed 12 of 16 parse their own provider-specific response envelope shape, so the test was reverted to a single representative case (`openai`) — recorded in both the plan and the contract doc rather than silently reverted.
- 4 out-of-scope/pre-existing findings dismissed with rationale rather than fixed: the full canonical-registry-rewrite (already resolved as disproportionate in the plan's own audit round 1), synchronous fs I/O in the new build scripts (matches the existing `scripts/verify-*.mjs` convention for one-shot Node CLI tools), manual provider-model lifecycle management (pre-existing, already self-disclosed via an `AUDIT-ON-RELEASE` comment).

### Next Steps
- None outstanding — plan fully implemented, audited, and shipped. `docs/plans/adapter-conformance-and-build-gate.md` marked Complete.

---

## 2026-06-11 — Azure audio adapters COMPLETE: Azure AI Speech (in-region) + gpt-audio (private) shipped, all gates green (azure-audio-adapters ✅)

Full autonomous clustered build (`/cycle --autonomous`) of the pre-approved plan: **Cluster A (foundation) → B (Azure Speech STT+TTS) → C (gpt-audio) → D (UI)**, each with a GPT fix-gate, closed by the **consolidated Gemini gate over the union diff `e5534b7..4712308` (45 files): R1 CONCERNS (1 disproven finding) → R2 APPROVE**.

### Changes
- **Cluster A — foundation** (`94e895d`+`d2367d9`): `azure-speech` as a first-class `AzureSurface` (the in-region compliance boundary modelled as a surface, D1); `azureSpeech*` settings (region/endpoint/voice/maxSpeakers/`azureSpeechRequired` strict flag) + migration (#18 byte-identical when unset); `PLUGIN_SECRET_IDS.AZURE_SPEECH` + `resolveAzureSpeechCredential` (dedicated secret → shared Foundry key, never a personal key); **`AudioProviderPolicy.assertAllowed`** — the single call-time compliance guard (D5/D8) with a provider/op matrix + unknown-id fail-closed; host-anchored `Result` Speech endpoint builders (`:transcribe` custom domain, regional TTS host, voices/list); strict-aware `resolveAzureCapability` (strict ON → azure-speech ONLY, fail-closed; strict OFF → speech-once-configured else legacy with disclosure).
- **Cluster B — Azure Speech path** (`6b7eb0a`+`d75b9ab`+`06cd74a`): diarization seam change (H3 — positional `apiKey` REMOVED; providers resolve own creds; typed `cost {kind,usd?,basis?}` replaces `actualCostUsd`); `azureSpeechDiarizationAdapter` (Fast Transcription multipart with the **inline `application/json` definition part** — the live-verified §A gotcha; BCP-47 locale normalization; 200 MB single-call cap, chunking deferred §8 per G4); plain `azure-speech` STT in `audioTranscriptionService` (shared `fastTranscribeRequest`, `buildAzureSpeechKey` pacer bucket); policy-driven coordinator provider selection (Azure mode → in-region speech first; strict never falls back to BYO); `ssmlBuilder` (XML-escape untrusted notes + voice grammar incl. dialect subtags + control-chars stripped pre-validation) + `voiceCatalogService` + `cognitiveSpeechTtsEngine` (SSML → raw 24 kHz PCM); narration + newsletter podcast route by resolved surface.
- **Cluster C — gpt-audio private path** (`0853ef6`+`614f0ff`): `gptAudioTtsEngine` (Chat Completions audio-out `pcm16`; newest `gpt-audio-*` from the live catalog with segment-wise version sort — latest-sentinel rule); `getGptAudioApiKey` (OpenAI-direct chain, never Azure); bounded STT (wav/mp3 only, ~5-min caps per G1/G2; ineligible clips fall back to Whisper with the same key + explicit warning; NO timestamps per D7); `PROVIDER_PRODUCES_TIMESTAMPS` capability map (R2-M4); policy gate at key resolution (a stale gpt-audio id under Azure-BYO can never produce OpenAI-direct egress).
- **Cluster D — UI wiring** (`5a47fce`): Azure AI Speech settings subsection (region/endpoint/key→SecretStorage/catalog-backed voice picker with M2 states/maxSpeakers/strict toggle/diarization provider dropdown + the DP-1 Global-Standard disclosure while unconfigured); narration provider dropdown (Gemini / OpenAI GPT audio — non-Azure only); transcription provider += gpt-audio; **provider-aware diarization copy** (rC H3 — Deepgram cost preview + third-party disclosure stay Deepgram-only; azure-speech shows the own-resource billing note and skips the disclosure).

### Gates
- Per-cluster GPT audits: A R1(15H/19M/3L)→R2 · B rB(22H/12M/2L)→rBv · C rC(5H/4M/7L) — all post-triage valid-in-scope H=0 M=0; 17 real findings fixed (policy op-matrix, voice grammar, SSML normalize-before-validate, STT policy gate, narration policy ordering, parse hardening, stat preflight, version sort…). The duplicate-`Translations`-import false positive recurred in 3 rounds and was disproven each time.
- Consolidated Gemini gate: R1 CONCERNS (G1 claimed `AZURE_SPEECH_MAX_FILE_BYTES` undefined — disproven: defined mid-file; hoisted for readability, `4712308`) → **R2 APPROVE** (0 new, 0 wrongly dismissed).
- Close-out: 6,240 unit tests green · test:auto 45/45 · build:quick clean · bundle `createElement("script")` = 0.

### Decisions Made
- Plan path deviations (documented): deepgram tests live at `tests/diarization/`; the transcription provider dropdown lives in `SpecialistProvidersSettingsSection` (post-plan refactor, R2-M3); seam-consumer ripple files added to Cluster B scope (TranscribeOnlyModal, newsletterService, contentExtractionService, azureRequestPacer, transcriptNoteService).
- G4 sanctioned fallback taken: Azure-Speech STT is single-call v1 (shared 200 MB cap); chunked Azure diarization + cross-chunk speaker reconciliation deferred (§8) — M3 chunk-local disclosure therefore N/A.
- 15 pre-existing debt entries captured in `.audit/tech-debt.json` (settings god-object, i18n monolith, plaintext-key transients, legacy endpoint anchoring, `resolveSpecialistProvider` mainCloudKey flag).

### Next Steps
- Live smoke (manual, dev key) per plan §B against a real Speech resource: voices/list, TTS synth, Fast Transcription diarization, narration end-to-end in Azure mode.
- Deferred §8: batch synthesis, chunked Azure diarization, `gpt-4o-transcribe-diarize` fallback, MAI-Voice premium voices.

---

## 2026-06-10 — Visual search COMPLETE: Clusters C+D shipped, all gates green (azure-capability-completion-v2 ✅)

Resumed the autonomous clustered build at the Phase-5-core checkpoint (`0fc88fb`) and ran it to plan completion: **Phase 5 wiring → Phase 6 visual index lane → Cluster C audit (converged + Gemini APPROVE) → Phase 7 vision synthesis → consolidated Gemini final gate APPROVE** over the A–D union diff (`0d883aa..6686e43`, 95 files, 0 findings).

### Changes
- **Phase 5 wiring** (`1ac5d77`): `visual-embeddings` Azure capability (DEDICATED `byoConfigKind:'visual-embedding'` — consent-isolated from the text lane, G2), Foundry `/models/{images/,}embeddings` endpoint builders, **per-backend serializer** in `cohereV4VisualEmbeddingService` (the live Azure Foundry API uses the inference shape, NOT Cohere's v2 — documented deviation from plan C2, probe-verified), CA2 probe semantics (`supported`/`unsupported`/`needs-retry` — transient never cached), `visualBackendResolver` (the DP-2 selector SSOT: azure-if-probe-green → BYO Cohere → unavailable-with-reason), settings (probe cache, dim, consent toggles C5/C18, page cap, native RPM) + migration, `visual-search` feature (find, requires semantic-search, default OFF) + `SECTION_HOSTED_FEATURES` SSOT (C17 — consent panel hosted UNGATED inside the semantic-search section), `VisualSearchSettingsSection` naming all 3 transmissions (C18).
- **Phase 6 visual lane** (`81fb449`): `GenericEmbeddingQueue<TTask>` (D3 — text wrapper byte-parity pinned by pre-existing tests), `pdfHandlePool` (CA1 ref-count + 8s TTL, (path,mtime)-keyed), `visualIndexRepository` (second Voy lane; C19 PRE-topK scoped search via registry-eligible hosts → exact cosine; C8 identity sidecar → needsRebuild blocks writes+search; C14 whole-namespace deleteAll; injectable `VisualStorePort` for tests), `visualIndexService` (AttachmentConsumer C12/C16; host-note lifecycle C24 delete/rename/modify-reconcile; C23 backfill; C9 fingerprint gating; C25 pointer-only enqueue), `visualEmbedBackend` (lazy render-in-batch; Azure → per-deployment pacer bucket, native → own dual-gate pacer; dedicated visual cooldown), coordinator `unregister` (CA3), main.ts lazy init + on-enable-without-reload + teardown purge.
- **Cluster C audit** (`ba19881`): 3 GPT rounds + 2 deliberations → **CONVERGED H0/M0/qf0** + per-cluster **Gemini APPROVE**. 16 real fixes (embeds-only PDF discovery — plain `[[links]]` no longer transmit page images; rename/persist liveness guards; transient 408/429; fail-closed corrupt sidecars; Foundry index-set validation; budget-poisoning cache invalidation; indexer Result-wrap; ref dedupe; chunk work bound; consumer snapshot; deferred-queue race test). 7 debt entries captured (Cluster-A-subsystem hardening). The duplicate-import false positive was disproven a third time and suppressed.
- **Phase 7 / Cluster D** (`6686e43`): `visualRetrievalService` (C1 query-side embedding, graceful `ok([])` on every unavailability), `ragContextMerger` (C4 evidence-identity dedup — testing caught text chunks need `chunkIndex` in the id; per-host/per-attachment/global budgets), `ragPayloadBuilder` (C5 image consent + C18 page-text consent + capability + count/byte budgets IN CODE, deterministic degrade-to-text, deferred renderRef materialised at build), `ragService` optional collaborator (absent ⇒ byte-identical text RAG), VaultModeHandler wiring.

### Files Affected (key)
- `src/services/visualEmbedding/{types,cohereV4VisualEmbeddingService,azureCohereV4ImageProbe,visualBackendResolver,visualEmbedBackend,visualIndexRepository,visualIndexService,visualRetrievalService}.ts`
- `src/services/pdf/{pdfPageRenderer,pdfHandlePool}.ts`, `src/services/vector/{embeddingQueue,attachmentTextIndexer,attachmentFingerprint}.ts`
- `src/services/{ragService,ragContextMerger,ragPayloadBuilder}.ts`, `src/services/azure/{azureCapabilities,resolveAzureCapability,endpointResolver}.ts`
- `src/main.ts`, `src/core/{features,settings}.ts`, `src/ui/settings/VisualSearchSettingsSection.ts`, `src/ui/chat/{ChatModeHandler,VaultModeHandler}.ts`
- 14 new/extended test suites (~250 new tests) → **6110 vitest + 45 auto, tsc strict, bundle clean (0 `createElement("script")`)**

### Decisions Made
- Azure Foundry serves image embeddings via the **inference API shape** (`{model, input:[{image}]}` → `{data:[{index,embedding}]}`, one image/request) — the embedder branches its serializer per backend; the DP-2 probe contract-verifies whichever shape ships.
- Visual lane indexes **embeds only** (`![[deck.pdf]]`), not resolved links — the consent/cost surface matches C18/C24's language.
- C8 rebuild = wipe + re-derive via backfill (atomic temp-swap is meaningless for an hours-long paced re-embed; index fully re-derivable) — documented deviation.
- `SECTION_HOSTED_FEATURES` SSOT lets the consent panel render ungated (C17) while keeping the feature-completeness CI invariant honest.

### Next Steps
- None for this plan — complete. Debt ledger holds 10 entries (Cluster-A-subsystem hardening: AbortSignal propagation, dim-mismatch rebuild surfacing, threshold full-hash, link normalization) for a future pass.

---

## 2026-06-08 — Gemini TTS auto-latest (no more pinned TTS model) + alias confirmation

The Gemini **TTS** model was the last pinned-version holdout (`gemini-3.1-flash-tts-preview`) — Google ships **no `*-tts-latest` server alias**, so it couldn't ride the chat `latest-*` mechanism (which excludes TTS variants). Now resolved the way the old code comment specced as "future work":
- **`pickNewestGeminiTts(ids, tier)`** (`modelCapabilities.ts`) — the TTS-only inverse of `pickNewestGemini` (ranks `isTts` models locally). **`resolveLatestModel`** gains `latest-flash-tts` / `latest-pro-tts` tiers.
- **`resolveGeminiTtsModel()`** (`ttsProviderRegistry.ts`) — live `/models` catalog → known TTS previews → pinned default. A future `gemini-3.5-flash-tts` is auto-picked from the live catalog, **no manual bump**.
- Wired into BOTH TTS consumers: the narration factory + the newsletter podcast engine. The narration **cache fingerprint** + newsletter fingerprint use the SAME resolved model (`getEffectiveModelId`), so a model rotation invalidates the cache (no stale audio). Offline/no-key → byte-identical to the old pinned default (no spurious invalidation for existing users).
- **Chat/Flash/Pro auto-latest was already correct**: the Google `-latest` aliases (`gemini-pro-latest`, `gemini-flash-latest`, `gemini-flash-lite-latest`) are already in `modelRegistry`, and `resolveLatestModel` prefers them → Google serves 3.5 server-side. The live `/models` fetch surfaces concrete current models in the dropdown. (Didn't invent concrete `gemini-3.5-*` chat IDs — the aliases + live fetch are the authoritative current-model source.)

Tests: `modelCapabilities.test.ts` (+TTS picker + TTS-tier routing), `ttsProviderRegistry.test.ts` (new — fallback + getEffectiveModelId). Verify: tsc clean · full vitest 5949 · test:auto 45/45.

---

## 2026-06-08 — Mid-conversation web-search in slides/storyline (`/search`)

Sources used to resolve ONCE at deck creation; now the user can pull fresh web research while iterating. `/search <query>` (aliases `/research`, `/web`) is intercepted in the presentation chat loop:
- **`src/services/chat/searchCommand.ts`** — pure `parseSearchCommand()` (word-boundary match, colon-or-space separator, ≥2-char query; null for normal turns).
- **`PresentationModeHandler.tryHandleSearchCommand(r)`** — gated to when a storyline OR deck exists; resolves via the existing stateless `PresentationSourceService.resolve([{kind:'web-search', ref: query}])` (same configured/consented web-search the create panel uses, NO panel-state pollution). **Storyline phase** → builds evidence spans (budget-bounded) and appends to `pendingStoryline.catalog`, so the next revise re-grounds with them. **Deck phase** → accumulates in `midConversationSources`, injected into the next `refineDeckIr` as `<reference_material>`.
- Wired at `runGenerate` (storyline/creation) + `runRefine` (deck) tops; `refineDeckIr`/`buildIrRefinePrompt` extended with optional `extraSources` (omitted = byte-identical prompt). Cleared in `onClear`.
- i18n: `slideSearching` / `slideSearchUnavailable` / `slideSearchNoResults` / `slideSearchAddedStoryline` / `slideSearchAddedDeck`; the storyline-ready message now advertises `/search`.

Tests: `tests/searchCommand.test.ts` (7), `tests/irPrompts.test.ts` (+2 reference-material). Verify: tsc clean · full vitest 5941 · test:auto 45/45.

---

## 2026-06-08 — Refine/polish token-scaling parity + brand-audit/web-search/log checks

Follow-up checks after the generation-path token fixes:
- **Polish/refine had the SAME large-deck truncation bug** (the user's instinct): `refineDeckIr` (whole-deck polish + regular chat refine) set NO `maxTokens` and regenerates the full deck → a large deck truncated on refine ("no JSON found"). `refineDeckIrSelective` (per-slide) likewise didn't scale the output budget (an "All slides" selection on a big deck would truncate). Both now scale via `storyboardMaxTokens(...)` — whole-deck by `currentDeck.slides.length`, selective by `selections.length` — and the model-aware clamp (cloudService/local) applies automatically.
- **Brand audit is SAFE** — `runBrandAudit` returns an `AuditResult` (violations list), not a regenerated deck, so no large-JSON truncation risk. No change needed.
- **Web-search mid-conversation is NOT wired** (answer to the user's question): sources (notes/web-search/folders) resolve ONCE at creation via `resolveForSubmit`; the storyline-revise (`reviseStoryboard` uses the existing `pending.catalog`) and deck-refine (`refineDeckIr` uses the current deck + text) paths don't re-resolve. Adding it would be a feature (re-expose the source picker / a `/search` affordance in the chat loop → resolve → append to catalog). Not a bug.
- **Config-folder log** reworded from "already exists or could not be created" → "already exists — skipping creation" (it's a benign `console.debug` in a safe-to-ignore catch; the old wording read as an error).

Verify: tsc clean · full vitest 5932 · test:auto 45/45 · deployed.

---

## 2026-06-08 — /audit-code pass on the session's slide-quality work (GPT R1 + Gemini gate → APPROVE)

GPT R1 (30 findings, mostly diff-blind false positives + pre-existing systemic debt) + Gemini final gate. **2 in-scope fixes from R1** + **3 from the Gemini gate** (Gemini caught a real HIGH regression my triage had wrongly dismissed):
- **H1 (R1 → fixed)**: the DIRECT `generateDeckIr` path set no `maxTokens` + didn't cap slide count — my session's fix was asymmetric (storyline path only). Now `generateDeckIr` scales `maxTokens` via the shared `storyboardMaxTokens` + the handler caps `targetLength`.
- **M4 (R1 → fixed)**: `MAX_SLIDES` is now an exported SSOT (was mirrored as `STORYBOARD_SCHEMA_MAX_SLIDES`).
- **G1/H1 (Gemini → fixed, the important one)**: raising `openai` to 65536 (GPT-5.x) + scaling + no-OpenAI-clamp meant a **`gpt-4o` user (16384) requesting a large deck would HTTP 400** (and `local`'s 8192 floor 400s a 4096 model). New **`getModelOutputLimit(provider, model)`** (per-model floor: gpt-4o/gpt-4-turbo/gpt-3.5 → 16384) is the SSOT for the clamp + `maxStoryboardSlides(provider, model)`. The clamp now runs on EVERY path — Claude, OpenAI **non-reasoning** (reasoning left unclamped), and `localService` (4096) — and the UI caps gpt-4o at ~9 / gpt-5.x at 40 so a deck can't be sized past what the model accepts.
- **G2 (Gemini → fixed)**: `boundedText` re-balances `**`/`` ` `` markers cut mid-pair so a dangling opener can't bleed formatting into the slide.

Everything else (god-object, i18n monolith, advisory grounding, lock-recovery, brand-audit DOM, queue memory/contract, prompt budgeting) = pre-existing systemic debt, out-of-scope, covered by prior audits' deferred list. Gemini verdict: **APPROVE** (0 new, 0 wrongly-dismissed). Verify: tsc clean · full vitest 5931 · test:auto 45/45 · deployed.

---

## 2026-06-08 — Systematic visual `.catch()` finisher + provider-aware slide cap + UI advisory

### Changes
- **Visual `.catch()` finisher (ends the whack-a-mole)**: any `visual_data` too malformed to render (a `line` with <2 points, a `harvey` with >8 columns, a missing required field) now DEGRADES to a prose `bullets` visual — the slide keeps its `action_title` + `core_message`, just loses the chart — instead of hard-failing the whole storyboard. `suggested_visual` RECONCILES to the actual `visual_data.type` (the rejecting `refine` is gone). No schema constraint the LLM occasionally violates can kill generation anymore; the only `err` path left is a STRUCTURAL break (a slide missing `id`/`role`).
- **Provider-aware slide cap**: `maxStoryboardSlides(provider) = clamp((maxOutputTokens − 3000) / 1400, 3, 40)` — the whole storyboard is ONE JSON response, so the max deck size is set by the provider's output budget. azure-claude/claude (64k) → 40; OpenAI (16k) → ~9; low-output → floored at 3. The handler caps `targetLength` at this (defensive, logs when it clamps) so an over-large config can never silently truncate.
- **UI advisory**: the create panel's slide-count input now clamps to the provider cap and shows "This model fits up to {n} slides per deck." (`slideCreateLengthProviderCap`).
- **Provider output limits → 2026 flagships (all cloud clears ≥35 slides)**: `PROVIDER_LIMITS.maxOutputTokens` updated to current flagship ceilings — openai/azure-openai 16384→65536 (GPT-5.x), gemini→65536 (3.x Pro), groq/deepseek 8192→65536, openrouter 16384→65536; claude/azure-claude stay 64000. So every cloud provider reaches the 40-slide cap; `local` stays 4096 (an arbitrary local model's ceiling is unknowable — over-setting would 400 even a modest deck). Safe to raise: the only readers are the storyboard clamp (`Math.min`), `maxStoryboardSlides`, and `getTranslationChunkChars` (already capped at 32000).
- **Scaling factor is model-independent by design**: the 1400-tokens/slide factor is the per-slide *content* budget (schema-bounded — same for Opus/Sonnet/any model). What varies by model is the output *ceiling*, handled by `getProviderLimits` (the cap + the cloudService clamp) — so it works for ALL providers, not just Claude.

### Files Affected
- `src/services/presentationIr/consultantStoryboard.ts` — `visual_data: visualDataSchema.catch({type:'bullets'})` + suggested_visual reconcile (removed the rejecting refine)
- `src/services/presentationIr/storyboardService.ts` — `maxStoryboardSlides()` + shared token constants
- `src/services/tokenLimits.ts` — gemini 8192 → 65536
- `src/ui/chat/PresentationModeHandler.ts` — cap `targetLength` at the provider slide max
- `src/ui/chat/presentation/CreatePanel.ts` — provider-aware input max + advisory hint
- `src/i18n/{en,types}.ts` — `slideCreateLengthProviderCap`; `styles.css` — `.ai-organiser-pres-create-hint`
- Tests: `tests/consultantStoryboard.test.ts` (+3 degrade, reconcile/struct-err updated), `tests/storyboardRetry.test.ts` (+1 provider cap)

### Verify
- tsc clean · full vitest green (5930) · test:auto 45/45 · build:quick deployed to vault + mobile.

---

## 2026-06-08 — Large-deck support: scale storyboard output-token budget with slide count

### Changes
- **The actual large-deck (20–40 slide) bottleneck**: storyboard generation requested a FIXED `8192` output tokens (`targetLength`/slide-count was passed in but never used for the budget). A 20–30 slide storyboard is one ~22–45k-token JSON response → it overflowed 8192 → the JSON truncated → `no JSON object found` → hard fail. azure-claude's `maxOutputTokens` is 64k, so the model could hold it — we just weren't asking. Fix: `storyboardMaxTokens(targetLength) = max(8192, 3000 + slides×1400)` (≈45k at 30 slides, ≈59k at the 40-slide max), threaded through `StoryboardCallOpts.maxTokens`. This is the user's "total cap = per-slide × slides" intuition applied to the **output-token budget** (the per-field *char* caps stay per-slide/scale-invariant — each slide is independent).
- **Provider-max clamp (Claude path only)**: `buildClaudeSummarizeBody` clamps `maxTokens` to `getProviderLimits(provider).maxOutputTokens` so a generous storyboard budget can't exceed the model limit and 400. NOT applied to the OpenAI path — reasoning models' `max_completion_tokens` covers reasoning + output and legitimately exceeds the output limit (would break a `gpt-5` 24k override).

### Files Affected
- `src/services/presentationIr/storyboardService.ts` — `storyboardMaxTokens()` + `StoryboardCallOpts.maxTokens` (scaled by `targetLength`)
- `src/services/cloudService.ts` — Claude-path `maxTokens` clamp to provider max (`getProviderLimits`)
- Tests: `tests/storyboardRetry.test.ts` (+1 slide-count scaling)

### Verify
- tsc clean · full vitest green (5928) · test:auto 45/45 · build:quick deployed to vault + mobile.

---

## 2026-06-08 — Storyboard ragged-visual hard-fail → coerce + action-title-fits-slide coupling

### Changes
- **Second storyboard hard-fail (same class as core_message)**: after the length fix shipped, a ragged visual surfaced — `slides.N.visual_data.rows.M: harvey row M has 3 ratings but 4 columns` HARD-FAILED the whole storyboard, and every repair reproduced the identical mismatch (the LLM couldn't self-correct it). The schema's rejecting `superRefine` (table/harvey row-vs-column count) is replaced by a **coercing `.transform`**: the column header is authoritative — short rows pad (em-dash cell / 0 rating), long rows truncate. The downstream translator already pads ragged rows, so this just stops a fixable mismatch from killing generation. Same principle as the core_message truncation: degrade one field gracefully, never hard-fail the deck.
- **Storyline ↔ slide-design coupling** (per-slide-capacity principle): the storyline budget should reflect what a slide can legibly hold (the renderer already caps per-slide *physically* — fixed canvas, font autofit + min-font floor, height clamp, table-row truncation). First step: the prompt now constrains `action_title` to ONE punchy line (≤ ~16 words) so the title fits a slide's title area and the supporting detail lives in `core_message` — addressing the "H1 runs to ~30 words at 80px / wall of text" the quality scan flagged at the source rather than relying on the renderer to shrink it.

### Files Affected
- `src/services/presentationIr/consultantStoryboard.ts` — ragged table/harvey rows → coercing `.transform` (was a rejecting `superRefine`)
- `src/services/presentationIr/storyboardPrompts.ts` — `action_title` one-line-fits-the-title-area constraint
- Tests: `tests/consultantStoryboard.test.ts` (3 coercion tests, replacing the 2 rejection assertions)

### Verify
- tsc clean · full vitest green · test:auto 45/45 · build:quick deployed to vault + mobile.

---

## 2026-06-08 — Live-bug fixes: storyboard core_message length hard-fail + embedding-queue init race

### Changes
- **Storyboard generation blocker** (root cause from live Verbose logs): the schema's `text = z.string().min(1).max(800)` HARD-FAILED the whole storyboard when any field exceeded 800 chars — and consultant `core_message`s routinely run long, with every repair re-emitting an equally long one (`slides.N.core_message: Too big: expected string to have <=800 characters`). The "no JSON object found" reports were the same family (a structurally-truncated variant). Fix: bounded strings now **TRUNCATE at a word boundary (with an ellipsis) instead of rejecting** (`boundedText()` transform), `core_message`/`thesis` get a larger `prose` budget (`MAX_PROSE = 1500`), and the prompt asks for a tight 2–3 sentence `core_message`. A single over-long field can no longer kill generation. (The Azure calls were succeeding the whole time — valid JSON, `out≈1900` tokens well under budget — the failure was our own schema.)
- **Embedding-queue init race**: on plugin load a vault re-index enqueues chunks BEFORE the async embedding service finishes initializing, and `drainOnce` dropped all pending chunks on the first null (`failing 194 pending chunks — no embedding service`). Fix: a bounded retry (`MAX_NULL_SERVICE_WAITS = 8 × NULL_SERVICE_RETRY_MS = 1500ms`, ~12s window) waits for the service to appear, only failing if it's genuinely absent (no key + no ONNX fallback). The counter resets once the service appears.

### Files Affected
- `src/services/presentationIr/consultantStoryboard.ts` — `boundedText()` truncating transform, `prose`/`MAX_PROSE`, `core_message`/`thesis` → `prose`
- `src/services/presentationIr/storyboardPrompts.ts` — concise-core_message hint
- `src/services/vector/embeddingQueue.ts` — bounded null-service retry (init-race tolerance)
- Tests: `tests/consultantStoryboard.test.ts` (+3 truncation), `tests/embeddingQueue.test.ts` (+2 init-race)

### Verify
- tsc clean · full vitest green · test:auto 45/45 · build:quick deployed to vault + mobile.

---

## 2026-06-08 — Storyboard retry hardening + /audit-code pass (GPT + Gemini ×3) on the deferred-materialization work

### Changes
- **Storyboard non-JSON retry hardening** (`storyboardService.runStoryboardLLM`): Azure Claude intermittently returns a 200 with non-JSON/empty content for the structured-JSON storyboard prompt (live: 1 of 2 cold runs failed through both the generator AND the single repair). Retry is now `MAX_STORYBOARD_ATTEMPTS = 3`, distinguishing an EMPTY 200 (retry the base prompt fresh) from a non-empty UNPARSEABLE one (feed it to a repair prompt). A `!res.success` failure is **terminal** (cloudService/`postWithRetry` already did 429/5xx backoff — re-firing would only hammer a struggling provider).
- **/audit-code pass** (GPT-5 R1 + Gemini 3.1 Pro final gate ×3 rounds, **converged**, every round 0 wrongly-dismissed / 0 over-engineering). **8 in-scope findings fixed**: M11 (saved-note `vault.modify` sync wrapped so it can't mis-report a revise as a generation failure), H5 (`validateStoryboard()` guard in `buildDeckFromStoryboard` for restored/persisted storyboards), H8 + G1 (Result-boundary `try/catch` on ALL pipeline stages incl. the sync exports), G3 (the terminal-`!res.success` retry rule above), **G2-2 (`stripZeroWidthDeep()` at the storyboard parse boundary** — the prompt-builder's `<`→`<ZWSP` defang can no longer accumulate into the stored storyboard / rendered deck across revision cycles), M1 (stale doc). The ~24 remaining findings were pre-existing/out-of-scope (widened by `--base e1854c6`) or invalid (zod-is-a-dep, advisory-grounding-by-design, a score-clamp misread).
- **E2E re-verified live (CDP)** on the audited build: 0 P0 / 5 PASS — no `.md` during generation, two review CTAs, no stale "Drafting storyline…" label, transcript visible in review, "Build slides from this storyline" builds, one provenance `.md` on build.

### Files Affected
- `src/services/presentationIr/storyboardService.ts` — 3-attempt retry, terminal-on-failure
- `src/services/chat/consultantStoryboardPipeline.ts` — Result-boundary try/catch (async + sync), `validateStoryboard` guard, doc
- `src/services/presentationIr/consultantStoryboard.ts` — `validateStoryboard` + `stripZeroWidthDeep` at parse/restore boundaries
- `src/ui/chat/PresentationModeHandler.ts` — M11 saved-note sync wrapped
- Tests: `tests/storyboardRetry.test.ts` (new, 6), `tests/consultantStoryboard.test.ts` (+ZWSP/validate, 4), `tests/consultantStoryboardPipeline.test.ts` (+H5 guard)

### Verify
- tsc clean · full vitest green · test:auto 45/45 · audit converged (summary in gitignored `docs/plans/storyline-deferred-materialization-audit-summary.md`) · build:quick deployed · live CDP E2E 5/5.

---

## 2026-06-08 — Storyline deferred materialization + build-phrase / stale-label / cramped-transcript fixes

### Changes
- **Deferred `.md` materialization** ([docs/plans/storyline-deferred-materialization.md](docs/plans/storyline-deferred-materialization.md)): the consultant storyline now lives IN MEMORY (conversation state) during review — `runConsultantStage` no longer writes a `.md` eagerly. `pendingStoryline` changed from `{ notePath }` to `{ catalog, storyboard, storylineMarkdown, deckName, savedNotePath? }`. A `.md` is written ONLY on an explicit choice: **Save storyline** (`handleSaveStorylineNote` → write once, then `vault.modify` in place) or **Create deck** (`buildPendingStoryboard` → `buildDeckFromStoryboard` in-memory + a provenance `.md` copy). Build no longer depends on a file path (can't break if the note is moved/deleted). `getActionDescriptors` now returns TWO review CTAs.
- **Crash-safety moved to the snapshot**: `getSerializableState` serializes a pending storyline (`{ storyboard, catalog, deckName, savedNotePath }`) when there's no deck; `restoreState` validates + restores it (re-derives the markdown via `storyboardToMarkdown`). The storyline chat message is restored via normal history. Added `validateStoryboard()` to `consultantStoryboard.ts`.
- **Build-phrase matcher** (`looksLikeBuildCommand`): loosened from end-anchored to leading-verb + slides/deck/presentation noun with trailing words allowed — so the instructed phrase "Build slides from this storyline" now BUILDS (was treated as a revision). `make slide 3 a 2x2` / `create a 2x2 deck` still revise.
- **Stale "Drafting storyline…" label**: new `storyline-review` phase (no thinking spinner; side-panel status "Storyline ready — …") set on the review-gate + revise early-returns, so the label no longer lingers after the draft completes.
- **Cramped storyline transcript**: a `reviewingStoryline` layout flag + `ai-organiser-pres-reviewing` marker override the create-mode `display:none` collapse, so the posted storyline is visible + scrollable during review (was hidden entirely pre-deck).
- **onClear leak**: `onClear` now nulls `pendingStoryline` (a pending storyline used to survive Clear/Discard, stranding the review CTAs/gate).

### Files Affected
- `src/ui/chat/PresentationModeHandler.ts` — pendingStoryline type, runConsultantStage (no eager write), handlePendingStoryline (in-memory build/revise), saveStorylineNote, handleSaveStorylineNote, buildPendingStoryboard, commitBuiltDeck extraction, getActionDescriptors (2 CTAs), getSerializableState/restoreState pending support, getLayoutState reviewingStoryline, onClear leak fix, storyline-review phase
- `src/services/chat/consultantStoryboardPipeline.ts` — `looksLikeBuildCommand` regex; `src/services/presentationIr/consultantStoryboard.ts` — `validateStoryboard`
- `src/services/chat/presentationTypes.ts` — `storyline-review` phase; `src/ui/controllers/PresentationLayoutController.ts` + `src/ui/modals/UnifiedChatModal.ts` + `styles.css` — reviewing marker; `src/i18n/{en,types}.ts` — 4 keys
- Tests: `tests/presentationModeHandler.deferredStoryline.test.ts` (new, 7) + `tests/consultantStoryboardPipeline.test.ts` (build-phrase cases)

### Verify
- tsc clean · full vitest green · test:auto 45/45 (i18n parity) · build:quick clean · deployed. Pre-existing popout-timer lint advisories only (no new). Live harness re-verification pending (the `persona-consultant-slides.mjs` harness needs adapting to the deferred flow — it asserts an eager note).

---

## 2026-06-08 — Slides workspace: run-lock recovery + Clear/Discard repaint + storyboard content-bleed fix

### Changes
- **Run-lock leak (root cause of the "dead toolbar")**: `PresentationModeHandler.cancelActiveOperation()` called only `run.abort()`, which signals the AbortController but leaves `locked=true` — only an op's own `finally → run.end()` clears it. A wedged run (an op whose finally never ran) therefore stayed locked forever, disabling EVERY deck action (`hasDeck && !locked` → Discard/Polish/Export/Save) and leaving Clear/Discard unable to recover. Fix: `cancelActiveOperation` now calls `run.end()` after `run.abort()` (idempotent; only fires its release listener when a lock was actually held) so user-initiated teardown ALWAYS unlocks.
- **Clear/Discard repaint**: `handleDiscard` (handler) + `handleClear` (modal) re-rendered only the toolbar/messages, not the context panel — so a cleared deck stayed painted and the buttons looked dead. Both now re-render the context panel (`callbacks.rerenderContext?()` / `this.renderContextPanel()`), so a cleared deck visibly returns to the create form.
- **Clear no longer re-restores the deck**: `handleClear` saved the conversation state BEFORE `onClear`, writing the deck snapshot back to disk; since reopen auto-restores the most-recently-updated conversation, the just-cleared deck reappeared. Save now happens AFTER `onClear` (deck snapshot already null), so the cleared file carries no deck.
- **Storyboard content bleed**: `buildStoryboardPrompt` framed `<evidence_catalog>` as the content and tucked `<user_brief>` after it, so when the active note (catalog) diverged from the brief the model rebuilt the note's topic ("highlight of todays news" → learning-techniques content). Brief now has **primacy** (positioned before the catalog) + an explicit **BRIEF AUTHORITY** rule: the deck is about whatever the brief asks for; the catalog is facts to cite, not the topic; follow the brief and write qualitatively where the catalog lacks relevant facts.

### Files Affected
- `src/ui/chat/PresentationModeHandler.ts` — `cancelActiveOperation` force-release; `handleDiscard` repaint
- `src/ui/modals/UnifiedChatModal.ts` — `handleClear` save-after-onClear + context-panel repaint
- `src/services/presentationIr/storyboardPrompts.ts` — brief primacy + BRIEF AUTHORITY rule
- `tests/presentationModeHandler.lockRecovery.test.ts` (new, 3 tests) + `tests/storyboardPrompts.test.ts` (brief-authority/primacy test)

### Verify
- New + existing suites green (lock-recovery 3, storyboard/consultant/prompt-invariant 94). Live-verified in Obsidian on the rebuilt plugin: resume picker shows (no auto-restore masking), **Discard drops the deck + repaints to the create panel** ("Presentation discarded" toast), toolbar enabled (lock not stuck).
- Follow-ups (separate, pre-existing): Discard/close overwrites a restored saved presentation empty (on-close autosave); empty conversation-stub proliferation; restore-UX "New deck" affordance.

---

## 2026-06-08 — Azure rate-limit settings UX (fallback relabel + live per-deployment surfacing + unlisted-deployment warning)

### Changes
- Clarified that the Azure rate-limit UI does **not** cap deployments below quota — the seeded per-deployment RPMs already match standard Azure quotas (opus 100, sonnet 200, embed-small 600, whisper 3, …); the "60" box was only ever a fallback for *unlisted* deployments, but the label made it read like a global cap.
- **Relabelled** the fallback box: "Default requests per minute" → **"Fallback requests per minute"**, with desc clarifying it applies only to deployments not listed and never overrides listed ones. Tightened the concurrency desc ("applied per deployment, not a shared pool… parallelism, not a rate cap").
- **(Option 1) Live active-limits summary** under the editor: shows each listed deployment's own ceiling (`opus 100 · sonnet 200 · …`, highest first), refreshing as rows change — so it's obvious nothing's pinned at the fallback.
- **(Option 2) Unlisted-deployment warning**: `collectActiveAzureDeployments()` gathers the identities this config actually fires at (main model, embeddings, Whisper, GPT, fast-tier, per-task overrides, per-capability deployments); any active deployment **not** in the RPM map (i.e. silently on the fallback) is flagged inline with the fallback value. `latest-*` sentinels excluded (resolve to seeded concrete ids at runtime).

### Files Affected
- `src/ui/settings/LLMSettingsSection.ts` — relabel + live summary + warning + `collectActiveAzureDeployments`
- `src/i18n/{en,types}.ts` — relabel + 3 new keys (`perDeploymentRpmActiveLabel/None`, `perDeploymentRpmMissingWarning`)
- `styles.css` — summary + warning styles

### Verify
- tsc clean · vitest **5868 passed** · test:auto **45/45** (i18n parity) · build:quick clean (0 bot-blocking lint, `createElement("script")`=0) · deployed to vault + mobile.

---

## 2026-06-08 — Lint config fix + Obsidian-bot compliance sweep

### Changes
- **Fixed the `npm run lint` crash**: `eslint.config.mjs` now ignores `src/stubs/**` (build-time CJS shims aliased in by esbuild, not in `tsconfig.build`'s include) — the typed `obsidianmd` rules threw `parserServices`-missing on `tesseractNoop.cjs`, **aborting the entire lint run**. That crash had been silently masking all lint output, letting bot-blocking errors accumulate unnoticed.
- **Cleared all 13 revealed bot-blocking errors** (sentence-case ×11 + `require-await` ×1 + `no-unnecessary-type-assertion` ×1) across previously-shipped untouched files: brand/acronym casing the bot preserves (Gemini, Anthropic, Google, GPT, Cursor) + parenthetical labels (`(Quick)`/`(Thorough)`/`(New)`/`(Remove)`/`(Default)`) restored; dropped a vestigial `async` on `TagNetworkView.loadD3AndRender` (caller already `void`s it); removed `rpm as object`.
- Left the **176 popout-window advisories** (`prefer-window-timers` 156, `no-global-this` 19, `prefer-instanceof` 1) untouched — confirmed NOT in the bot's blocking ruleset (per docs/obsidian-review-bot.md).

### Files Affected
- `eslint.config.mjs` — ignore `src/stubs/**`
- `src/commands/summarizeCommands.ts`, `src/services/newsletter/newsletterService.ts`, `src/ui/settings/{AIChat,Configuration,LLM,Newsletter,Research,SpecialistProviders}SettingsSection.ts`, `src/ui/views/TagNetworkView.ts`, `src/core/settings.ts`

### Verify
- `npm run lint` now runs (0 bot-blocking errors; 176 non-blocking advisories) · tsc clean · vitest **5868 passed** · test:auto **45/45** · build:quick clean (`createElement("script")`=0; minAppVersion 1.11.4 intact).

---

## 2026-06-08 — Presentation/LLM depth controls (thinking opt-in + Speed pill + per-call modelOverride fix)

### Changes
- **Fixed a latent core bug**: `buildClaudeSummarizeBody` IGNORED `options.modelOverride` on `claude`/`azure-claude` — a silent no-op that broke every per-call route (presentation role overrides, `contentSizePolicy` chunk-map `latest-haiku`, selective refine) on the dominant provider. Both the Claude path and the OpenAI branch now route through one shared pure **`resolveModelOverride`** (resolves `latest-*`, DROPS an unresolvable sentinel to `''` — never sends a literal alias) + the companion **`computeAvailableModelIds`**.
- **Thinking is now opt-in**: `SummarizeOptions.enableThinking` (symmetric twin of `disableThinking`, which wins); `claudeThinkingMode` default `'adaptive'→'standard'` + guarded one-time migration `thinkingDefaultOffV1`.
- **`resolveDepthModel`** (modelCatalog SSOT) + **Speed pill** now has a real effect: Fast=main / Deep=Opus, routing the storyboard GENERATOR only (role override wins; cross-provider/local untouched; critic unaffected). Speed pills get effect-naming tooltips.
- **Research "Deep thinking" toggle** (capability-gated to Claude-family adaptive-capable models): `buildResearchSynthesisOptions` (enable/authoritative-disable) on `synthesize` + `synthesizeStream` + the vault-precheck fallback; session-persisted.
- **Azure pacer-key ripple**: the resolved override model threads through to `azurePacerKey` so a Sonnet→Opus override paces under the Opus deployment's RPM bucket.
- Constructor diagnosability: `logger.warn` on an unresolved `latest-*` service model (closed the h3h5 audit LOW).

### Files Affected
- `src/services/cloudService.ts` — `computeAvailableModelIds` + `resolveModelOverride` exports, modelOverride fix, enableThinking, pacer-key ripple, constructor warn
- `src/services/types.ts` — `SummarizeOptions.enableThinking`
- `src/core/settings.ts` — default `'standard'` + `thinkingDefaultOffV1` guard + migration
- `src/core/modelCatalog.ts` — `resolveDepthModel`
- `src/ui/chat/presentation/speedPillModel.ts` (new), `PresentationModeHandler.ts`, `CreatePanel.ts` — Speed pill → generator model + tooltips
- `src/ui/chat/ResearchModeHandler.ts`, `src/services/research/{researchOrchestrator,researchTypes}.ts` — Deep-thinking toggle + helpers
- `src/i18n/{en,types}.ts` — speed-pill + deep-thinking strings
- Tests: `cloudServiceClaudeRouting` (new), `speedPillModel` (new), `modelCatalog`, `settingsMigration`, `researchOrchestrator`, `streamingSynthesis`
- `AGENTS.md` — feature section

### Process
- `/cycle` clustered: Cluster A GPT-converged (over-capture rebutted to 0 HIGH/MEDIUM; 2 LOW → tech-debt, h3h5 later mitigated) + Cluster B (fix-gate `final`) → **consolidated Gemini gate APPROVE** ("exceptional… production-ready", architectural coherence Strong).
- Verify: tsc clean · vitest **5868 passed** · test:auto **45/45** · build:quick clean (`createElement("script")`=0).

### Notes
- Non-Claude / non-Azure behavior byte-identical (locked by no-override baseline tests).
- Pre-existing `npm run lint` is broken (a `.cjs` stub + typed-rule parser config) independent of this change; changed-line files are lint-clean.

---

## 2026-06-08 — Obsidian community-review remediation + listing polish (1.0.17→1.0.19)

### Changes
- **Cleared every blocking review-bot error** so the automated scan now reports **Completed** (was Failed):
  - **Self-update Error** (false positive: a `manifest.json` string literal beside bundled jszip) — renamed brand `icons/manifest.json` → `icons/index.json`.
  - **Missing attestation** — release workflow attests `main.js`/`styles.css`; verified.
  - **manifest description mismatch** — released manifest now matches repo root.
  - **no-unsupported-api Error** — bumped `minAppVersion` 1.4.0 → **1.11.4** (newest API = SecretStorage); enabled `obsidianmd/no-unsupported-api` rule; upgraded `eslint-plugin-obsidianmd` 0.1.9 → 0.3.0.
  - **Dynamic `<script>` Error (10→0)** — bundled **D3** as submodules (was CDN), removed the `heic2any` CDN loader, and added the `neutralizeSetImmediateScriptPolyfill` esbuild plugin (per-occurrence `createElement("script")`→`"span"`, gated on the polyfill's `onreadystatechange` signature) to neutralise the dead jszip/setImmediate polyfill in `docx`/`pptxgenjs`.
- **Audited the polyfill fix** (`/audit-code`): GPT R2 PASS + Gemini APPROVE — fixed G1 (per-occurrence guard) + G2 (plugin-scoped counter); G3 was a transcript artifact.
- **Relicensed MIT → GPL-3.0** (LICENSE + `package.json` SPDX + README).
- **README**: refreshed for current features (consultant slides → PPTX, Audio Narration, Azure AI Foundry), dropped zh-cn + `README_CN.md`, added hero image, moved Architecture below the fold, Support → GitHub Issues, test count 3700→5700.
- **Listing assets**: 5 screenshots (1200×800, vault hidden, incl. coffee deck) → `docs/screenshots/`; demo note `5 Best Learning Techniques.md`.
- **GitHub issue templates** (bug + feature + config) added.

### Process
- `/brainstorm --with-gemini` chose the dynamic-`<script>` fix (Option C: scoped esbuild transform) → `/audit-code` (PASS + APPROVE).
- Released 1.0.17 → 1.0.18 → 1.0.19 (each tag → CI build + attestation). 1.0.19 current.
- New community.obsidian.md author-portal flow ("Check for new releases" + "Request review"), not the legacy `community-plugins.json` PR.

### Files Affected
- `esbuild.config.mjs`, `src/ui/views/TagNetworkView.ts`, `src/services/imageProcessorService.ts`, `src/services/export/brand/brandAssets.ts`, `eslint.config.mjs`, `manifest.json`/`versions.json`/`package.json`, `LICENSE`, `README.md`, `docs/screenshots/`, `.github/ISSUE_TEMPLATE/`, `AGENTS.md` (new "Obsidian community-review compliance" section).

### Next Steps
- Submit the human review in the author portal (justification text prepared). No code blockers remain.

## 2026-06-07 — Flexible Azure specialist-capability configuration (/cycle --autonomous, all phases)

### Changes
- **Generalised Azure specialist routing** from the hardcoded one-org Foundry assumptions into a flexible, per-capability config so any user's Azure (full / partial / none coverage) is handled professionally and nothing fails silently.
- **Capability registry SSOT** (`src/services/azure/azureCapabilities.ts`): transcription, embeddings, web search, tts, youtube — each with support level (full/partial/none), surface, BYO providers, feature gates.
- **3-state per capability** (`azureCapabilities` settings map, `{mode: azure|byo|off, deployment?}`): Use Azure (deployment) / Bring your own (existing specialist config) / Off — surfaced as collapsible rows in AI provider → Azure capabilities (`AzureCapabilitiesSettingsSection`).
- **Single resolution owner** (`resolveAzureCapability.ts`): fail-closed off-Azure, never-throws, `isByoConfigured` via low-level primitives (no recursion), reason on the caller's stack (no shared-state race). Wired at each capability's resolution entry (transcription/web-search/youtube; embeddings keeps existing routing).
- **Azure web search now works for azure-openai-main** (Foundry Claude surface + a Claude deployment), not just azure-claude-main; gated on the capability mode.
- **Azure OpenAI Speech TTS engine** (`azureSpeechTtsEngine.ts`, PCM via `getSpeechEndpoint` SSOT): audio narration + newsletter podcast run on Azure when a speech deployment is configured; else BYO Gemini; else a clear "configure / bring your own" notice (no silent fail). `azure-openai` is an `internalOnly` narration provider (not shown in the non-azure dropdown).
- **Migration preserves existing users** (sync, no secret reads): an existing azure-claude user keeps transcription+embeddings+websearch on Azure; an azure-openai user on Tavily/Gemini keeps BYO — neither is force-converted.

### Process
- Ran `/cycle --autonomous`: plan → **audit-plan** (GPT 2 rounds + Gemini 3 rounds → APPROVE; caught 4 would-ship bugs: recursion, migration data-loss, race, never-throws) → clustered implement+audit (A: GPT 2 rounds; B; C) → **consolidated Gemini gate** (round1 5 → round2 1, coherence Strong → capped-stop).
- Deferred (follow-up tasks): research fallback-on-throw (pre-existing), Azure connection-test capability probes + TTS pacer + resolveEndpoint DRY.

### Files Affected
- New: `src/services/azure/{azureCapabilities,azureKey,resolveAzureCapability}.ts`, `src/services/tts/azureSpeechTtsEngine.ts`, `src/ui/settings/AzureCapabilitiesSettingsSection.ts` + 3 test files.
- Modified: `src/core/settings.ts`, `src/services/azure/endpointResolver.ts`, `src/services/apiKeyHelpers.ts`, `src/services/research/researchSearchService.ts`, `src/services/audioNarration/audioNarrationService.ts`, `src/services/tts/ttsProviderRegistry.ts`, `src/services/newsletter/{newsletterService,newsletterAudioService}.ts`, `src/ui/settings/LLMSettingsSection.ts`, `src/i18n/{types,en}.ts`, `tests/settingsMigration.test.ts`.

### Verification
tsc 0 · eslint 0 errors · 5763 unit + 45 integration tests · build + deploy OK. Plan: [docs/completed/azure-capability-flexibility.md](docs/completed/azure-capability-flexibility.md).

### Next Steps
- Follow-up tasks (spawned): research-fallback-on-throw; Azure connection-test tts/websearch probes + TTS pacer + resolveEndpoint SSOT.

---

## 2026-06-07 — Azure-only support audit + no-silent-failure fixes

### Changes
- **Audit** (5 parallel investigations + direct verification): for an Azure-only user (one Foundry key → both `azure-claude` + `azure-openai` surfaces, no personal LLM keys), confirmed the **core is fail-closed** — no silent reverts to other LLMs. `getAzureApiKey` uses `useMainKeyFallback:false` everywhere; invalid Azure → `NullLLMService` (clear Notice, no network); embeddings/Whisper/PDF/vision/multimodal/capability-detection all route through the correct Azure surface; mobile fallback gated off in Azure mode.
- **Real gaps found = features with NO Azure path that were signalling poorly** (not silent reverts). Fixed all toward honest "coming soon" messaging:
  - **Audio narration (TTS)** is Gemini-only (no Azure TTS — deployments restricted, can't add). The NO_API_KEY error said *"Add an API key"* (misleading — Azure users have a key). Now Azure-aware: *"…isn't available through Azure yet (coming soon). It runs on Google Gemini text-to-speech…"* + a permanent "coming soon" note at the top of the Audio narration settings (Azure mode).
  - **Newsletter podcast audio** (same Gemini TTS): skip Notice is now Azure-aware ("coming soon").
  - **Capability banner** (`LLMSettingsSection`) was **dead in Azure mode** (`displayCloudSettings` returned before rendering it). Now renders for Azure too, listing what needs a separate gemini key (YouTube + audio narration/podcast). Added a `narration` capability line (also shown for any non-gemini main provider).
  - **Research / Claude web search** works on azure-claude (Foundry passthrough). For **azure-openai-main** it can't (no Claude deployment) → added a settings note in `ResearchSettingsSection` explaining it instead of a silent "no results".
- **Verification**: tsc + eslint (0 errors) + full unit suite (5722) + 45 integration green. Live Playwright/Electron confirmation by flipping the running config to `azure-claude` then `azure-openai` **in memory only (never saved — data.json untouched)**: narration "coming soon" + capability-banner narration line render on both; research note correctly hidden on azure-claude, shown on azure-openai.

### Files Affected
- `src/i18n/{types,en}.ts` — `audioNarration.azureNote`, `audioNarration.notices.azureUnavailable`, `providerCapabilities.narration`, `research.azureWebSearchNote`
- `src/commands/audioNarrationCommands.ts` — Azure-aware NO_API_KEY message
- `src/ui/settings/AudioNarrationSettingsSection.ts` — Azure "coming soon" note
- `src/ui/settings/LLMSettingsSection.ts` — render capability banner in Azure mode (+ narration line)
- `src/ui/settings/ResearchSettingsSection.ts` — Azure web-search clarity note
- `src/services/newsletter/newsletterService.ts` — Azure-aware podcast-skip Notice

### Decisions Made
- Per user: Azure deployments are restricted to existing models — **cannot add a TTS model**, so narration/podcast show "coming soon" rather than building an Azure TTS adapter.
- Core routing needed NO changes — the audit confirmed it's already fail-closed with no hidden cross-provider fallback.

### Next Steps
- None required. (Optional: i18n the one remaining hardcoded newsletter podcast-skip English string.)

---

## 2026-06-07 — Settings wiring audit + fixes (unreachable features + dead settings + collapsible quick-commands)

### Changes
- **Audit** (static + live Playwright/Electron): typecheck/eslint/5722 unit + 45 integration tests all green. Found wiring gaps where fully-implemented features had no UI to reach them, plus dead settings. Cleared several agent false-positives (picker "stage mismatches", legacy-flag "unread" reads, modal-internal listener "leaks" — all by-design).
- **Quick commands → own collapsible**: extracted the configurable picker-Pinned UI out of `InterfaceSettingsSection` into new `QuickCommandsSettingsSection`, rendered as a `sub-quick-commands` collapsible under Preferences (first, before Language & Interface). Registered in `INFRA_SECTIONS` + render-spy stub so the `crossSurfaceTaxonomy`/`settingsTabFeatureGating` completeness invariants stay exact.
- **Consultant-slides pipeline reachable**: added *Consultant-quality mode* toggle + *Storyline review* dropdown to `PresentationModelsSettingsSection` (was gated on `presentationConsultantMode`/`presentationStorylineGate` with no UI writer — only data.json-editable). Default stays opt-in (off).
- **Study companion reachable**: added *Study companion notes* toggle to `SummarizationSettingsSection` (was gated on `enableStudyCompanion` default-false with no settings toggle, so the per-modal companion control could never enable).
- **Audio-narration modes wired**: `audioNarrationCodeBlockMode`/`TableMode`/`ImageMode` were consumed by `transformToSpokenProse` but never threaded from settings. Added `proseOptionsFromSettings()` at both transform call sites + Code blocks / Tables / Images dropdowns in `AudioNarrationSettingsSection`. Defaults match `DEFAULT_PROSE_OPTIONS`, so default users get byte-identical spokenText (unchanged narration fingerprint/cache).
- **Dead setting removed**: `aichatDefaultModel` (interface + default; never read anywhere, no refs).

### Files Affected
- `src/ui/settings/QuickCommandsSettingsSection.ts` (new) — extracted pinned-picker section
- `src/ui/settings/InterfaceSettingsSection.ts` — removed pinned logic + now-unused imports
- `src/ui/settings/AIOrganiserSettingTab.ts` — wired `sub-quick-commands` sub-collapsible; import
- `src/core/features.ts` — `sub-quick-commands` in `INFRA_SECTIONS`
- `src/ui/settings/PresentationModelsSettingsSection.ts` — consultant toggle + storyline-gate dropdown
- `src/ui/settings/SummarizationSettingsSection.ts` — study-companion toggle
- `src/ui/settings/AudioNarrationSettingsSection.ts` — code/table/image mode dropdowns
- `src/services/audioNarration/audioNarrationService.ts` — thread settings → transformer (both call sites)
- `src/core/settings.ts` — removed dead `aichatDefaultModel`
- `src/i18n/{types,en}.ts` — keys for consultant mode/storyline gate + narration modes
- `tests/settingsTabFeatureGating.test.ts` — stub for new section

### Decisions Made
- Wired (not deleted) the narration `*Mode` settings — they were dead only because the caller never passed them; the transformer already supported them.
- Skipped `/cycle` (persona-test/ux-lock/multi-agent) — five small UI-wiring fixes; verified instead with tsc/eslint/full tests + live Electron screenshots of every new control.
- Consultant mode kept opt-in (default off) — made reachable, not forced on.

### Next Steps
- None required. Optional: a regression test asserting `prepareNarration` honours the `*Mode` settings.

---

## 2026-06-06 — Waiting-state UX Cluster B + completed-plan filing + ship

### Changes
- **Waiting-state UX Cluster B** — migrated the last 3 ad-hoc progress notices onto `withProgress` (raw-phase pattern), so they gain the shared elapsed ticker + status-bar broker + heartbeat the chat/`withProgress` flows already had:
  - **integration** resolve+merge: `new Notice('',0)`+`setMessage`+manual `showBusy`/`hideBusy` → `withProgress`; dropped nested `withBusyIndicator` in `callLLMForIntegration`; inner catch `dispose()`s (not `fail()`) to avoid double-toast.
  - **translate** ×3 (`translateNote`, `translateSelection`, multi-source): one-shot/`new Notice('',0)` → `withProgress`; dropped `withBusyIndicator` from `translateWithLLM` (kept `withForeground`); reporter spans the full multi-source op incl. assembly; `snapshot.selection` re-narrowed inside the async closure.
  - **Status-bar overlap rule**: removing the nested `withBusyIndicator` was required so the LLM helpers don't fight the reporter's broker ticket over the busy class.
- **Verification**: tsc + eslint clean, full unit suite green (319 files), `/audit-code` (GPT R1 + **Gemini gate APPROVE** — 0 in-scope defects; all 18 GPT findings pre-existing god-module/architecture debt or invalid), and a **live Playwright persona verify 8/8** on azure-claude (elapsed appears → ticks `0:00…0:06` → clears; single status-bar ticket, no double-up).
- **Completed-plan filing** — moved 6 finished plans `docs/plans/` → `docs/completed/` (waiting-state-ux, azure-429-throttling, azure-throttle-coverage, brand-font-embedding, presentation-demo-fixes, consultant-quality-slides + their audit summaries); fixed consultant's stale "Approved" header → ✅ Complete; reconciled the 4 `AGENTS.md` `Plan:` links to the new paths. `docs/plans/` now holds only the active `demo-readiness-bugfixes.md`.
- **F6 (research live verify)** — re-attempted via the harness; reproduced the documented blocker (research mode stacks a second buttonless modal over the chat modal → composer textarea never surfaces). Confirmed **harness automation debt, not a product bug** (config correct, 138 unit tests pass). Recorded the diagnostic in the demo doc; stays a 2-min manual check.

### Files Affected
- `src/commands/integrationCommands.ts` — integration progress → `withProgress`; `callLLMForIntegration` drops `withBusyIndicator`
- `src/commands/translateCommands.ts` — 3 translate flows → `withProgress`; `translateWithLLM` drops `withBusyIndicator`
- `AGENTS.md` — ProgressReporter migrated-flows rows (translate/integration) + waiting-state-ux completion note; 4 completed-plan link paths
- `status.md` — this entry
- `docs/completed/*` + `docs/plans/demo-readiness-bugfixes.md` (gitignored) — plan moves, status fixes, F6 diagnostic
- `scripts/persona-harness/verify-waiting-state-clusterb.mjs` (gitignored, new) — Playwright Cluster B verification

### Decisions Made
- Used `withProgress` raw-phase pattern (matches `canvasCommands.ts`); no abort/cancel wiring (safe first pass); `ProgressDisplayPolicy` skipped (no sub-second op migrated).
- Inner catch `dispose()` not `fail()` — preserves each command's specific error message, no double-toast.
- Kept this repo's inverted CLAUDE↔AGENTS topology (AGENTS.md canonical, CLAUDE.md thin `@import`); did NOT run the generic ship "sync CLAUDE→AGENTS" step (would clobber AGENTS.md).

### Next Steps
- F6: 2-min manual research smoke test before the Mon 2026-06-08 demo (open chat → Research → ask → confirm synthesis+citations); pre-accept the consent modal once.
- Operational demo decisions (Azure provider already `azure-claude`; confirm RPM/TPM quota → tune `azureMaxRpm`).
- After the demo: file `demo-readiness-bugfixes.md` to `docs/completed/`.

---

## 2026-06-06 — Presentation reliability fixes (F4/F7/B3): persona sweep → plan → audit → implement → persona-verify

### Changes
- Ran the **persona sweep** (Playwright-driven, live on **azure-claude**) per the RUNBOOK. Confirmed the consultant slides pipeline, standard slides + side-rail, and brand-at-generation all work on Azure; the LLMs' "429 will crash a chained build" fear did not materialise (the Azure pacer queues + paces). Surfaced 3 real bugs (plus harness false-positives, logged).
- Fixed all three through the full `/plan → /audit-plan (GPT×3 + Gemini APPROVE) → implement → /audit-code (GPT + Gemini APPROVE)` cycle, then **re-verified live via persona** (both scripts 0 P0 / 0 P1):
  - **F7** — toggling **On-brand** on an already-built deck now re-renders the live preview. New `rerenderDeckPreview` scheduler: monotonic last-write-wins (`brandReqId`), queue-while-locked + flush on `run.onRelease`, active-slide preserved, typed outcome + Notice/checkbox-reconcile on error. Verified: branded HTML carries real brand tokens (Spark Orange `FF7321`, Midnight Blue `0F172B`, Noto Sans, `@font-face`).
  - **F4** — Polish / Check-Brand now report **busy** (shared `assertNotBusy`) instead of a silent no-op while a mutating op holds the run lock (parity with export/save).
  - **B3** — new command **`build-presentation-from-storyline`** rebuilds a deck from a saved consultant storyline `.md`, decoupled from the in-memory `pendingStoryline` gate (survives modal close / reload). Pure `storylineNote` classifier (fence-aware, anchor-under-heading) shared by command preflight + handler. The persona run caught a real wiring bug — the resume picker blocked the auto-build — fixed by bypassing it in `onOpen` for the direct action, then re-verified.
  - **F1** (storyline-ready chat reply "missing") — code-traced to a harness screenshot-timing artifact; the render path is correct. **No code change.**
- Extracted shared seams to avoid duplication: `commitNewDeck` (generation + storyline build share one commit transaction), `assertNotBusy`, `rerenderDeckPreview`, `flushPendingBrandRerender`, + `PresentationRunController.onRelease` hook.

### Files Affected
- `src/ui/chat/PresentationModeHandler.ts` — `assertNotBusy`/`commitNewDeck`/`rerenderDeckPreview`/`flushPendingBrandRerender`/`buildFromStorylineNote`; F4+F7 wiring; G1 brand-capture-before-async
- `src/ui/chat/presentation/presentationRunController.ts` — `onRelease` lock-release hook
- `src/services/chat/storylineNote.ts` (new) — pure fence-aware storyline classifier (SSOT)
- `src/commands/chatCommands.ts` — `build-presentation-from-storyline` command (contained, `instanceof TFile` + `.md` guard)
- `src/ui/modals/UnifiedChatModal.ts` — `buildStorylineNotePath` opt + resume-picker bypass for the direct build
- `src/ui/chat/ChatModeHandler.ts` — `buildStorylineNotePath` on `UnifiedChatOptions`
- `src/ui/modals/CommandPickerModal.ts` — new leaf (presentation/create)
- `src/i18n/{en,types}.ts` — command name + storyline/brand-rerender notices
- `tests/{storylineNote,presentationModeHandler.brandRerender,presentationModeHandler.busyGuard,presentationModeHandler.buildFromStoryline}.test.ts` (new, 18 tests) + `tests/commandPicker.test.ts` (new leaf counts)
- `scripts/persona-harness/*` (gitignored): new `persona-build-from-storyline.mjs` + hardened `sendChat`/polish-modal polling

### Decisions Made
- One `onRelease` hook on the run controller, not `flushPendingBrandRerender` sprinkled across 7 finally blocks — can't miss a release.
- F7 re-render and the new-deck commit are TWO seams (re-theme preserves version + active slide; build pushes a version + resets) — conflating them would need behaviour flags.
- B3 rebuilds with an empty grounding catalog (advisory; the `⚠` checks were authored into the `.md`) — the durable rebuild doesn't need source re-resolution.
- Code-audit's god-module / typed-i18n findings are **pre-existing systemic debt** surfaced because the diff touches large shared files — logged as out-of-scope, not regressions.

### Next Steps
- Optional: "waiting-state UX unification" (consistent hourglass + elapsed across all long LLM waits) — overlaps with the i18n/god-module debt the audit surfaced.

---

## 2026-06-06 — Consultant-quality slides: renderer gate close-out + persona sweep kit

### Changes
- **Targeted renderer gate** (post the consolidated A–D Gemini gate) over the renderer + sanitizer + dot-dash surface that the consolidated gate never inlined. 4 rounds → APPROVE; **7 real defects fixed** that the per-cluster GPT + consolidated Gemini audits all missed:
  - `evidenceGrounding.ts` number-parser: dot-prefixed decimals (`.5%`) were treated as text → now grounded; letter-prefixed identifier digits (`Q3`/`FY24`/`v2`) were grounded as quantities → now skipped via lookbehind; negative-currency sign was dropped at the symbol (`-$50`→`50`, false-matching a positive source) → `NUMERIC_RE` + `normaliseNumeric` now keep the sign; `NUMERIC_CELL_RE` handles `-$50` + magnitude suffixes.
  - `dotDashParser.ts`/`dotDashSerializer.ts`/`dotDashAnchor.ts`: multi-line (wrapped) bullet continuation was dropped → now captured; storyboard `sections` were lost on round-trip → now ride a base64 `aio-sections` meta comment; a section referencing a user-DELETED slide failed the whole parse → dangling slide_ids dropped pre-validation.
  - `presentationSanitizePolicy.ts`: `border-radius` corner longhands were stripped by the CSSOM allowlist (square corners in preview; PPTX unaffected) → allowlisted.
  - `consultantAuditService.ts`: harvey `visualDataPointCount` counted rows not ratings (1×4 = 4) → now `rows × columns`.
- **Documented** the consultant-quality-slides feature in AGENTS.md (canonical) — it had no section.
- **Persona sweep kit** (gitignored scratch, to run next session): added the **Marcus** strategy-consultant persona + `persona-lib.mjs` + 3 driver scripts (`persona-consultant-slides`, `persona-pres-polish-brand`, `persona-research`) + `RUNBOOK.md` covering the full "everything recent" surface.

### Files Affected
- `src/services/presentationIr/evidenceGrounding.ts` — number-parser hardening (sign/decimal/identifier/currency/magnitude)
- `src/services/presentationIr/dotDash{Parser,Serializer,Anchor}.ts` — bullets + sections round-trip + deletion safety
- `src/utils/presentationSanitizePolicy.ts` — border-radius corner longhands
- `src/services/chat/consultantAuditService.ts` — harvey data-point count
- `tests/{evidenceGrounding,dotDashRoundTrip,presentationFrameworkBlocks}.test.ts` — regression tests for all 7
- `AGENTS.md` — new "Consultant-Quality Slides" section
- `scripts/persona-harness/*` — persona kit (gitignored, not pushed)

### Decisions Made
- The renderer/sanitizer surface deserved an independent gate of its own — the consolidated gate inlined only the 14 core-logic files. Vindicated: 7 real defects, two consequential (grounding sign-loss; a round-trip regression I'd introduced one round earlier).
- Whole-cell numeric grounding stays conservative (no false positives on years/identifiers) by design.
- Persona sweep runs in a NEW session (single-instance constraint + live LLM cost).

### Next Steps
- Run the persona sweep per `scripts/persona-harness/RUNBOOK.md`; triage P0/P1; feed real defects back through a targeted fix.

---

## 2026-06-05 — Real bug found by live testing: Minutes CTA never enabled on typed/pasted transcript

Building the Track-1 UI flows (`azure-ui-flows.mjs`) surfaced a **genuine product bug**: in `MinutesCreationModal`, the transcript `onChange` + `paste` handlers updated `state.transcript` but **never called `refreshSubmitButtonGate()`**, so a user who typed or pasted a transcript (no audio) found the **"Create Minutes" button stayed greyed out** — they couldn't generate minutes. Confirmed live with real keyboard typing (submit stayed disabled pre-fix; enables + generation starts post-fix).
- Fix (`src/ui/modals/MinutesCreationModal.ts`): call `refreshSubmitButtonGate()` in both the transcript `onChange` and the `paste` handler.

### Harness lessons (now baked into the flows)
- **Obsidian `TextAreaComponent.onChange` only fires on GENUINE input events** — a synthetic `value`-set + dispatched `input` does NOT trigger it. UI flows must `page.keyboard.type` into a focused field, not set `.value`.
- The transcribe vault-pick is the **scoped `DocumentMultiPickerModal`** (audio-filtered, in-note-first), not a fuzzy modal.

### Track-1 UI status
- ✅ **transcribe (Whisper)** — PASS (Azure-routed, real transcript).
- ✅ **minutes** — the gate bug is fixed; submit enables + generation starts (completion-poll tuning is harness-WIP; the Azure egress = the verified `summarizeText` path).
- ⏳ **multi-source** — harness-WIP (a per-provider consent flow closes the modal before the action; egress already covered by the sweep).

### Files Affected
- `src/ui/modals/MinutesCreationModal.ts` (CTA-gate fix), `scripts/persona-harness/azure-ui-flows.mjs` (transcribe + minutes flows, real-typing).

---

## 2026-06-05 — Azure test plan (doc + harness foundation)

Created `docs/azure-test-plan.md` — a living, two-track plan: **Track 1** functional matrix (every Azure-routed feature → egress path, test method, expected, pass criteria, throttling resilience) with a three-way result label (**PASS / QUOTA / BUG / LAYOUT**) that separates code bugs from the TPM-quota ceiling from layout flaws; **Track 2** persona-fit layout evaluation (Maya/Chen/Pat drive realistic flows; capture + 5-point rubric over all generated artifacts — slides, minutes, summaries, canvas, flashcards, mermaid, exports). Wired `npm run test:azure` → the Track-1 service sweep (summarize/tags/PDF/image/mermaid/translate, 6/6 PASS).

**Next build (TODO in the plan):** Track-1 UI flows (`azure-ui-flows.mjs` — transcribe/Whisper, minutes, multi-source, presentation) + Track-2 persona-layout A/B (`persona-layout-ab.mjs`).

### Files Affected
- `docs/azure-test-plan.md` (new), `package.json` (`test:azure`).

---

## 2026-06-05 — Azure-mode feature sweep (live CDP) + >TPM fail-fast fix

Live Electron/CDP sweep of the core Azure-routed features against the real Azure-mode vault (`azure-claude`, `swedencentral`), with real test materials. **All 6 features verified working**: summarize note, generate tags, ingest PDF (multimodal), digitise image (multimodal), Mermaid diagram, translate. Harness: `scripts/persona-harness/azure-feature-sweep.mjs`.

### Bug found + fixed: the >TPM fail-fast over-counted `max_tokens`
The sweep caught a real code bug: a tiny Mermaid request **hard-failed** with ">TPM: ~64k tokens" at a 10k TPM. Root cause: `estimateMinProcessedTokens` added the requested `max_tokens` (the **64000 adaptive-thinking ceiling**) to the lower-bound estimate, so any small text request that hit a token-dim 429 was killed instead of retried — even though it would succeed (translate, same path, recovered via retry).
- Fix (`azureRateLimitHeaders.ts`): the text estimate is now **INPUT-ONLY** (`len/5`) — `max_tokens` is a ceiling, not committed usage, so the true minimum is input + 0 output. Fail-fast fires only when the INPUT alone can never fit; everything else retries. Multimodal now never pre-emptively fail-fasts (`estimateMultimodalMinTokens` → 0; no reliable client-side estimate) and relies on the exhausted-retry error.
- Verified live: post-fix, Mermaid generates a proper flowchart (retries instead of hard-failing). Reverses an over-cautious first-pass audit decision on empirical evidence.

### Test-methodology note (digitise image)
The sweep's first image attempt sent the **raw 657KB full-res** image and failed on TPM — but the real digitise feature **resizes via `ImageProcessorService`** first. With a production-style resize (1024px JPEG, ~98KB) the image passes cleanly and reads the infographic accurately. The harness image step now resizes to mirror production.

### Files Affected
- `src/services/azure/azureRateLimitHeaders.ts` (input-only estimate), `tests/{azureRateLimitHeaders,cloudServiceAzureThrottle}.test.ts` (updated), `scripts/persona-harness/azure-feature-sweep.mjs` (harness), `AGENTS.md` (estimate note).

---

## 2026-06-05 — Slides preview fidelity fix + live Electron/CDP E2E verification

### Live E2E (Playwright CDP → real Obsidian Electron, Azure-mode vault)
Drove the actual app via `--remote-debugging-port` + `connectOverCDP` to make a slide deck **with a web-search source** and prove slides + web search work in Azure mode **without throttling**. A real Azure 429 on the web-search call (`Rate limit … wait 37 seconds`) was caught and **retried to success** with the 37s Azure backoff — zero hard failures, 8 slides generated, PPTX exported. Confirms the Azure pacing/retry coverage end-to-end.

### Sanitizer CSS-allowlist fix (preview fidelity)
Comparing the exported PPTX→PDF against the HTML preview surfaced two real **preview-only** bugs (the PPTX export was always correct): bar-chart bars collapsed (didn't scale) and stat/process **card borders disappeared**. Root cause: `presentationSanitizer` enumerates CSSOM **longhands** via `style.item(i)`, but `ALLOWED_CSS_PROPERTIES` only had the `flex` and `border` **shorthands** — the CSSOM expands `flex:1`→`flex-grow/shrink/basis` and `border:2px solid`→per-side longhands, which were then dropped, collapsing flex-grow tracks + erasing borders.
- Fix: added the flex + per-side-border longhands to `ALLOWED_CSS_PROPERTIES` (`src/utils/presentationSanitizePolicy.ts`). Pure layout, still value-guarded — no security change. Re-rendered deck confirms bars now scale (Brazil 95% → Honduras 11%), matching the PPTX.

### Polish-in-the-wild check (#2 fix)
The user's polished export merged two "Consumer Trends" table slides into one bullet slide (all 5 trends + numbers preserved) **and added** the missing "Bottom Line" closing slide — condensed without deleting substance, exactly as the preservation guardrail intends.

### Files Affected
- `src/utils/presentationSanitizePolicy.ts` (allowlist longhands), `tests/presentationSanitizer.test.ts` (+2 regression tests). Harness (committed, exception to the persona-harness gitignore): `scripts/persona-harness/{driver,pres-websearch-throttle,render-deck-html}.mjs`.

---

## 2026-06-05 — Azure throttle coverage (pace ALL Azure egress, not just text)

The first Azure-429 pass only paced 2 of cloudService's egress primitives. This closes the **4 remaining Azure Foundry egress gaps** so batch/parallel work through them no longer 429-storms. Full `/plan` → `/audit-plan` (GPT R1-R2 + Gemini, REJECT was a pure plan-audit category-error) → `/cycle --autonomous` (2 clusters + code audit + consolidated Gemini APPROVE).

### Changes
- **Shared lease + SSOT keys** (`azureRequestPacer.ts`): `withAzureLease(key,signal,fn)` (the one lease wrapper for fetch/cross-module egress); `normalizeAzureEndpointToHost` (ONE canonical host normalizer, no raw fallback) + `buildAzureClaudeDeploymentKey`/`buildAzureOpenAIDeploymentKey` (SSOT key builders, host+model canonicalized) + `isAzureHost`. Removed the now-dead, divergent `azureRateLimitKey`.
- **Multimodal estimate** (`azureRateLimitHeaders.ts`): `estimateMultimodalMinTokens` = output-budget-only (a base64 PDF/image body is not char≈token → never false-flags an RPM 429 as >TPM).
- **cloudService** (`cloudService.ts`): `sendMultimodal` (PDF/image) now paced + retried + conservative >TPM fail-fast + exhausted-token-429 → actionable error; `summarizeTextStream` gets an **admission-only** lease (covers just the initial fetch+status, releases before the SSE body streams — never ties a slot up for the stream's life) + initial-429 retry; `azurePacerKey()` onto the SSOT builders; `pacedRequestUrl` refactored onto `withAzureLease`.
- **Web-search** (`claudeWebSearchAdapter.ts`): `sendNonStreaming` (per-attempt) + `runStreamLoop` (admission-only) acquire a lease on the **SAME** azure-claude bucket the text path uses → text + research share ONE RPM budget.
- **Audio/Whisper** (`audioTranscriptionService.ts`): `pacedWhisperRequest` **self-detects** Azure from the resolved endpoint (`resolveWhisperPacingKey`) — no `TranscriptionOptions` change, no edits to the 9 call sites. Owns its timeout via an internal AbortController (clears the timer + aborts the retry loop on timeout — no zombie). Embeddings untouched (already cap-1 queued).

### Coverage now
PDF/image, streaming, audio/Whisper, web-search RPM, tagging, summarize/chat/minutes — all Azure-paced. Embeddings via `embeddingQueue` (separate). Non-Azure paths byte-identical.

### Verification
5547 unit tests pass (+24), tsc clean, lint 0 errors, build deployed. Consolidated Gemini APPROVE.

### Files Affected
- `src/services/azure/{azureRequestPacer,azureRateLimitHeaders}.ts`, `src/services/cloudService.ts`, `src/services/research/adapters/claudeWebSearchAdapter.ts`, `src/services/audioTranscriptionService.ts`. Tests: `withAzureLease`, `cloudServiceAzureThrottle` (extended), `claudeWebSearchPacing`, `audioTranscriptionPacing`, `azureRateLimitHeaders` (extended), `azureThrottleWiring` (updated).

---

## 2026-06-05 — Polish no longer deletes load-bearing content (#2)

The per-slide polish (`refineDeckIrSelective`) optimised for word-count under "concision" with no guardrail, so it deleted load-bearing content (e.g. cut a 6-step process-flow to 4, dropping the "Clean Grid" payoff; removed chart framing + summary bullets).

### Changes
- `buildSelectivePrompt` (`refineDeckIrSelective.ts`): added a **PRESERVE load-bearing content** requirement — cut only filler/redundancy; keep the FINAL/payoff step of any process-flow (the conclusion), the slide's thesis sentence, any sentence that frames a chart/gives units, and takeaway bullets; **split rather than delete** when content won't fit. Default no-instruction text softened from "concision" to "tighten wording WITHOUT dropping substance".

### Verification
- Hermetic prompt-invariant test (`refineDeckIrSelective.test.ts`).
- **Live LLM check** (`tests/live/polishPreservesContent.live.test.ts`, gated `LIVE_LLM=1`, skipped in CI): under the exact "this slide is too dense — reduce the text" pressure, the fixed prompt preserved all 6 flow steps (incl. "Clean Grid") + the chart axisLabel + takeaways. Honest caveat: the control (guidance-stripped) run with gpt-4o also kept content on a single run — the original deletion was model-specific (Azure Claude) / nondeterministic, so this is a likelihood-reducing hardening, not a provable before/after.

---

## 2026-06-05 — Azure 429 rate-limit throttling (RPM pacing + Azure-aware retry)

Paces outbound Azure requests under the low Azure RPM cap (~10/min) and adds Azure-aware retry, so batch tagging / index rebuilds no longer 429-storm. Full `/plan` → `/audit-plan` (GPT R1-R2 + Gemini) → `/cycle --autonomous` flow.

### Changes
- **`AzureRequestPacer`** (`src/services/azure/azureRequestPacer.ts`): a self-contained, bounded-FIFO, **two-gate** scheduler — (a) max-concurrency + (b) a rolling-60s **RPM admission window** (a concurrency cap alone is NOT rate pacing). Abortable leases (cancel-while-queued), per-deployment registry, in-place `setPolicy`, injectable clock. `AZURE_PACER_MAX_QUEUE=256`.
- **Pure header/timing helpers** (`azureRateLimitHeaders.ts`): parse both Azure header shapes + `retry-after-ms`/`x-ms-retry-after-ms`; **dimension-aware backoff** (wait for the exhausted dimension's reset, MAX-not-min, authoritative resets honoured uncapped); **evidence-based >TPM fail-fast** = token-dim 429 body AND a conservative lower-bound estimate **incl. the requested output budget** (`max_tokens`) > limit.
- **Typed `AzureRateLimitError`** + shared `formatAzureRateLimitNotice` i18n mapper (`t.azureRateLimit.*`).
- **Wired into `cloudService`** (`postWithRetry` + `makeRequestWithRetry`, Azure-gated via `isAzureAdapter`): per-attempt lease acquire/release (held only for the in-flight HTTP — released before backoff, so no pool stall), Azure backoff, >TPM fail-fast, header logging. **Non-Azure path byte-identical.**
- **`main.ts`**: `setAzurePacerPolicy` from settings on init + settings-change; `disposeAzurePacers` on unload. **Settings**: `azureMaxConcurrentRequests` (default 2) + `azureMaxRpm` (default 10) + migration + `LLMSettingsSection` controls + i18n.

### Decisions / deviations
- The pacer is a unified two-gate FIFO that **supersedes** the standalone (previously-unused) `SimpleSemaphore` for the Azure path — a fixed-size semaphore queue can't express a dual gate, and in-place policy needs a resizable counter.
- The ~20 i18n-god-file audit findings (`en.ts` placeholder/pluralization/taxonomy) are **pre-existing architecture**, deferred (a separate project; flagged only because `en.ts` was touched).
- Known minor (non-blocking, Gemini-APPROVE): `makeRequest` maps an unload-time pacer AbortError to "timed out" — rare; the signal-bearing summarize path is correct.

### Files Affected
- New: `src/services/azure/{azureRequestPacer,azureRateLimitHeaders,azureRateLimitError,formatAzureRateLimitNotice}.ts`. Modified: `cloudService.ts`, `main.ts`, `core/settings.ts`, `ui/settings/LLMSettingsSection.ts`, `i18n/{en,types}.ts`.

### Verification
- 5523 unit tests pass (+35 Azure incl. FIFO/RPM-window/abort/deadlock/NaN/backoff/TPM), type-check clean, lint 0 errors, build deployed. GPT plan R1-R2 + Gemini APPROVE; GPT code audit + consolidated Gemini APPROVE.

---

## 2026-06-05 — Presentation quality fixes (#1 vertical layout, #3 chart credibility, #4 emphasis)

Three deterministic presentation-render/prompt fixes from the slide-deck critique (the remaining items after font embedding + 429 retry).

### Changes
- **#1 vertical layout**: content slides were top-anchored with ~45% empty bottom. The body block-group now uses `justify-content: safe center` (`irToHtml`) — centres sparse content in the body area; `safe` falls back to top-align on overflow so tall slides never clip. (Also fixed the dead `gap:${…}` single-quoted-string interpolation earlier in the font cycle.) **Affects existing decks on re-render** (pure render change).
- **#3 chart credibility**: `bar-chart` IR gains optional `axisLabel` (metric + unit) + `source` (provenance) — `slideIr` schema + `irToHtml` (renders below the bars) + `irToPptx` (annotations below the chart, height-adjusted) + `irPrompts` (LLM now told to ALWAYS set `axisLabel` + cite `source`). Needs a new generation to populate.
- **#4 typography/emphasis**: prompt now restricts paragraph `emphasis` to a single short key sentence (was bolding whole multi-line passages). Body size stays user-configurable (Settings → Export → font size).

### Files Affected
- `src/services/presentationIr/{irToHtml,irToPptx,slideIr,irPrompts}.ts`; tests (`irToHtml`, `slideIr`, `irPrompts`).

### Notes
- #3/#4 are prompt-driven → take effect on the next deck generation; #1 is render-side → visible on re-render of existing decks.
- Remaining: polish-deletes-content (#2) still needs live regen to verify (blocked until Azure TPM quota raised). The **Azure 429 RPM throttling brief** is recommended for `/plan` + `/audit-plan` (shared-transport, high blast radius, 4+ existing scattered 429 mechanisms).

---

## 2026-06-05 — Brand-asset robustness hardening (follow-up to font embedding)

Addressed the pre-existing brand-asset robustness gaps surfaced by the font-embedding code audit (`task_fb71daa0`). Right-sized: did the concrete fixes; skipped the over-engineered refactors (per-context service instances) where Obsidian's single-app model makes them unnecessary.

### Changes
- **Bounded icon concurrency** (M10/M14): extracted `mapWithConcurrency` to `src/utils/mapWithConcurrency.ts` (shared with `llmMarkdownEnhancer`); `resolveBrandRenderContext` now resolves icons through it (cap 6) instead of an unbounded `Promise.all`.
- **Transient-vs-durable cache** (M3): `getLogo`/`getBrandIcon` no longer cache a *transient* raster failure (no DOM / load / timeout / taint) — only durable outcomes (success, or absent/oversize/unsafe). A later attempt with a DOM can succeed.
- **Post-read size recheck** (M4): SVG (decoded chars), PNG + font (`buf.byteLength`) re-checked against caps after read, not just `stat.size`.
- **PNG signature validation** (H2): `getLogo` validates the 8-byte PNG magic (parallel to the woff2 `wOF2` check); shared `hasMagic` helper.
- **Manifest cache keyed by path+mtime** (M11): two brand folders' `icons/manifest.json` no longer collide.
- **Removed `brandFolderPath` cast shim** (M9/M16): it is now a first-class typed `AIOrganiserSettings` field.
- **Font-size bounds** (M12): `sanitizeExportTheme` clamps `fontSize` to [6, 96] pt (`coerceBodyFontSize`). `slide.background` is already Zod-validated (6-hex) — no change needed.

### Files Affected
- `src/utils/mapWithConcurrency.ts` (new), `src/services/audioNarration/llmMarkdownEnhancer.ts`, `src/services/export/brand/{brandAssets,brandRenderContext}.ts`, `src/services/presentationIr/themeSafe.ts`, tests (`brandAssets`, `themeSafe`, `mapWithConcurrency`).

### Verification
- 5484 unit tests pass (+13 new), type-check clean, lint 0 errors, build deployed.

---

## 2026-06-05 — Brand font embedding (preview/PDF render true brand fonts) + web-search 429 retry

Two presentation fixes. (1) Claude web-search 429 rate-limit no longer drops a slide source on the first hit. (2) On-brand decks can now embed `woff2` fonts so the preview + PDF render the true brand face (e.g. Noto Sans) instead of a system fallback.

### Changes
- **Web-search 429 retry** (committed `3cb3ee0`): `claudeWebSearchAdapter.sendNonStreaming` now retries 429 / 529 / transient 5xx with `Retry-After`-honouring backoff (mirrors `CloudLLMService`); on exhaustion the error is tagged so `presentationSourceService` classifies it as `web-search-rate-limited` and shows "try again in a minute" rather than a generic failure. The Azure 10K-TPM quota itself is an IT action (separate).
- **Brand font embedding**: drop `woff2` into `<brandFolder>/fonts/` (default `999_Brand/fonts/`, mirrors `icons/`) → embedded `@font-face` in the preview/PDF.
  - `brandAssets.getBrandFonts` (magic-validate → base64 → `@font-face` bound to the serialized primary family, 2 MB/8 MB caps, byte-bounded LRU, fail-closed) + sync `inspectBrandFontCandidates` (settings status) + `brandFontsSignature` (memo-bust).
  - `themeSafe`: `sanitizeCssFontFamily` (Unicode-aware, injection-safe) **vs** `serializeCssFontFamily` (quoted-once) split; `sanitizeExportTheme` always populates `fontStack` (fixes off-brand stack comma-strip).
  - `brandExportTheme.composeFontStack` leads the stack with the embedded primary (was naming only the fallback).
  - `ExportTheme.fontStack?`/`fontFaceCss?` (optional → PPTX/non-brand byte-identical); injected via the existing `brandCss` head seam in `presentationHtmlService.buildHtmlFromDeckIr`; authorized by `font-src data:` added to `presentationSanitizer.CSP_META`.
  - Settings: "N candidate font file(s)" status line; docs in `docs/brand-setup.md` §4b.

### Decisions Made
- **PPTX + filmstrip/dom-to-pptx raster render the fallback face** — documented v1 limitation (SVG-as-`<img>` can't see host `@font-face`; pptxgenjs can't embed). Live preview + printed PDF are correct.
- Pre-existing brand-asset robustness gaps surfaced by the code audit (unbounded icon concurrency, cache-state modeling, post-read size recheck, PNG-signature validation, module-mutable state) deferred as tracked debt (`task_fb71daa0`) — they predate this feature.

### Process
- `/audit-plan` (GPT R1-R3 + Gemini gate) on the plan — caught 5 would-ship bugs (fontStack naming only the fallback; sanitize/serialize quoting conflict; off-brand stack comma-strip; over-claimed PDF/raster coverage; CSS injection). `/cycle --autonomous` implemented + audited both clusters; consolidated Gemini gate APPROVE. 5471 unit tests + e2e CSP spec (real Chromium) pass; lint 0 errors.

### Files Affected
- `src/services/export/brand/{brandAssets,brandExportTheme,brandRenderContext}.ts`, `src/services/export/exportTheme.ts`, `src/services/presentationIr/{themeSafe,irToHtml}.ts`, `src/services/chat/{presentationHtmlService,presentationSanitizer}.ts`, `src/ui/chat/presentation/presentationThemeResolver.ts`, `src/ui/settings/BrandSettingsSection.ts`, `src/i18n/{en,types}.ts`, `docs/brand-setup.md`, `AGENTS.md`.

### Next Steps
- IT: raise the Azure Foundry Claude deployment TPM quota (10K → ≥200K) — separate from this code.
- Remaining presentation-quality fixes still queued: vertical layout/whitespace (#1), chart axis/units (#3), typography emphasis (#4), polish-deletes-content (#2).

---

## 2026-06-05 — Fix: Azure Foundry web-search 401 (provider-gated key resolution) + build auto-deploy

Presentation web search returned HTTP 401 ("Access denied due to invalid subscription key") on Azure AI Foundry. Investigated **live** by attaching to the running Obsidian Electron renderer over CDP (Playwright `connectOverCDP` on `--remote-debugging-port=9222`) and firing the real request in-process.

### Changes
- **Root cause**: `getClaudeWebSearchKey` (`src/services/apiKeyHelpers.ts`) checked the dedicated `RESEARCH_CLAUDE_WEB_SEARCH_KEY` BEFORE the provider. A private direct-Anthropic (`sk-ant`) key was stored, so under `azure-claude` it was Bearer-sent to the Foundry passthrough → 401. Fix: resolve **Azure-first** — under `azure-claude` the Foundry key wins and the dedicated key is ignored (it's an `x-api-key` direct-Anthropic credential); non-Azure providers still use the dedicated/private key. Azure overrides while selected; private keys reactivate when Azure is off.
- **Reverted a wrong intermediate fix** in `claudeWebSearchAdapter.ts` (had forced the basic tool on Azure — proven live that the dynamic `web_search_20260209` tool + `code-execution-web-tools` beta header work fine on Foundry). Kept the `throw: false` on `requestUrl` so the adapter surfaces the provider's real error body instead of a bare "Request failed, status N".
- **Build auto-deploy**: `esbuild.config.mjs` now copies `main.js`/`manifest.json`/`styles.css` to the vault plugin folder AND `C:\Users\User\OneDrive\Across Devices\mobile` after every build (parent-guarded; `AIORG_DEPLOY_TARGETS` override).

### Files Affected
- Modified: `src/services/apiKeyHelpers.ts` (Azure-first resolver), `src/services/research/adapters/claudeWebSearchAdapter.ts` (revert + `throw:false`), `esbuild.config.mjs` (post-build auto-deploy), `tests/claudeWebSearchAdapter.test.ts` (Azure dynamic-tool path test).
- Created: `tests/apiKeyHelpersClaudeWebSearch.test.ts` (key-source precedence: Azure-on override, non-Azure dedicated, direct-claude main).

### Verification
- Live (CDP-attached Obsidian): **both modes → HTTP 200** with web results. `azure-claude` → Foundry key → Azure endpoint (Bearer); `claude` (Azure off) → dedicated private key → `api.anthropic.com` (x-api-key). Setting flipped + restored in-memory, never persisted.
- 5430 unit tests pass, tsc clean, lint 0 errors.

### Decisions Made
- Key resolution is **provider-gated, not key-presence-gated** — a dedicated key must never be Bearer-sent to Azure. Matches the documented intent (dedicated key = non-Azure transport only).
- Build auto-deploy targets vault + OneDrive only (per user request); `docs/mobile/` staging stays manual/optional.

### Next Steps
- None. (Outside the repo: restart Obsidian to drop the `--remote-debugging-port=9222` used for investigation; rotate the Azure key shared during debugging.)

---

## 2026-06-04 — Unified feature taxonomy (one SSOT, two projected surfaces)

Implemented [docs/completed/unified-feature-taxonomy.md](docs/completed/unified-feature-taxonomy.md) end-to-end via an autonomous clustered `/cycle`. Kills the taxonomy-drift class between the **Features settings menu** and the **Command Picker**: both now derive their top-level grouping from ONE shared **workflow-stage** vocabulary (`capture/create/refine/find/maintain`), and `crossSurfaceTaxonomy.test.ts` fails the build if they disagree. Originated from a `/brainstorm --with-gemini` IA-coherence session.

### Changes
- **Cluster A — SSOT + settings projection**: new `core/workflowStages.ts` (`WorkflowStage` union + `WORKFLOW_STAGES` + `FeatureBoundary='external-account'`, pure — no i18n/Lucide). `core/features.ts` `FeatureDef.cluster`→`stage` + `boundary[]`; all 24 features re-staged; `FeatureCluster`/`FEATURE_CLUSTERS` dropped. New pure `services/featureProjection.ts` (`projectSettingsGroups` — Core→stages→Integrations, structure-only) consumed by both `FeaturesSettingsSection` and the cross-surface test. `ui/settings/featureStagePresentation.ts` holds the Lucide/i18n group mapping. Shared `t.workflowStages.*`; `features.clusters`→`{core, integrations}`.
- **Cluster B — picker projection + drift-killer**: `PickerCommand.stage` (required on leaves via `cmd()`); `buildCommandCategories` rebuilt onto **Pinned + 5 stages** (Manage retired; web-reader/research→Capture; tag-network/collect/find-embeds→Maintain; quick-peek cross-lists Pinned+Find). `Essentials→Pinned` everywhere (persisted `pickerEssentialsCommandIds`→`pickerPinnedCommandIds` + `migrateOldSettings` copy-forward & category-id remap with dedup; i18n keys; internal consts/class/CSS). New `tests/crossSurfaceTaxonomy.test.ts` enforces the projection contract in CI.
- **Integrations correctness**: `external-account` boundary = genuine remote-account auth → exactly `{kindle, newsletter}`. Local tools `bases`+`notebooklm` render under Maintain (an audit + Gemini catch — mislabeling would falsely signal vault data leaving the device).

### Files Affected
- Created: `core/workflowStages.ts`, `services/featureProjection.ts`, `ui/settings/featureStagePresentation.ts`, `tests/{featureProjection,crossSurfaceTaxonomy}.test.ts`.
- Modified: `core/features.ts`, `core/settings.ts`, `main.ts`, `ui/modals/CommandPickerModal.ts`, `ui/settings/{FeaturesSettingsSection,InterfaceSettingsSection}.ts`, `i18n/{types,en}.ts`, `tests/{featureRegistry,commandPicker,commandPickerFeatureGating,settingsMigration}.test.ts`.

### Decisions Made
- **Picker stays hand-built; `leaf.stage` is asserted metadata, not a runtime grouping key** — avoided a projection engine that would relocate drift-free icon/alias/legacyHome metadata (right-sizing). The CI invariant is the drift-killer, not a fold.
- **"No contradictory homes" = no UNDECLARED divergence** — settings Integrations float + per-leaf stage overrides are allowed but must trace to a declared field (`core`/`boundary`/enumerated `leaf.stage`/`pinned`); the test enumerates every override.
- **`FeatureBoundary` reduced to `external-account` only** (YAGNI — dropped speculative `needs-key`/`vault-wide`/`experimental`).

### Audit
- `/cycle` autonomous, two clusters. GPT per-cluster + union code audits: all HIGHs triaged as pre-existing whole-repo patterns or repeat false positives (duplicate-import; tsc clean); genuine in-diff findings (discriminated `SettingsGroup`, readonly `boundary`, stronger tie-order test, completed i18n + internal `Essentials→Pinned` rename) fixed.
- **Consolidated Gemini gate: APPROVE** — architectural coherence "Strong"; `crossSurfaceTaxonomy` called "a brilliant architectural enforcement mechanism"; `projectSettingsGroups`/`resolveEnable` "flawless." Sole LOW (internal naming) fixed before ship.
- Verification: 5426 unit tests pass, lint 0 errors, tsc clean, `npm run build` OK, `test:auto` 45/45.

### Next Steps
- None — feature complete. (Future: a 6th "Study" stage for flashcards/narration if that cohort grows; richer enable-friction ordering — both deferred YAGNI.)

---

## 2026-06-04 — Feature toggles (per-feature on/off gating + Features settings UI)

Implemented [docs/completed/feature-toggles.md](docs/completed/feature-toggles.md) end-to-end via a clustered `/cycle` (A: read-side gating; B: toggle UI). A **Features** settings section turns each feature on/off; OFF hides its commands/settings/picker-leaves/views/chat-mode and skips its background-service init. Default is **Lean**; lifecycle is reload-to-apply.

### Changes
- **SSOT (Phase 1)**: `core/features.ts` (deep-frozen `FEATURE_REGISTRY` + `FeatureId` + five ownership maps) + pure `services/featureService.ts` (`isFeatureEnabled` fail-closed on unknown/malformed/cycle; `resolveEnable`/`resolveDisable`/`dependentsOf`; `defaultFeatureFlags`). `migrateOldSettings` seeds the Lean set + absorbs legacy masters (`enableSemanticSearch`→`semantic-search`, `newsletterEnabled`→`newsletter`).
- **Gating (Phase 2)**: six sites — `registerCommands` loop (`REGISTER_BY_FEATURE`), picker leaf `feature` filter + empty group/category suppression, `main.ts` views/gutter/context-menu + bg-service init, `UnifiedChatModal` handler map (`CHATMODE_FEATURE`), procedural settings tab via `renderIfEnabled` + render-spy + empty-umbrella removal. FT-11 sweep migrated all gating readers off the legacy flags; FT-9b extracted `registerMermaidChatCommand`/`registerPresentationCommands`/`registerInsertRelatedNotesCommand` so disabled features don't leak into the native palette. `filterEnabledActions` (FT-13) gates in-app action lists.
- **Toggle UI (Phase 3)**: `FeaturesSettingsSection` (cluster-grouped, core locked, dependency cascade-confirm) + `applyFeatureFlags` (single-flight, full-snapshot revert, `teardownFeature` on toggle-off, awaited re-render, reload Notice) + first-run intro Notice + `t.features.*` i18n.

### Files Affected
- Created: `core/features.ts`, `services/featureService.ts`, `ui/utils/featureActions.ts`, `ui/settings/FeaturesSettingsSection.ts`, `ui/modals/FeatureDisableConfirmModal.ts` + 8 test files.
- Modified: `commands/index.ts`, `commands/{chatCommands,smartNoteCommands}.ts`, `main.ts`, `core/settings.ts`, `ui/settings/AIOrganiserSettingTab.ts`, `ui/modals/{CommandPickerModal,commandPickerViewModel,UnifiedChatModal,EnhanceNoteModal}.ts`, `ui/contextMenu.ts`, `i18n/{types,en}.ts`, + 11 files swept for legacy-flag gating reads.

### Decisions Made
- Teardown lives as a plugin method (`teardownFeature`), not a registry field — keeps `core/features.ts` a pure data module (mirrors the sibling-map pattern).
- `presentation` gained a real register-fn (FT-9b) despite the plan modelling it as command-less — live code registered `presentation-chat`/`select-presentation-slide` under core `chat`.

### Audit
- Cluster A: GPT-5.4 R1→R2→R3 + Gemini gate **APPROVE**. Cluster B: GPT audit (single-flight/frozen-registry/extracted-modal; dismissed a duplicate-import false positive). Consolidated Gemini gate over the union: **R1 CONCERNS** (`removeUmbrellaIfEmpty` selector fragility) → fixed → **R2 APPROVE**. 5404 unit tests · tsc 0 · lint 0 errors.

### Next Steps
- None — feature complete and shipped. Inner legacy `enableSemanticSearch`/`newsletterEnabled` settings toggles are now vestigial (the feature flag is the master); removing those UI controls is a clean future tidy.

---

## 2026-06-04 — LLM gateway-lite (fail-closed profile + observability + contention-safe indexing)

Implemented [docs/completed/llm-gateway-lite.md](docs/completed/llm-gateway-lite.md) end-to-end via a clustered autonomous `/cycle` (3 clusters, GPT-audited per cluster + a consolidated Gemini gate — **architectural coherence Strong**). A thin coordination layer over the existing long-lived LLM service fixes three live-session failures: an Azure routing leak, a background-indexer 429 storm, and invisible call fan-out.

### Changes
- **Fail-closed provider profile (Phase 1)**: `resolveProviderProfile` SSOT + `NullLLMService` (separate class, no network path). Removed the `|| cloudApiKey` Azure personal-key fallback in `main.ts`; a misconfigured Azure setup now installs `NullLLMService` + one Notice. Keystone negative test: misconfigured Azure ⇒ **zero** `requestUrl` calls to any anthropic.com host.
- **Observability (Phase 2)**: provider trust badge in the chat mode-bar (`🏢 Azure` / `👤 Personal` / `💻 Local` / `⚠ not configured`), per-call attribution debug line + logical-call counter in `CloudLLMService`.
- **Contention (Phase 3)**: `ForegroundGate` (ref-counted leak-safe `withForeground` + `onIdle`), `EmbeddingCooldown` (Retry-After + escalating backoff, clamped to 10 min), `EmbeddingQueue` (cap-1 atomic drain — one `maxBatchSize`-chunk request/iteration, no double-billing; typed re-enqueue; 90s timeout; foreground-yield; path-dedup; per-batch completion). `IEmbeddingService` gains typed `reason` + `maxBatchSize`. User-entry flows wrap in `withForeground`.
- **UX (Phase 4)**: `abortableSleep` makes `postWithRetry` backoff cancellable; an aborted op returns a clean `'Aborted'`; a 429 surfaces "retrying in Ns" in the presentation thinking sink.

### Files Affected
- Created: `src/services/providerProfile.ts`, `src/services/llm/nullLLMService.ts`, `src/services/foregroundGate.ts`, `src/services/embeddings/embeddingCooldown.ts`, `src/services/vector/embeddingQueue.ts`, `src/ui/components/providerBadge.ts`, `src/utils/abortableSleep.ts` (+ 7 test files).
- Modified: `src/main.ts` (gate/cooldown/queue lifecycle + fail-closed swap), `src/services/cloudService.ts`, `src/services/llmFacade.ts`, `src/services/types.ts`, `src/services/embeddings/{types,embeddingServiceFactory,openaiEmbeddingService,+5 providers}.ts`, `src/services/vector/vectorStoreService.ts`, `src/services/chat/presentationHtmlService.ts`, `src/ui/chat/PresentationModeHandler.ts`, `src/ui/modals/{UnifiedChatModal,MinutesCreationModal}.ts`, `src/commands/{summarize,translate}Commands.ts`, `src/i18n/{en,types}.ts`, `styles.css`.

### Decisions Made
- **NullLLMService over a flag**: a separate fail-closed class means no method can "forget" the guard — the negative test holds structurally.
- **Cap-1 serializer is the real thundering-herd fix** (not the cooldown alone): the first 429 sets the cooldown before the next request fires.
- **Queue is plugin-scoped** (constructed `onload`, disposed only `onunload`) — `vectorStoreService.dispose()` (settings re-init) must NOT kill it.
- **withForeground wraps at user-entry points**, never inside the embedding/provider services (layering).
- **Consolidated Gemini G1 (silent-truncation HIGH) rebutted as a verified false premise** — `batchGenerateEmbeddings` sizes output to the full input length and loops over all inputs; its fail-fast fix would have regressed the bulk path. Made the contract explicit via a doc comment instead.

### Verification
5283 unit tests pass (274 files). Production build (full tsc incl. tests + 45 integration checks) green. Lint 0 errors. Bundle deployed to vault + `docs/mobile/` + OneDrive Basket.

---

## 2026-06-03 — Presentation web-search grounding (Option A) + feature-toggles plan audit

Two pieces of work. **(1)** Implemented + code-audited **Option A**: presentation `web-search` sources are now LLM-grounded in the deck's attached notes + prompt before dispatch, instead of running the user's literal query verbatim. **(2)** Authored + audited the **feature-toggles plan** (`docs/plans/feature-toggles.md`, gitignored) to implementation-ready (GPT R1–R3 + Gemini ×9 → Strong coherence) — implementation deferred per the agreed sequencing.

### Changes (Option A — shipped)
- `src/services/prompts/presentationChatPrompts.ts`: `buildWebSearchGroundingPrompt()` + `GROUNDED_QUERY_MAX_CHARS` — XML-structured prompt that distils one grounded query; all user/vault fields escaped via `escapeForPrompt`.
- `src/services/chat/presentationSourceService.ts`: `WebSearchGroundingFn`/`WebSearchGroundingContext`/`ResolveOptions`; `resolve()` is now **two-phase** (notes/folders → web-search) so grounding sees resolved note content. `groundQuery()` is the graceful seam (literal fallback on no-grounder/no-context/empty/throw, never throws). Bounds: description ≤2000 chars, 6×1500-char excerpts, grounded query clamped ≤256 chars in-service; abort re-checked after the grounding call; **standalone notes prioritised over folder-derived** for excerpts.
- `src/services/chat/creationSourceController.ts`: threads `groundWebSearchQuery` + `deckDescription`; **forces web-search to bypass the literal-query preload cache** when grounding is active.
- `src/ui/chat/PresentationModeHandler.ts`: `buildWebSearchGrounder(llmCtx)` (via `summarizeText`, single-line clamp); gated on the new setting.
- `src/core/settings.ts` + `AIChatSettingsSection.ts` + i18n: `presentationGroundWebSearch` (default **true**) — privacy off-switch surfacing that note-derived terms reach the search provider.
- Tests: +37 across `presentationSourceService` (grounding, fallbacks, abort, caps, standalone-priority, read-failure), `creationSourceController` (cache bypass), `presentationChatPrompts` (prompt structure + injection escaping). **5199 unit tests green**, lint 0 errors.

### Decisions Made
- **Grounding is automatic but bounded + cancellable + privacy-gated**: notes already reach the LLM as deck sources, so the only new exfiltration surface is a ≤256-char distilled query → search provider; the default-on setting gives an explicit off-switch.
- **`ref` stays the literal query** (stable cache/dedup identity); the grounded query steers dispatch and is noted in the content header when it differs.
- **Audit convergence**: code audit R2 (security+correctness) PASS, 0 findings; Gemini in-scope findings fixed; deferred findings (`projectService` regex frontmatter, `exportService` BOM, `presentationSourceBudget` folder-floor) are **pre-existing code in files this diff did not touch**.

### Next Steps
- Implement feature-toggles (E) when scheduled; the per-feature folder-floor budget behaviour (Gemini, out-of-scope) is a candidate pre-existing-debt cleanup.

---

## 2026-06-02 — Slides side-rail workspace Phase 2 (vertical filmstrip)

Implemented Phase 2 of [docs/plans/slides-side-rail-workspace.md](docs/plans/slides-side-rail-workspace.md) — a thumbnail navigator left of the slide canvas. A real-Chromium spike validated rastering each slide via SVG `<foreignObject>` → `<img>` → `<canvas>` → PNG data-URL: renders the real slide, no canvas taint, **no script execution** (images don't run scripts), **no external fetch** (Phase-1 sanitization restricts sub-resources to `data:`), and slide CSS never touches the host DOM. Code-audited (GPT R1→R2 + Gemini APPROVE).

### Changes
- `src/services/chat/slideThumbnailProvider.ts` (new): offscreen raster from `this.html`, LRU cache keyed by deck version, `AbortSignal`, CDATA-terminator escaping, `XMLSerializer` for valid XHTML; injectable `rasterize` for tests.
- `src/ui/components/SlideFilmstrip.ts` (new): presentational button group, **sequential** thumbnail load (bounded concurrency), `aria-current` + Arrow/Home/End keyboard nav, hidden at ≤1 slide, `listen()` cleanup, `data:image/png`-only `src` guard.
- `PresentationModeHandler`: filmstrip in the canvas region (inside the canvas grid cell → side-rail grid untouched), wired to `navigateToSlide`, refreshed on deck mutation, disposed. `styles.css`: filmstrip layout, hidden on narrow widths.
- Tests: `tests/slideThumbnailProvider.test.ts` (9), `tests/SlideFilmstrip.test.ts` (7). 4936 unit tests green.

### Decisions Made
- **Raster, not HTML clone**: cloning slide HTML into the host DOM would render untrusted slide CSS outside the sandbox — rejected. Inert PNG thumbnails keep the boundary.
- **Sequential load + tight `data:image/png` guard** (audit): no unbounded concurrent rasterization; only the provider's exact PNG contract reaches `img.src`.
- Pre-existing arch debt (god-object handler, dual deck SoT, hardcoded mode registries) + side-rail e2e spec remain **deferred** — out of Phase-2 scope.

### Next Steps
- Phase 3 (mobile bottom-sheet + filmstrip horizontal strip on narrow widths); optional SlideIframePreview-hardening pass for the deferred debt.

---

## 2026-06-02 — Slides chat UX polish (create-state layout + CTA emphasis)

Two small fixes to the Slides chat surfaced by live use:
- **Create-state layout**: in presentation mode with no deck yet, the empty chat transcript was a giant void. `PresentationLayoutController` now sets a `ai-organiser-pres-create` marker (mode === presentation && !hasDeck); CSS hides the empty transcript and vertically centres the create form + composer + actions below the mode tabs (balanced auto-margins). Cleared once a deck exists (side-rail grid takes over). Test added.
- **CTA emphasis**: "Save as HTML note" was the purple CTA (mis-signalled as primary). Removed its `isDefault`; promoted the composer **send button** to the CTA — the primary action in every chat mode.

Files: `PresentationLayoutController.ts`, `styles.css`, `UnifiedChatModal.ts`, `PresentationModeHandler.ts`, `tests/presentationLayoutController.test.ts`. 4921 tests green.

---

## 2026-06-02 — Presentation sanitizer hardening (Phase 2: iframe CSP/sandbox)

Implemented Phase 2 of [docs/plans/presentation-sanitizer-hardening.md](docs/plans/presentation-sanitizer-hardening.md) — **Decision-7 Outcome A (Harden)**. A real-Chromium spike proved the injected slide runtime was already CSP-blocked (so click-to-edit was already dead) and that an injected attacker script is already blocked under `default-src 'none'`. So: dropped `allow-scripts` from the preview iframe sandbox (now `allow-same-origin` only — the parent still reads `contentDocument` for nav/export), removed the dead runtime injection, and added a real-browser e2e harness proving the CSP + sandbox block scripts. Code-audited (GPT + Gemini APPROVE).

### Changes
- `src/ui/components/SlideIframePreview.ts`: sandbox `allow-same-origin allow-scripts` → `allow-same-origin`; removed dead `<script>` runtime injection; documented the boundary (CSP + DOMPurify; sandbox now a real second layer).
- `playwright.config.ts` (new) + `tests/e2e/presentationSanitizerCsp.spec.ts` (new, 3 Chromium tests) + `npm run test:e2e` script + `.gitignore` for `test-results/`.

### Decisions Made
- **Outcome A over B**: the runtime was already CSP-dead, so `allow-scripts` was dead surface — dropping it is strictly safer with no functional loss beyond the already-broken in-iframe click-to-edit (chat refine + prev/next nav unaffected).
- Pre-existing SlideIframePreview debt the audit surfaced (DOM-fix CSS caps, nonce length, focus mgmt, announce i18n) is **deferred** to a future component-hardening pass — out of Phase-2 scope.

### Next Steps
- Optional Phase 3 (svgSanitize absorption); optional SlideIframePreview-hardening pass for the deferred debt.

---

## 2026-06-02 — Presentation sanitizer hardening (Phase 1: regex → DOMPurify)

Implemented Phase 1 of [docs/plans/presentation-sanitizer-hardening.md](docs/plans/presentation-sanitizer-hardening.md) — replaced the regex/string-rewrite sanitizer for LLM-generated slide HTML with a **DOMPurify** engine, closing the parser-differential bypass class the code audit flagged HIGH. Code-audited (GPT R1→R2 + Gemini R1→R3 APPROVE); see [audit summary](docs/plans/presentation-sanitizer-hardening-audit-summary.md).

### Changes
- **`src/utils/presentationSanitizePolicy.ts`** (new, neutral SSOT): allowlists, `isAllowedPresentationUrl` matrix, `parsePresentationDataImageUrl` (decoded-byte measurement), `extractCssUrls` (robust, fail-closed), budget constants. No DOM/DOMPurify import.
- **`src/services/chat/presentationSanitizer.ts`**: rewritten on DOMPurify — singleton engine + per-call `activeCtx` (enforced re-entrancy guard) + hooks (per-element URL policy, CSS-property allowlist via CSSOM, anchor `rel` canonicalisation) + post-walk image/byte budgets + richer typed `SanitizeResult` (`status`/`removed`/`resources`/`budgetHit`) + **fail-closed** on any error. Same signature; consumers unchanged.
- **`src/utils/svgSanitize.ts`**: derives tags + attrs from the shared policy (M6); input-size budget (M7); external-paint detection via the robust extractor (fixes a backtracking false-positive).
- **`dompurify`** added as a bundled dependency (~45 KB; ships its own types).
- **`tests/presentationSanitizer.test.ts`**: 44-test security corpus (classic + mXSS/parser-differential + SVG + anchor + CSS allowlist + budgets + result contract + golden parity + fail-open regression).

### Decisions Made
- **DOMPurify, not a hand-rolled DOMParser walk** — stop owning the XSS arms race; the engine is the industry answer to parser differentials.
- **Strict allowlist** — `ALLOW_DATA_ATTR/ARIA:false` + enumerated data-*/aria- (per plan + Gemini-G2); CSS url() validation **fails closed** on unparseable tokens (Gemini-G1).
- **Phase 2 deferred** — iframe CSP spike (Decision 7) + real-browser Playwright CSP/parity tests need an Obsidian/Playwright e2e harness that doesn't exist yet; the SlideIframePreview findings the audit surfaced belong there.

### Files Affected
- `src/utils/presentationSanitizePolicy.ts` (new), `src/services/chat/presentationSanitizer.ts`, `src/utils/svgSanitize.ts`, `tests/presentationSanitizer.test.ts`, `package.json`, `package-lock.json`

### Next Steps
- Phase 2: Decision-7 iframe CSP spike → CSP Outcome A/B + `allow-scripts` decision + `tests/e2e/presentationSanitizerCsp.spec.ts` (Chromium).

---

## 2026-06-02 — Slides side-rail workspace (Phase 1) + preview quick-wins

Implemented Phase 1 of [docs/plans/slides-side-rail-workspace.md](docs/plans/slides-side-rail-workspace.md) — the chat-driven Slides mode becomes a canvas-dominant **side-rail workspace** so the 16:9 slide is width-bound (large) instead of height-bound (tiny). Plan audited (GPT 3 rounds + Gemini APPROVE); code audited (GPT R1→R2 + Gemini APPROVE) — see [audit summary](docs/plans/slides-side-rail-workspace-audit-summary.md).

### Changes
- **PresentationLayoutController** (`src/ui/controllers/`): owns a `.ai-organiser-pres-workspace` marker class that activates a CSS grid; reversibly reparents the transcript + composer into a `.ai-organiser-pres-rail` wrapper; resizer (`role=separator`, keyboard-operable) + collapse/expand toggle (out of grid flow, reachable when the rail is `inert`); modal-measured `.ai-organiser-pres-narrow` fallback (NOT viewport `@media`); persists RAW width, clamps on read.
- **Earlier quick-wins** (already shipped): zoom in/out/Fit on the preview, `margin:auto` centering + scaler scroll, 3:1 preview split, status events (Saved/Exported/Polished) demoted to toasts + a render-time filter hiding `system` bubbles in Slides mode.
- **Settings**: `presLayout` slice (railCollapsed/railWidthPx/filmstripCollapsed) + `migrateOldSettings` backfill.
- **i18n**: `presentationLayout` namespace (collapse/expand/resize labels).

### Files Affected
- `src/ui/controllers/PresentationLayoutController.ts` (new) — the layout controller
- `src/ui/controllers/presentationLayoutConstants.ts` (new) — TS-owned clamp constants + `clampRailWidth`
- `tests/presentationLayoutController.test.ts` (new) — 17 tests
- `src/ui/modals/UnifiedChatModal.ts` — construct controller, `syncPresentationLayout()`, dispose
- `src/ui/chat/PresentationModeHandler.ts` — `getLayoutState()`
- `src/core/settings.ts`, `src/i18n/{types,en}.ts`, `styles.css`

### Decisions Made
- **Conditional CSS grid + thin controller, NOT a fork** — all 5 modal regions are direct children of contentEl, so a marker-class grid repositions them with one reversible reparent; the other 5 chat modes stay byte-identical.
- **Activation via controller-owned marker class**, never the preview's internal `:has()` class (decoupled, survives loading/error).
- Sanitizer HIGHs surfaced by the audit are **pre-existing, out-of-scope** (a separate hardening pass; `294211a` already addressed a batch).

### Next Steps
- Phase 2: vertical filmstrip (`SlideFilmstrip` + `SlideThumbnailProvider`).
- Phase 3: mobile bottom-sheet fallback + Obsidian-Playwright e2e harness for `tests/e2e/slides-side-rail.spec.ts`.

---

## 2026-06-01 — Slides: retire the legacy HTML presentation engine (Stages 0–4a)

Implemented [docs/plans/retire-legacy-html-engine.md](docs/plans/retire-legacy-html-engine.md) — structured-IR is now the only presentation path. Commits `c2d4af0` (Stage 1) → `1cbb772` (Stage 2) → `36cffa7` (Stage 3+3.1) → `16ef0ad` (Stage 4a).

### Changes
- **Stage 1**: removed the export-engine dropdown; `migrateOldSettings` coerces stored `'html-legacy'` → `'structured-ir'`.
- **Stage 2** ([PresentationModeHandler.ts](src/ui/chat/PresentationModeHandler.ts)): `runGenerate→generateIr` and `runRefine→refineIr` are IR-only with an explicit error on failure (no silent raw-HTML fallback). `runScopedEdit` ported to `refineDeckIrSelective` on the selected slide(s) — IR-native (element precision → slide-level; undo via versions). `PresentationVersion` now snapshots the deck IR; `restoreVersion` restores it. **Invariant: `html != null` ⇒ `deckIr != null` and not stale.**
- **Stage 3 + 3.1**: deleted `deckIrStale` + `invalidateDeckIr` + every `!stale`/engine guard; dropped the legacy HTML polish loop (IR `polishDeckIr` only); PPTX export always renders from IR. Memoised `resolveExportTheme` by a settings signature; localised the whole-deck polish version label.
- **Stage 4a**: narrowed `presentationExportEngine` to `'structured-ir'`; removed the now-dead `SlideDiffModal` machinery from the handler; removed unused `exportEngine*` i18n keys; updated stale "HTML is the source of truth" headers.
- **Audits**: two GPT-5.4 `/audit-code` checkpoints (after Stage 2 + final). In-scope findings (IR-only PPTX, theme cache, localised labels, always-persist deckIr, enum narrowing, headers) all addressed. Legacy sessions without a persisted `deckIr` load view-only and degrade gracefully.
- **Deferred — Stage 4b** (own follow-up PR): delete the orphaned `generateHtml`/`generateHtmlStream`/`refineHtml`/`refineHtmlScoped` services + `SlideDiffModal.ts` + `RefineScoped*` types + their tests. Fully decoupled (no live caller) but `presentationHtmlService.ts` shares prompt builders between the live IR functions and the dead HTML ones, so trimming needs per-symbol review — best after production validation of the IR-only paths.
- Full tsc 0, lint 0, 4907 vitest pass.

---

## 2026-06-01 — Slides: fix preview collapse as chat grows + per-slide background override

### Changes
- **Preview shrank to a tiny slide as the chat grew**: the pres-mode chat transcript was `flex: 0 1 auto` (content-sized), so each new message claimed vertical space and squeezed the `flex:1` preview to nothing. Fixed in [styles.css](styles.css): the preview takes `flex: 2 1 0` with a `min-height: 300px` floor; the transcript is `flex: 1 1 0; min-height: 120px; overflow-y: auto` so it scrolls internally instead of pushing the preview. (Kept the double-rAF re-scale for the load-timing case.)
- **Per-slide background override** (chat "change the title slide background to white" did nothing — backgrounds were 100% theme-driven, no IR field): added optional `background` (6-digit hex) to `SlideIr` ([slideIr.ts](src/services/presentationIr/slideIr.ts)) + a shared `contrastTextColor()` (perceptual luminance → readable text). Both renderers ([irToHtml](src/services/presentationIr/irToHtml.ts), [irToPptx](src/services/presentationIr/irToPptx.ts)) honour the override on title/section/closing + content title/subtitle, auto-picking dark/light text so "white background" never leaves white text invisible. The IR prompt now documents `background` and tells the LLM to set it only when the user asks. So chat "make the first/last slides white" now works.
- **Tests**: +1 (background override + auto-contrast in irToHtml). Golden fixtures intact. Full tsc 0, lint 0, 4907 vitest pass.

---

## 2026-06-01 — Presentation: consolidate preview/commit paths + fix blank render + auto-scale

### Changes
- **Blank render after a deck change**: the preview was updated by 6 ad-hoc `setHtml` call sites with varying navigate/quality/clamp logic, and `restoreVersion` updated `this.html` but never refreshed the preview at all. Consolidated into ONE [`refreshPreview()`](src/ui/chat/PresentationModeHandler.ts) (clamps `activeSlideIndex` to the current slide count, projects editor HTML, restores the active slide, re-applies quality). Every deck-mutation path now routes through it, including `restoreVersion` (which now also re-renders the version nav counter in a stable host).
- **Auto-scale too small after re-render**: on a re-render the iframe `load` fired before the flex layout allocated the wrapper height, so `updateScale` measured a tiny box and the ResizeObserver never corrected it (real size never changed). Added a double-rAF re-scale in [`onIframeLoad`](src/ui/components/SlideIframePreview.ts) so it re-measures once layout settles.
- **Post-mutation drift** (the deeper inconsistency): the "commit a new deck" sequence was duplicated across generate/refine/whole-deck-polish/selective-polish with drift — **polish skipped `updateReliability` + `runQualityCheck` + the background quality scan**, so quality went stale after a polish. Consolidated into one [`commitDeckMutation()`](src/ui/chat/PresentationModeHandler.ts) (set deck/html → refreshPreview → pushVersion → updateReliability → runQualityCheck → clearSelection → setPhase → background scan). Routed refine, whole-deck polish, and selective polish through it; selective polish now re-scans quality instead of hand-filtering stale findings (also handles split-induced index shifts naturally).
- **Tests**: handler "selective success" updated to assert the consolidated commit (deck/html replaced, quality re-scanned, version pushed). Full tsc 0, lint 0, 4906 vitest pass.

---

## 2026-06-01 — Per-slide Polish: allow 1→N slide expansion (split overloaded slides)

### Changes
- **Reversed the "never split, condense instead" constraint** from the prior fix: a selected slide can now legitimately come back as MULTIPLE slides when overloaded.
- **1→N expansion** ([refineDeckIrSelective.ts](src/services/chat/refineDeckIrSelective.ts)): output shape changed from `{slideIndex, slide}` to `{slideIndex, slides: Slide[]}` (1+ slides per selected index; tolerant of the singular `slide` form). `validateAndSplice` inserts the replacement slides at the selected position (shifting later slides), preserves the original `slide.id` on the first replacement, assigns fresh unique ids (`freshId`) to extras, caps a single split at `MAX_SLIDES_PER_SPLIT = 4`, and re-validates the whole deck (≤60 slides via `validateDeckIr`). Unselected slides untouched. Single self-repair retained.
- **Handler** ([PresentationModeHandler.ts](src/ui/chat/PresentationModeHandler.ts)): when a split changes the slide count, all per-slide findings are dropped (indices shifted); otherwise just the polished slides'.
- **Chat path unchanged**: the whole-deck refine already grows the deck — "add a slide about X" / "split slide 5" works via normal chat (only initial generation pins the count).
- **Tests**: +2 (1→N split with unique ids + shifted neighbours; reject split beyond the cap). 25 service tests; full tsc 0, lint 0, 92 presentation tests pass.

---

## 2026-06-01 — Per-slide Polish: fix shape-mismatch (split→condense + single repair)

### Changes
- **Root cause**: auto-detected findings like "slide is overloaded → split into multiple slides" made the LLM return MORE slides than the selective contract allows (one replacement per selected index) → `shape-mismatch` ("AI returned an unexpected number of slides").
- **Prompt** (`buildSelectivePrompt` in [refineDeckIrSelective.ts](src/services/chat/refineDeckIrSelective.ts)): hardened the fixed-count rule — exactly one replacement per requested slideIndex; never split/merge/add/remove; condense an overloaded slide instead of splitting it.
- **Single self-repair**: the service re-asks ONCE on a recoverable post-LLM failure (shape/index/json/schema), echoing the validation error + exact required indices. Extracted `validateAndSplice` (pure parse+validate+splice) reused for both the first response and the repair; added `isRecoverableError` + `buildSelectiveRepairPrompt`. Revises the plan's deliberate no-repair v1 decision now that real usage shows the miscount is common.
- **Tests**: +2 (repair recovers a shape-mismatch; never retries more than once). 23 service tests pass; tsc 0, lint 0.

---

## 2026-06-01 — Slides: model-aware source budget, Polish autodetect+robustness, IR icons restored

### Changes
- **Model-aware source budget** ([presentationSourceBudget.ts](src/services/chat/presentationSourceBudget.ts)): replaced the flat 40K-char cap (+ per-kind 8K note / 4K web caps) with `computeSourceBudgetChars(provider, model)` — a slice of the actual context window (floor 24K, ceiling 600K). `allocateBudget(sources, totalBudgetChars)` now passes content through UNTRUNCATED when it fits, truncating only when over budget (folder→web→standalone priority). The resolver ([presentationSourceService.ts](src/services/chat/presentationSourceService.ts)) reads FULL content; the budget allocator is the single truncation point. Handler computes the budget from settings and threads it via `resolveForSubmit({ totalBudgetChars })`.
- **Polish autodetect + robustness** ([PresentationModeHandler.ts](src/ui/chat/PresentationModeHandler.ts)): `handlePolish` now runs the autodetect quality scan (`ensureQualityFindings`) before opening the per-slide modal so the boxes prefill with detected issues ("Analysing slides…" shown). Fixed the legacy/HTML polish **no-op** (it broke out of the loop when there were no findings → did nothing; now runs a general polish pass). Hardened `openPolishSelector` so a modal-open failure clears the single-flight `activePolish` guard + shows a Notice (was a latent permanent-silent-no-op). Added a `Polish routing —` debug log.
- **IR icons restored** ([slideIr.ts](src/services/presentationIr/slideIr.ts), [irToHtml.ts](src/services/presentationIr/irToHtml.ts), [irToPptx.ts](src/services/presentationIr/irToPptx.ts), [irPrompts.ts](src/services/presentationIr/irPrompts.ts)): the IR path had dropped icons entirely (unused schema field, no prompt instruction, no rendering). Added optional emoji `icon` to stat-grid cards (existed) + process-flow steps; the prompt now asks for one relevant emoji per card/step; both renderers draw them (HTML above value/title, PPTX inline). Emoji chosen for portability (renders in preview AND survives PPTX export).
- **i18n**: `slideCreateSourceViewResults/HideResults/ResultsEmpty` (web-search preview, prior commit) + `polishSelector.analysingLabel`.
- **Tests**: budget rewritten for pass-through + `computeSourceBudgetChars`; `getResolvedSources` (controller); irToHtml icon render; modal/handler updated for `analysingLabel` + pre-scan stub. Full tsc 0 errors, 4902 vitest pass, 47 automated checks, lint 0 errors.
- **Decision**: legacy HTML presentation engine → staged retirement planned (own cycle) per user.

---

## 2026-06-01 — Web-search source results preview (Slides create panel)

### Changes
- **Problem**: in the Slides create panel, adding a web-search source runs the search eagerly (`preloadAsync`) and caches the retrieved content, but the content was never surfaced — the user only saw a green ✓ with no way to see what the search found.
- **Fix**: resolved web-search rows now render a collapsed-by-default, expandable `<details>` preview of the retrieved content ([src/ui/chat/presentation/CreatePanel.ts](src/ui/chat/presentation/CreatePanel.ts) `renderWebSearchPreview`). Collapsed so it never crowds the source list until expanded; summary toggles "View results" ↔ "Hide results".
- **Controller**: new `getResolvedSources(index)` on [creationSourceController.ts](src/services/chat/creationSourceController.ts) exposes the cached `PromptSource[]` for preview UI.
- **i18n**: `slideCreateSourceViewResults` / `slideCreateSourceHideResults` / `slideCreateSourceResultsEmpty` (en + zh + types + CreatePanelT Pick).
- **CSS**: `.ai-organiser-pres-create-source-preview*` (full-width line below the row via `flex-wrap`; scrollable `pre-wrap` body capped at 14em).
- **Tests**: 2 new `creationSourceController.getResolvedSources` cases (retrieved content after preload; empty for unresolved/out-of-range). Full `tsc` 0 errors, i18n parity green.

---

## 2026-06-01 — Per-slide polish (PolishSelectorModal + selective deck-IR refine) + working-tree test alignment

### Changes
- **New service — `refineDeckIrSelective`** ([src/services/chat/refineDeckIrSelective.ts](src/services/chat/refineDeckIrSelective.ts)): selective per-slide deck-IR refine with an all-or-nothing splice contract. Single `summarizeText` call (no 1-repair, intentional divergence from whole-deck `refineDeckIr`). Layered validation — pre-LLM (empty/duplicate/out-of-range selections + provider-aware token-budget guard via `isContentTooLarge` on the **full assembled prompt**) then post-LLM (`tryExtractJson` → shape/length → duplicate-returned-index → exact index-set match → per-slice `SlideIrSchema.safeParse` → deck-level `validateDeckIr` on the spliced candidate). Force-preserves the original `slide.id` on every replacement. Any layer failure → typed `Result.err('<code>: <detail>')`; never throws. `parseRefineErrorCode` decodes the prefix back to a `RefineErrorCode`.
- **New contract module** ([src/services/chat/refineDeckIrSelectiveTypes.ts](src/services/chat/refineDeckIrSelectiveTypes.ts)): `RefineErrorCode` union + `REFINE_ERROR_CODES` set both derived from one `CODES` const array. Neutral module so `i18n/types.ts` imports the union without depending on a service.
- **New modal — `PolishSelectorModal`** ([src/ui/modals/PolishSelectorModal.ts](src/ui/modals/PolishSelectorModal.ts)): pure IoC UI component. Privacy notice (`role=note`), optional deck-wide findings block, "All slides" escape hatch, per-slide checkbox + textarea rows pre-filled from `QualityFinding`s, error banner (`role=alert`), Cancel + Action row. Stays open through the LLM call so the draft survives any failure. Lifecycle-clean via `listen()` + `cleanups`. CSS prefixed `ai-organiser-polish-*`.
- **Handler wiring** ([src/ui/chat/PresentationModeHandler.ts](src/ui/chat/PresentationModeHandler.ts)): `handlePolish` routes IR-backed decks with >1 slide to `PolishSelectorModal` (single-slide IR + legacy HTML keep the existing whole-deck path, extracted to `runWholeDeckPolish`). New `openPolishSelector` + `runPolishSubmit`: selective path wrapped in `withProgressResult`; mutates deck/html/quality/version state only after `Result.ok`; invalidates stale findings for changed slides + zeroes stale scores; pushes a 1-based version label. Single-flight `activePolish` guard (closed in `cancelActiveOperation`).
- **i18n**: `modals.polishSelector` slice added to `types.ts` (`errorByCode: Record<RefineErrorCode, string>`), `en.ts`, `zh-cn.ts`.
- **Tests (3 new, 44 cases)**: `tests/refineDeckIrSelective.test.ts` (21), `tests/PolishSelectorModal.test.ts` (14), `tests/presentationModeHandler.polish.test.ts` (9).
- **Code audit**: GPT-5.4 R1 (1H/11M/3L) → fixed 5 (token-guard fidelity, CSS prefix, `raw` type, derived codes, comment), dismissed 10 as settled/justified plan decisions; Gemini final gate → **APPROVE** (its 2 CONCERNS described the plan pseudocode, not the diff — challenged with evidence). Summary: [docs/plans/per-slide-polish-audit-summary.md](docs/plans/per-slide-polish-audit-summary.md).
- **Working-tree test alignment (required to ship a green tree)**: aligned 6 pre-existing test files to current source contracts from the in-progress presentation-IR / audio / speaker / research work — `claudeWebSearchAdapter.test.ts` (adapter now resolves the `latest-sonnet` sentinel internally → assert resolution + derive tool version, no hardcoded version), `audioNarrationService.test.ts` (`PreparedNarration` now requires `llmIntent`/`fingerprintMtime`), `audioSourcePicker.test.ts` (`AudioSource` union narrowing), `speakerReviewStateCanGenerate.test.ts` (`SpeakerMapping` is now `Record<string,string>`), `transcriptNoteService.test.ts` (`@ts-expect-error` placement), `audioImportService.test.ts` (`createBinary` mock arity). Whole tree now green: full `tsc` 0 errors, 4896 vitest pass, 47 automated checks pass, lint 0 errors.

### Files Affected
- **New (6 + audit summary)**: `src/services/chat/refineDeckIrSelective.ts`, `src/services/chat/refineDeckIrSelectiveTypes.ts`, `src/ui/modals/PolishSelectorModal.ts`, `tests/refineDeckIrSelective.test.ts`, `tests/PolishSelectorModal.test.ts`, `tests/presentationModeHandler.polish.test.ts`, `docs/plans/per-slide-polish-audit-summary.md`.
- **Modified (feature)**: `src/ui/chat/PresentationModeHandler.ts`, `src/i18n/{types,en,zh-cn}.ts`, `styles.css`.
- **Modified (test alignment)**: `tests/{claudeWebSearchAdapter,audioNarrationService,audioSourcePicker,speakerReviewStateCanGenerate,transcriptNoteService,audioImportService}.test.ts`.
- **Note**: this commit also carries a large pre-existing in-progress changeset (presentation structured-IR engine, research adapters) that per-slide-polish builds on — committed together at the user's request after verifying the whole tree is green.

### Decisions Made
- **Full deck sent as read-only LLM context (with a permanent privacy notice)**: extra context prevents drift; the `role=note` disclosure makes the data boundary explicit. Settled across the plan's 6 audit rounds.
- **String-prefix error codes over a forked `Result<T,E>`**: keeps the canonical `Result<T>` intact; `parseRefineErrorCode` round-trips the code for i18n lookup.
- **No 1-repair in the selective path (v1)**: smaller, fully-validated service; the modal keeps the draft for a manual retry on failure.
- **Aligned stale tests to current source (not reverted source)**: the other features' source carries deliberate, commented changes; lagging tests updated to match — version-agnostic assertions where a sentinel resolves, per the always-use-latest-model-sentinels rule.

### Next Steps
- v2 candidates (per plan Out-of-Scope): shared LLM-call+repair+JSON engine; saved polish presets; vault-persisted version history; partial-application on single-slice failure.

---

## 2026-05-31 — Anthropic prompt caching (Phases 1/2/2c/3) + officeparser util-shim cycle fix

### Changes
- **Phase 1 — Cache instrumentation** ([src/services/adapters/claudeAdapter.ts](src/services/adapters/claudeAdapter.ts)): added `logCacheUsage(usage, source)` private method called from both `parseResponseContent` (non-streaming) and `parseStreamingChunk` on `message_start` events. Emits `[Cache] claude {response|stream-start} model=X in=N cache_write=N cache_read=N out=N` via `logger.debug` — silent in production, visible when `debugMode` is on. Foundation for all subsequent phases — no behavioural change.
- **Phase 2 — `SummarizeOptions.stablePrefix` + Claude body shaping** ([src/services/types.ts](src/services/types.ts), [src/services/cloudService.ts](src/services/cloudService.ts)): new optional `stablePrefix` field on `SummarizeOptions`. `buildClaudeSummarizeBody` extracts split into `buildClaudeSystemAndUser(systemPrompt, prompt, modelName, stablePrefix)` helper. When stablePrefix length ≥ per-model minimum (4096 chars for Sonnet/Opus, 8192 for Haiku), emits `system: [{type:text, boilerplate}, {type:text, stablePrefix, cache_control:{type:'ephemeral'}}]`; user message carries only volatile content. Below threshold → falls back to concatenation, no cache_control marker (avoids 1.25× write penalty Anthropic charges for sub-minimum writes). Non-Claude providers (Gemini, OpenAI) silently concatenate via `effectivePrompt` so callers can pass split prompts uniformly without provider branching.
- **Phase 2 — Minutes chunked extraction wiring** ([src/services/minutesService.ts:587-606](src/services/minutesService.ts)): per-chunk extraction loop split into stable header (dictionary + agenda + participants + context summary + format schema via `buildChunkExtractionPrompt`) and volatile per-chunk transcript payload. 90-min meeting → 1 write + 11 reads instead of 12 writes — prefix tokens read at 0.1× after chunk 1.
- **Phase 2c — Single-call + consolidation + intermediate-merge wiring** ([src/services/minutesService.ts:302-336, 672-700, 909-919](src/services/minutesService.ts)): same split applied to the three remaining paths. Short meetings that don't trigger chunking still benefit on truncation retries (`retryIfTruncated` re-fires with same prefix) AND on regeneration (user re-running minutes for same meeting). Consolidation header (`buildStyleConsolidationPrompt`) stable across truncation retries. Intermediate-merge header (`buildIntermediateMergePrompt`) stable across all batches in one reduction pass.
- **Phase 3 — Free Chat stable/volatile split** ([src/ui/chat/ChatModeHandler.ts](src/ui/chat/ChatModeHandler.ts), [src/ui/chat/FreeChatModeHandler.ts:203-333](src/ui/chat/FreeChatModeHandler.ts), [src/ui/modals/UnifiedChatModal.ts:871](src/ui/modals/UnifiedChatModal.ts)): added optional `stablePrefix?: string` to `SendResult` interface. `FreeChatModeHandler.buildPrompt` reorganised so stable parts (auto-memory + global memory + project instructions + project memory + project files + flat attachments) collect into one block, volatile parts (conversation history + RAG retrieval + question) into another. Flat attachments moved BEFORE history so the stable prefix stays contiguous. `UnifiedChatModal` forwards `result.stablePrefix` through `summarizeText` options. Multi-turn sessions cache the system+project+memory+attachments prefix after turn 1; turns 2+ read at 0.1×.
- **officeparser fix — util shim self-recursion cycle** ([esbuild.config.mjs:42-60](esbuild.config.mjs)): root cause of the "n.parseOffice is not a function" cascade users hit when attaching PDFs to Minutes. The original `electronBuiltinShimPlugin` generated shim code containing literal `require('util')` — esbuild's static scanner rewrote that to point at the shim itself, creating an infinite `B_()` cycle that esbuild's cycle detector broke by returning `{}`. Result: `util.inherits` undefined → `file-type → strtok3 → util.inherits(...)` throws inside officeparser's module-load chain → caught → first call's exports cached half-initialised → subsequent calls return broken module with missing `parseOffice`. Fix: shim now resolves require via `window.require || globalThis.require || null` instead of literal `require(...)` — esbuild can't see the call site, no rewrite, no cycle. Diagnostic logging added in [src/services/documentExtractionService.ts:148-172](src/services/documentExtractionService.ts) to surface the actual exception message + defensive null-return when `parseOffice` is missing from the dynamic-import result.
- **Tesseract.js no-op stub** ([src/stubs/tesseractNoop.cjs](src/stubs/tesseractNoop.cjs)): wired via `alias: { 'tesseract.js': ... }` in esbuild config. officeparser eagerly requires tesseract.js at module-load for OCR support; we never enable OCR. Stub provides the full surface (`createWorker`, `createScheduler`, `OEM`, `PSM`, etc.) so officeparser loads cleanly without pulling in Tesseract's Web Worker spawning code (which fails to bundle for Electron renderer anyway). If OCR is ever accidentally enabled, stub returns empty results instead of throwing.
- **Tests** (3 new files + 2 modified): `tests/claudeAdapterCacheUsage.test.ts` (10 tests — instrumentation fires on both code paths, silent when debugMode off, graceful when usage missing); `tests/claudePromptCaching.test.ts` (10 tests — body shape transformation, per-model thresholds, idempotency across calls, no marker for non-Claude providers, composes with adaptive thinking); `tests/freeChatModeHandler.test.ts` extended (5 new tests — stable/volatile split, prefix invariance across turns, prefix-busting on memory mutation); `tests/minutesService.test.ts` updated (5 assertions migrated from `prompt`-only check to combined `prompt + options.stablePrefix` check since style instructions moved out of user message). 4751 unit tests pass.
- **Live verification**: 5 CDP-driven persona-harness runs across the day on `AI-Organiser/Z Tesating run/Test Minutes Hamina 1 1 1.md` (audio + 4 PDFs + agenda docx + 297-term dictionary). Confirmed in production bundle: instrumentation fires (`[Cache]` lines appear in dev console with correct format), officeparser now extracts real text (12473/1001/846 chars per attached doc — vs lossy byte-level fallback before fix), Phase 3 chat wiring fires (3 turns → 3 `[Cache]` lines captured with cache_write=0/cache_read=0 because test had no project/memory/attachments — threshold gate correctly suppressed marker on tiny prefixes, no 1.25× penalty waste). Final manual minutes run with proper audio + full transcript produced minutes file successfully with no console errors.

### Files Affected
- **New (3)**: `src/stubs/tesseractNoop.cjs` (tesseract.js stub), `tests/claudeAdapterCacheUsage.test.ts`, `tests/claudePromptCaching.test.ts`.
- **Modified (10)**: `esbuild.config.mjs` (shim cycle fix + tesseract alias + url+path imports), `src/services/adapters/claudeAdapter.ts` (logCacheUsage hook), `src/services/cloudService.ts` (buildClaudeSystemAndUser helper + effectivePrompt for non-Claude branches), `src/services/documentExtractionService.ts` (officeparser diagnostic logging + null-return guard on missing parseOffice), `src/services/minutesService.ts` (stablePrefix on chunked + single-call + consolidation + intermediate-merge), `src/services/types.ts` (stablePrefix field on SummarizeOptions), `src/ui/chat/ChatModeHandler.ts` (stablePrefix field on SendResult), `src/ui/chat/FreeChatModeHandler.ts` (stable/volatile split in buildPrompt, flat attachments reordered ahead of history), `src/ui/modals/UnifiedChatModal.ts` (forward result.stablePrefix to summarizeText), `tests/freeChatModeHandler.test.ts` (+ buildPrompt tests), `tests/minutesService.test.ts` (assertion updates).

### Decisions Made
- **Conservative per-model thresholds (4096 chars Sonnet/Opus, 8192 Haiku) over Anthropic's stated minimums (1024/2048 tokens)**: real-world prompts vary in chars-per-token (English ~3.5, code ~3, CJK ~1.5). Using 4 chars/token as a defensive estimate guarantees we never write a sub-minimum prefix and pay the 1.25× penalty for nothing. Below-threshold callers get silent concatenation — no observable behaviour change, just no caching engaged.
- **Provider-neutral API surface, Claude-specific implementation**: `stablePrefix` lives on the generic `SummarizeOptions` (not on a Claude-specific helper) so chat/minutes/research/etc callers don't need to branch on provider. Non-Claude paths concatenate transparently. Future Gemini context caching (different API shape — explicit lifecycle + storage fee) can be wired into the same option without changing callers.
- **Stable header in `system` content block, not user message prefix**: Claude Messages API treats system + messages as one continuous context, so functionally identical. But emitting the cached prefix in the system field (Anthropic's recommended pattern) keeps the user message focused on the volatile payload — semantically cleaner and matches their documentation examples.
- **Phase 3 prompt reordering accepted**: moved flat attachments above conversation_history in `FreeChatModeHandler.buildPrompt` to keep the stable prefix contiguous. Prompt-block ordering doesn't materially affect Claude's output quality when blocks are XML-tagged, and this enables caching to work. Documented in the buildPrompt comment.
- **Instrumented FIRST, plumbed SECOND**: Phase 1 (logger-only, no behaviour change) shipped before any caching wiring so we'd be able to measure hit rates immediately when caching turned on. Pattern matched the brainstorm session's "measure before plumb" recommendation.
- **Tesseract stub vs library swap**: chose to stub tesseract.js rather than switch officeparser to a PDF-only alternative (e.g. pdfjs-dist). Stub is one file; library swap would touch every docx/xlsx/pptx flow. We never want OCR; if a user ever does, swapping the stub is trivial.
- **Punted on extending Phase 3 to research / mermaid / other chat surfaces**: only Free Chat wired. ResearchModeHandler and MermaidChatModal have their own prompt builders and conversation-history shapes. Pattern (return `{prompt, stablePrefix}` from SendResult, forward through summarizeText) is now established — extending to those handlers is a one-file change each, deferred until usage data justifies it.

### Next Steps
- Extend Phase 3 to ResearchModeHandler + MermaidChatModal (same `SendResult.stablePrefix` pattern).
- Optional: add a `currentDate` block to FreeChatModeHandler's stable prefix (model genuinely doesn't know today's date; trade-off is cache invalidates daily at midnight). Discussed during this session — held pending user decision.
- Optional: settings toggle to skip the "Low transcript coverage" warning that blocks minutes generation on short/partial transcripts (real friction surfaced this session — user hit it repeatedly during cache verification runs).
- First live `cache_write=N → cache_read=N` pair: run minutes a second time within 5 min on any meeting with a substantial dictionary loaded (the Hamina 297-term dictionary will clear the threshold). Instrumentation + wiring + officeparser fix all in place; purely observation, not engineering.

---

## 2026-05-26 — Multi-segment minutes: full wiring of all 8 deferred items

### Changes
- Resolved every "built but not yet wired" item from the 2026-05-25 MVP slice. Multi-segment is now end-to-end functional in the modal.
- **Modal wiring** ([src/ui/modals/MinutesCreationModal.ts](src/ui/modals/MinutesCreationModal.ts)): instantiate `SectionRegistryController` lazily (matches docController survival pattern), capture `sourceFileAtOpen: TFile` at modal open (R2-M6 — never re-query workspace mid-session), render always-visible "+ Add topic" button next to the modal title + topic chip strip showing the current registry, inline focus-trapped topic-name prompt on click. `handlePickDetectedDocs` now passes the registry + sourceFile into `DocumentMultiPickerModal` AND applies per-row `sectionId` assignments via `docController.setSectionId`. Document list renders `SectionAssignmentSelect` per row when `registry.hasTopics()` (D11 visibility policy).
- **Submit dispatch** ([src/ui/modals/MinutesCreationModal.ts:handleSubmit](src/ui/modals/MinutesCreationModal.ts)): prunes empty topics → computes effective section IDs from doc assignments + general transcript → calls `shouldUseLegacyPath()`. When legacy, today's `generateMinutes()` path runs unchanged. When multi-segment, calls new `generateMultiSegmentMinutes()` with a `MultiSegmentInput` built from state by `buildSegmentsFromState()`. Each segment carries its scoped `contextDocuments` (concat of docs whose `sectionId` matches) but transcripts are general-only for this slice (per-section transcript picker deferred).
- **Service wrapper** ([src/services/minutesService.ts:generateMultiSegmentMinutes](src/services/minutesService.ts)): new `Promise<Result<MinutesGenerationResult>>` entry point. Calls `runMultiSegmentExtraction`, branches on `cancelled` / `allFailed`, renders `MinutesJSON` via `renderMinutesFromJson` (now sections-aware), writes the .md note using the same `buildMinutesFrontmatter` + `buildMinutesJsonComment` machinery as the legacy path. Legacy `generateMinutes()` left untouched — no 30+ test-site migration needed.
- **Renderer** ([src/utils/minutesUtils.ts:injectSegmentSections](src/utils/minutesUtils.ts)): walks `MinutesJSON.sections[]` discriminated union when present. Each kind renders distinctly — `'content'` → `## <name>` header + summary block, `'failed'` → `> [!warning] Section "<name>" could not be processed.` callout with redacted excerpt, `'skipped'` (cancelled) → `> [!info]` callout, `'skipped'` (empty) → silently omitted. Inserts BEFORE the first global rollup header so structure reads as `# title → per-section blocks → ## Decisions/Actions/...`. Legacy mode (no `sections` field) renders byte-identically to today.
- **Controller** ([src/ui/controllers/DocumentHandlingController.ts](src/ui/controllers/DocumentHandlingController.ts)): added `sectionId?: string` field to `DocumentItem` (default `'general'`) + `setSectionId(docId, sectionId)` method. Both `addFromVault` and `detectFromContent` factories initialise `sectionId: 'general'`.
- **Audio state** ([src/ui/components/speakerReviewState.ts](src/ui/components/speakerReviewState.ts)): added `sectionId?: string` field to `AudioAttachItem` (per-section audio dropdown rendering still deferred to the audio-trio component, but the data shape is in place).
- **i18n** ([src/i18n/types.ts](src/i18n/types.ts) + [src/i18n/en.ts](src/i18n/en.ts) + [src/i18n/zh-cn.ts](src/i18n/zh-cn.ts)): full `minutes.sections` namespace implemented in both EN + ZH-CN with all 14 keys (general, addTopicButton, topicNamePlaceholder, topicCreated, topicNameTooLong, topicDuplicateRenamed, sectionAssignmentLabel, topicsSoFar, sectionChipLabel, scopeFilesInNote, scopeAllVault, segmentExtractionFailed, segmentCancelled, consolidationTruncated). Modal references `this.plugin.t.minutes?.sections` for all user-visible strings via `sectionAssignmentLabels()` helper.
- **CSS** ([styles.css](styles.css)): added ~50 lines for `.ai-organiser-minutes-title-row`, `.ai-organiser-minutes-add-topic-btn`, `.ai-organiser-minutes-topic-chips`, `.ai-organiser-minutes-topic-chip`, `.ai-organiser-minutes-topic-prompt-overlay`, `.ai-organiser-minutes-section-select`, `.ai-organiser-minutes-document-section-select`, `.ai-organiser-scoped-file-picker-header`. All use theme variables (`var(--text-accent)`, `var(--background-secondary)`) — no hardcoded colours.
- **Audit-code findings fixed** (5 HIGH from R1 + 4 HIGH from R2): H2 context-docs no longer chunked as transcript (use prompt's `contextSummary` field instead of prepending), H4/H15 metadata camelCase→snake_case transform in consolidation prompt, H6 speaker-mapping collision-safe (composite-key fallback), H8 SectionAssignmentSelect cancel restores last-committed not stale initial, H1/H11 merge-LLM failure falls back to deterministic chunk concatenation (was silently keeping only chunk 0), H5 `customInstructions` + `styleReference` now flow into `ConsolidationPromptOptions` (were dropped), H6/H10 parse-throw caught with try/catch around `parseJsonWithRepair`, H9 picker scope-header captures empty set when active-note count = 0 (was leaking all-vault paths via `getScopedFiles` fallback), H2 dead `transcriptItems` field removed.
- **Tests** ([tests/sectionRegistryController.test.ts](tests/sectionRegistryController.test.ts), [tests/redactionUtils.test.ts](tests/redactionUtils.test.ts), [tests/minutesTypes.test.ts](tests/minutesTypes.test.ts), [tests/vaultFileScope.test.ts](tests/vaultFileScope.test.ts)): 34 new tests covering topic CRUD with duplicate disambiguation, PII redaction with phone-vs-date discrimination, `shouldUseLegacyPath` predicate truth table, `toLegacySpeakerMapping` collision handling, `getScopedFiles` with mock metadataCache.

### Files Affected
- **New (4 test files)**: `tests/sectionRegistryController.test.ts`, `tests/redactionUtils.test.ts`, `tests/minutesTypes.test.ts`, `tests/vaultFileScope.test.ts`.
- **Modified (12)**: `src/ui/modals/MinutesCreationModal.ts` (lazy registry init + "+ Add topic" button + topic chips + submit dispatch + buildSegmentsFromState), `src/services/minutesService.ts` (new `generateMultiSegmentMinutes` method), `src/services/minutes/{minutesTypes,multiSegmentMinutes}.ts` (H6 collision fix + H1/H11 parse-throw guard + H2 context-summary routing + H5 prop passthrough), `src/services/prompts/segmentConsolidationPrompts.ts` (H4/H15 snake_case transform + H5 customInstructions + styleReference), `src/ui/controllers/DocumentHandlingController.ts` (sectionId field + setSectionId), `src/ui/components/speakerReviewState.ts` (sectionId field), `src/ui/components/SectionAssignmentSelect.ts` (H8 lastCommittedSectionId tracking), `src/ui/modals/DocumentMultiPickerModal.ts` (H9 scope-fallback guard), `src/utils/minutesUtils.ts` (injectSegmentSections discriminated-union renderer), `src/i18n/{en,zh-cn}.ts` (full sections namespace), `styles.css` (new modal classes).

### Decisions Made
- **Deviation from plan accepted**: `generateMinutes()` legacy entry stayed unchanged (no Result<T> wrapping). The new `generateMultiSegmentMinutes()` is a parallel method returning `Result<MinutesGenerationResult>`. This avoided migrating 30+ test sites and let the multi-segment path land independently. Documented as scope-narrowing in 2026-05-25 commit; still in force.
- **Per-section transcript still deferred**: this slice only routes documents per-section. The transcript field stays single-textarea (assigned to General). Adding per-topic transcript file pickers would expand modal surface significantly; the plan's `TranscriptItem[]` model is declared but unused. Acceptable because (a) the user's primary scenario is "documents per topic + one shared transcript", and (b) topic transcripts can still be hand-pasted into the General textarea with `## Topic: <name>` headers (the LLM consolidation prompt now handles section identity properly).
- **Per-segment audio assignment NOT wired in trio**: `AudioAttachItem.sectionId` field is in place but the audio trio still doesn't render `SectionAssignmentSelect` per attached audio. Audio-only meetings have access to "+ Add topic" via the modal header but can't yet assign a specific audio file to a topic. Acceptable for this slice; follow-up needed if the user explicitly tests cross-audio-file diarization.
- **R2 audit findings about pre-existing modal patterns** (rerenderModal idempotency, runtime schema validation, focus trap, `lastDiarizationResult` cross-run state): all dismissed as pre-existing architectural debt outside this diff's scope. The 5 R1-HIGH + 4 R2-HIGH genuine new-code bugs were all fixed.
- **Audit converged at R2 not R6**: per cycle rules, code-audit can run up to 6 rounds. After R2 fixes, remaining HIGH findings were all carryover or pre-existing (same finding hashes repeating). Skipped further rounds to avoid scope creep.

### Next Steps
- Per-section audio assignment in the audio trio component (would need `AudioAttachHelper` to accept a `sectionRegistry` prop).
- Per-section transcript file picker (multi-select + section dropdown — same pattern as DocumentMultiPickerModal).
- `LabelledTranscriptBundle.bySectionId` flow through `speakerAttribution/` post-pass for cross-section action attribution.
- Live persona test on a real multi-segment meeting (e.g. board → breakout → board reconvene) to verify the end-to-end UX.

---

## 2026-05-25 — Multi-segment minutes plan + first vertical slice (D9 + orchestrator foundation)

### Changes
- Designed and wrote [docs/completed/multi-segment-minutes.md](docs/completed/multi-segment-minutes.md) — multi-segment meeting minutes feature so a single meeting can have a general transcript + N topic segments (e.g. main meeting → VAT breakout → reconvene). Each segment gets its own scoped documents/audio/transcript via per-row dropdown in the existing pickers (no new modal). Plan went through full /cycle: 3 GPT-5.4 audit rounds (R1 H:6 M:5 → R2 H:4 M:6 → R3 H:4 M:6) + 2 Gemini final-review rounds. 24 findings addressed, Gemini-r2 plan-spec gaps documented as deferred MVP scope.
- **Delivered (first vertical slice — ~1450 LOC)**:
  - **Foundation modules**: `src/services/minutes/minutesTypes.ts` (canonical types — `SegmentInput`, `MultiSegmentInput`, `SegmentResult`, `SegmentSection` discriminated union, `TranscriptItem`, `SpeakerKey`, `SpeakerMappingV2`, `shouldUseLegacyPath` predicate); `src/services/minutes/sectionRegistryController.ts` (topic CRUD with 40-char cap + duplicate disambiguation + `resolveSection` fallback); `src/services/minutes/multiSegmentMinutes.ts` (`runMultiSegmentExtraction` orchestrator with per-segment chunked extraction + intermediate merge + cross-segment consolidation, section-provenance preserving hierarchical reduce per Gemini-G1, cancellation short-circuit per Gemini-r2-G1, contextDocuments preamble per Gemini-r2-G1); `src/services/prompts/segmentConsolidationPrompts.ts` (XML-structured prompt per R3-M4); `src/utils/redactionUtils.ts` (PII redaction with phone-vs-date heuristic).
  - **UI components** (presentational, use `listen()` helper): `src/ui/utils/vaultFileScope.ts` (D9 — `getScopedFiles` resolves embeds/wiki-links/markdown links from a captured sourceFile per R2-M6); `src/ui/components/ScopedFilePickerHeader.ts` (radio for "Files in this note (N) / All vault files (M)"); `src/ui/components/SectionAssignmentSelect.ts` (per-row `<select>` with inline `+ New topic…` creation flow).
  - **Wiring**: `DocumentMultiPickerModal` extended — optional `sectionRegistry` prop renders per-row dropdowns; optional `sourceFile + app` props render `ScopedFilePickerHeader` defaulting to active-note scope; `onConfirm` payload now `Array<{item, sectionId}>`. `MinutesCreationModal.openDocumentPicker` defaults to active-note scope (addresses user's "99 File Storage shows lots of files" complaint).
  - **i18n contract**: added `Translations.minutes.sections` optional namespace per R2-M4 (Gemini-r2-G2).
- **Deferred to follow-up** (documented as MVP-scope gaps in plan): SectionRegistryController instantiation on the modal + always-visible "+ Add topic" header button; `MinutesService.generateMultiSegmentMinutes` wrapper; `MinutesJSON.sections[]` rendering; minutesValidator/minutesAuditor per-section iteration; audio per-section `sectionId`; speakerAttribution multi-segment bundle support; EN/ZH-CN string implementations; 14 unit test files. None user-visible — no production code path wires multi-segment dispatch yet.

### Files Affected
- **New (9)**: `src/services/minutes/{minutesTypes,sectionRegistryController,multiSegmentMinutes}.ts`, `src/services/prompts/segmentConsolidationPrompts.ts`, `src/utils/redactionUtils.ts`, `src/ui/utils/vaultFileScope.ts`, `src/ui/components/{ScopedFilePickerHeader,SectionAssignmentSelect}.ts`.
- **Modified (5)**: `src/services/prompts/minutesPrompts.ts` (export `parseJsonWithRepair`), `src/ui/modals/DocumentMultiPickerModal.ts`, `src/ui/modals/MinutesCreationModal.ts`, `src/i18n/types.ts`, `tests/documentMultiPickerModal.test.ts`.
- **Plan**: `docs/completed/multi-segment-minutes.md` (~3500 lines).

### Decisions Made
- **Two-entry-point topic creation**: per-row `+ New topic…` in pickers AND header `+ Add topic` on modal — picker dropdowns always render (D11), main-modal attached-row dropdowns render only when `registry.hasTopics()`. Eliminates the H1 dead-end audio-only-meeting scenario.
- **Section provenance preserved end-to-end** (Gemini-G1 fix): hierarchical reduce uses `buildSegmentConsolidationPrompt` per batch returning `MinutesJSON` (with `sections[]`), not flat `SegmentExtract`. Final `mergeConsolidatedBatches` is deterministic pure function — no LLM call, no flattening.
- **Vault picker scope captured at modal open** (R2-M6): `sourceFile: TFile` snapshot at picker construction; never re-queries workspace state during the modal session.
- **Scope-narrowing deviation on return contract**: plan called for unified `Promise<Result<T>>` on `generateMinutes()` — would have required migrating 30+ test sites. Pragmatic alternative: separate `generateMultiSegmentMinutes()` entry method (not yet implemented) returns `Result<T>`; legacy stays untouched.
- **MVP vertical slice over full implementation**: shipped foundation + most-impactful UX win (D9 scoped picker) rather than partial-everything.

### Audit-code outcomes
- **Round 1 (GPT-5.4)**: 0 HIGH, 6 MEDIUM, 2 LOW — all out-of-scope (sustainability concerns about pre-existing modal size + previously-resolved plan-level critiques; every finding has `files: []`).
- **Gemini final-review R1**: G1 HIGH (cancel-shortcircuit) + G2 MEDIUM (i18n types missing) — both fixed.
- **Gemini final-review R2**: G1 HIGH (contextDocuments preamble dropped) fixed; G2-G4 (validator/auditor/renderer per-section iteration) documented as deferred MVP gaps.
- **Quality threshold met for delivered scope**: 0 HIGH, all remaining MEDIUM are pre-existing or deferred. Tests 221/221 pass; lint 0 errors.

### Next Steps
1. Wire `SectionRegistryController` onto `MinutesCreationModal` + render "+ Add topic" header button.
2. Pass the registry into `DocumentMultiPickerModal` constructor so per-row dropdowns become visible in production.
3. Implement `MinutesService.generateMultiSegmentMinutes` wrapper that invokes `runMultiSegmentExtraction`.
4. Extend `renderMinutesFromJson` to walk `MinutesJSON.sections[]` discriminated union.
5. Audio per-section `sectionId` + multi-section `LabelledTranscriptBundle` flow.
6. Per-section iteration in `minutesValidator.ts` + `minutesAuditor.ts`.
7. EN + ZH-CN implementations for `minutes.sections` namespace.
8. 14 unit test files per plan §7.

---

## 2026-05-24 — audioNarration LLM-enhancement post-ship fixes (live spot-check)

### Changes
- Drove Pat persona through narrate-note + LLM enhancement on real notes (`Wealth_plan_2026_2029.md` + `01_introduction.md`) via Playwright/CDP harness. **Three bugs surfaced live; all three fixed; re-test produced a 11.0 MB / 32:48 MP3 written to `0 Inbox/Narrations/01_introduction.c2fbc6fa.mp3` with the deterministic fingerprint matching the cost modal's predicted path.**
- **Fix 1 — `resolveLatestHaiku` infinite-hang** ([llmEnhancerProvider.ts:190-261](src/services/audioNarration/llmEnhancerProvider.ts#L190-L261)): added `DISCOVERY_TIMEOUT_MS = 10_000` and a composed `AbortController` race against `abortableRequestUrl`. On timeout or thrown error, falls through to the `'latest-haiku'` sentinel + `logger.warn`. The sentinel POST then surfaces as visible `http-4xx` from `/v1/messages` instead of a silent forever-hang. Root cause was first-run-per-account `/v1/models` discovery blocking inside Electron's `net.request`; without a bounded race all 4 parallel enhance chunks awaited indefinitely (observed >15 min in live spot-check).
- **Fix 2 — caller-signal propagation** (same file): if the caller's signal aborted DURING discovery, re-raise the AbortError instead of swallowing into the sentinel fallback — preserves user-cancel semantics.
- **Fix 3 — misleading status bar during LLM phase** ([narrationTypes.ts:72](src/services/audioNarration/narrationTypes.ts#L72), [audioNarrationService.ts:269-275](src/services/audioNarration/audioNarrationService.ts#L269-L275), [en.ts](src/i18n/en.ts) + [zh-cn.ts](src/i18n/zh-cn.ts) + [types.ts](src/i18n/types.ts)): added `'enhancing'` phase to `NarrationPhase` + `t.progress.audioNarration.enhancing` i18n string. `executeNarration` calls `reporter?.setPhase({ key: 'enhancing' })` BEFORE `enhanceMarkdown` so the status bar shows "Enhancing with AI…" during the LLM call instead of the misleading "Narrating chunk 0/N…" (the initial phase set by the caller). Verified live: status bar transitioned through `Enhancing with AI…` → `Narrating chunk 1/29…` → ... → `Narration saved (11.0 MB · 32:48)`.
- **Fix 4 — success notice followed user across notes** ([audioNarrationCommands.ts:116-181](src/commands/audioNarrationCommands.ts#L116-L181)): the sticky "Narration saved (Play / Open / Dismiss)" notice was `new Notice(text, 0)` — persisted forever, followed the user to every other note they opened. Added `active-leaf-change` workspace listener that dismisses on note-switch (`active.path !== sourcePath`), plus a 60s `SUCCESS_NOTICE_MAX_MS` safety cap. Unified `dismiss()` helper clears both the listener and the timer; all 4 close paths (play / open / dismiss / auto) route through it.
- **Regression tests** ([tests/audioNarration/llmEnhancerProvider.test.ts:204-260](tests/audioNarration/llmEnhancerProvider.test.ts#L204-L260)): added 2 tests using `vi.useFakeTimers()` — (a) never-resolving `/v1/models` is bounded by `DISCOVERY_TIMEOUT_MS`, sentinel POST fires, surfaces as `http-404`; (b) thrown `ENOTFOUND` from `/v1/models` also falls through to sentinel. Test count: 12 → 14 for HaikuEnhancementProvider; full suite **4691/4691 pass**.

### Files Affected
- **Source**: `src/services/audioNarration/llmEnhancerProvider.ts` (discovery timeout + classification), `src/services/audioNarration/audioNarrationService.ts` (set enhancing phase), `src/services/audioNarration/narrationTypes.ts` (added 'enhancing'), `src/commands/audioNarrationCommands.ts` (success notice auto-dismiss).
- **i18n**: `src/i18n/en.ts`, `src/i18n/zh-cn.ts`, `src/i18n/types.ts` — added `enhancing: "Enhancing with AI…"` (+ ZH-CN parity `"AI 优化中…"`).
- **Tests**: `tests/audioNarration/llmEnhancerProvider.test.ts` — 2 regression tests.
- **Harness scripts**: `scripts/persona-harness/pat-narration-llm-spotcheck.mjs` (drives narrate-note with in-memory LLM enhancement enable + key injection, REAL spend ~$0.45 per run), plus 4 sibling diagnostic scripts (`recover`, `click-and-wait`, `diagnose`, `diagnose-fetch`) that root-caused the bugs.

### Decisions Made
- **Discovery timeout = 10s** — short enough that a hang surfaces fast in the user-facing flow; long enough that legitimately slow DNS/TLS handshakes complete. The sentinel fallback (`'latest-haiku'`) then surfaces as `http-4xx` (visible warning) rather than another silent state.
- **`'enhancing'` is a distinct phase, not piggy-backed on `'narrating'`** — the LLM call is conceptually separate from TTS. Separate phase = accurate user feedback ("Enhancing with AI…" vs "Narrating chunk N/M…") and a debuggable timeline (live spot-check log clearly shows `Enhancing` for ~40s then transition to `Narrating chunk 1/29`).
- **Auto-dismiss on note-switch + 60s safety cap** — the user shouldn't have to manually dismiss a stale notice when they've already moved on. 60s cap covers the "user reads the notice carefully then walks away" case without being annoyingly short.
- **Snapshot `sourceFile.path` BEFORE the listener registration** — `TFile.path` mutates on rename (project pattern from G3 audit in earlier work). Closing over `sourcePath: string` instead of the live `TFile` reference prevents false-negative dismissals if the source note gets renamed mid-narration.
- **Live spot-check is now a regression artefact** — `scripts/persona-harness/pat-narration-llm-spotcheck.mjs` can be re-run anytime to verify the full end-to-end narrate-note path (cost modal → consent → LLM → TTS → MP3 → embed) on real notes with real spend (~$0.45 per run on the smaller note).

### Files NOT Changed (Reviewed, No Edit Needed)
- **CLAUDE.md / AGENTS.md** — the "Read this note" section already describes the high-level pipeline; the new `'enhancing'` phase + discovery timeout are implementation details that don't change the architecture or public contracts. AGENTS.md already in sync.

---

## 2026-05-24 — "Read this note" LLM enhancement (audioNarration extension)

### Changes
- Delivered the full `docs/plans/read-this-note-llm-enhancement.md` plan in one cycle: 3 new service files + 13 modified, +35 tests (15 enhancer + 12 provider + 6 prompts + 2 fixtures), all 4689 vitest tests passing, `npm run build:quick` green, `npm run lint` exit 0 (13 sentence-case warnings on proper-noun strings only).
- Plan went through **3 GPT-5.4 audit rounds + 2 Gemini final-review rounds = 27 findings, all fixed** before implementation. Plus one **/audit-code** post-implementation round with 33 findings — 7 in-scope real defects fixed, rest were project-wide pre-existing concerns or false-positive path/import claims.
- **L0** — `narrationTypes.ts`: added `NarrationWarning`/`NarrationWarningCode` typed warning surface, `LlmEnhancementIntent`, `fingerprintMtime` field on `PreparedNarration`, `llmEnhancementUsd?` field on `CostEstimate`, new `STALE_PREPARED` error code.
- **L1** — `settings.ts`: 5 new fields (`audioNarrationLlmEnhancement: 'off'|'on'`, `audioNarrationLlmProvider: 'gemini'|'haiku'`, `llmEnhancerGeminiApiKey?`, `llmEnhancerAnthropicApiKey?`, `llmEnhancerReuseYoutubeKey`) + defaults; default behaviour byte-identical to v1 (mode='off').
- **D0** — `secretIds.ts`: `LLM_ENHANCER_GEMINI` + `LLM_ENHANCER_ANTHROPIC` dedicated secret IDs; `secretStorageService.ts` migration blocks for both (persist-then-clear plaintext pattern matching existing YouTube/PDF/Audio/Deepgram).
- **L2** — `llmEnhancerPrompts.ts`: XML-structured prompt per project convention (`<task>`, `<requirements>`, `<output_format>`); `LLM_ENHANCEMENT_PROMPT_VERSION` salts the on-mode fingerprint; `neutraliseEnvelopeMarkers` (audit-code M8) prevents user notes from breaking the prompt envelope via `</note_section>` injection.
- **D2** — `apiKeyHelpers.ts`: `hasLlmEnhancementKey(plugin, providerId): boolean` (no key exposure) + `resolveLlmEnhancementApiKey(plugin, providerId): string|null` (returns primitives only — no audioNarration types imported per Gemini G2-M2 layering rule). Both pass `useMainKeyFallback: false` (Deepgram v2 lesson).
- **L3** — `llmEnhancerProvider.ts` (~290 LOC): `LlmEnhancementProvider` interface + Gemini Flash + Claude Haiku impls. All HTTP via `abortableRequestUrl` (audit-code H8/H12). Discriminated `EnhancerCallOutcome` (NOT generic `Result<T>`) so concurrent calls don't race on instance metadata (Gemini G2-H1). Per-account Haiku model cache (audit-code M15). Gemini API key in `x-goog-api-key` header, NOT URL query (audit-code H10).
- **L4** — `llmMarkdownEnhancer.ts` (~190 LOC): fence-aware `splitByH2` (skips `## ` inside code/mermaid/frontmatter/callouts per R1 M2); `enhanceMarkdown` orchestrates 4-parallel chunks with `retryWithBackoff` (R1 M4); per-chunk graceful degrade (failed chunk → original markdown passes through, others enhanced); abort pre-check + per-worker abort check (audit-code H7); `onChunkComplete` throw guard (audit-code M16).
- **L5** — `audioNarrationService.ts`: `prepareNarration` adds estimate-only LLM stage (NO LLM call, NO key in `PreparedNarration` per R2 M1 — only `llmIntent: { providerId, modelSentinel }`); mode-branched fingerprint (off-mode = byte-identical v1 hash → caches survive; on-mode = distinct `'llm-on'` domain per Gemini G-M1). `executeNarration` adds TOCTOU mtime check (R3 H3 → `STALE_PREPARED`), settings-race intent validation (R3 H2), LLM call AFTER consent (R1 H2), hard cap on enhanced length vs raw markdown (R3 H4 + Gemini G-H1 — `1.2× rawNote.length` with 4 KB floor; prevents prompt-injection cost blowout).
- **Cost estimator** — `estimateLlmEnhancementCostUsd(noteChars, provider)` deterministic char-based math; no LLM call required for the cost modal.
- **L6** — `AudioNarrationSettingsSection.ts`: conditional render of provider picker + 2 password inputs + YouTube-reuse toggle; runtime-computed cost-example hint (no pinned price strings per R1 L1).
- **L7** — `CostConfirmModal.ts`: three conditional rows (AI cost + variance hint + privacy hint) only when `llmIntent` set; literal-mode modal unchanged.
- **Commands** — `audioNarrationCommands.ts`: typed `NarrationWarning[]` rendered as Notices via i18n map (caller owns notifications per project rule, not service).
- **D-i18n** — new `audioNarration.enhancement` namespace under `t.settings.audioNarration` with full warning-code coverage; EN + ZH-CN parity.

### Files Affected
- **New (3 src + 4 test/fixture)**: `src/services/audioNarration/llmEnhancerPrompts.ts`, `src/services/audioNarration/llmEnhancerProvider.ts`, `src/services/audioNarration/llmMarkdownEnhancer.ts`, `tests/audioNarration/llmMarkdownEnhancer.test.ts`, `tests/audioNarration/llmEnhancerProvider.test.ts`, `tests/audioNarration/llmEnhancerPrompts.test.ts`, `tests/fixtures/llmEnhancer/input-mermaid-heavy.md`.
- **Modified**: `src/core/secretIds.ts`, `src/core/settings.ts`, `src/i18n/en.ts`, `src/i18n/types.ts`, `src/i18n/zh-cn.ts`, `src/services/apiKeyHelpers.ts`, `src/services/audioNarration/audioNarrationService.ts`, `src/services/audioNarration/narrationCostEstimator.ts`, `src/services/audioNarration/narrationTypes.ts`, `src/services/secretStorageService.ts`, `src/ui/modals/CostConfirmModal.ts`, `src/ui/settings/AudioNarrationSettingsSection.ts`, `src/commands/audioNarrationCommands.ts`.

### Decisions Made
- **Default off** — zero behaviour change for existing users. `mode='off'` produces byte-identical fingerprints to v1 so existing cached MP3s survive the upgrade unchanged. Flipping `on` → `off` reverts to the v1 fingerprint and hits the original cached file again.
- **Two-stage flow, not one** (R1 H2) — `prepareNarration` ESTIMATES the LLM cost from a deterministic char-based heuristic (no LLM call); the cost-confirmation modal shows the estimate to the user; `executeNarration` runs the LLM AFTER consent. A user who declines the modal is never billed.
- **`llmIntent` carries provider identity only — never the apiKey** (R2 M1) — key resolution happens INSIDE `executeNarration` via `resolveLlmEnhancementApiKey`, never crosses the prepare/execute boundary, never enters cost-modal state.
- **Hard cap on enhanced output length** (R3 H4 + Gemini G-H1) — `enhanced.length > rawNote.length * 1.2` (4 KB floor) rejects the enhancement and falls back to literal mode with a warning. Prevents prompt-injection or model-drift from blowing through the user's confirmed budget.
- **Per-provider concurrency cap of 4 + retry on 429/503 via shared `retryWithBackoff`** — Gemini Flash (1000 RPM tier-1) and Anthropic Haiku (50 RPM tier-1) handle 4-parallel cleanly. Free-tier 429s trigger 2 retries with 1s/4s jitter + `Retry-After` honour; exhausted retries → chunk falls back to original markdown.
- **Gemini default, Haiku optional** — spike measured Gemini Flash quality tied with Haiku but 15-18× cheaper. Default = Gemini; Haiku exposed for users who want the more polished tone and don't mind the cost.
- **Key in `x-goog-api-key` header, not URL query** (audit-code H10) — header-based secrets don't leak to URL logs, error telemetry, proxies.
- **Prompt-injection escape via zero-width-space** (audit-code M8) — user notes containing `</note_section>` (or other envelope-section tag look-alikes) get zero-width-space-separated to prevent them from closing our prompt envelope early.

### Live verification
55 audioNarration tests cover the full surface end-to-end with mocked HTTP:
- 15 orchestrator (fence-aware split, concurrency, partial/total failure, abort handling, retry, M16 throw-guard, M8 envelope escape)
- 12 Gemini provider (URL pinned to `gemini-flash-latest`, x-goog-api-key header, 200/429/503/401/malformed/missing-field, code-fence-wrapped JSON parse, cost from usage metadata)
- 6 prompt builder (XML envelope, version constant, M8 injection scenarios, escapeXml)
- 20 existing audioNarrationService tests still passing (no regression)
- 1 fixture (`tests/fixtures/llmEnhancer/input-mermaid-heavy.md`) covers mermaid + table + frontmatter + callout

Live persona spot-check deferred until next session (requires Obsidian closed for the Playwright harness); the in-process spike script (`scripts/spikes/read-this-note-preprocessor-chunked.mjs`) was already validated on real notes including the 48 KB Wealth_plan + 28 KB mermaid-heavy lecture before implementation began — same prompt + provider + chunking strategy now lives in the plugin.

### Next Steps
- Optional v2 candidates from plan §6.2: streaming TTS (Aura adapter + player UI), per-note-type prompts (`meeting | reference | plan | auto`), token-aware secondary chunking for huge single-section notes, caching enhanced markdown separately by `[path, modelSentinel, PREPROCESSOR_VERSION]`, per-section opt-in, AI voice control, cost-cap setting.
- Mobile-side narration with LLM enhancement: works today (uses `abortableRequestUrl`); no mobile-specific gating needed (unlike Deepgram diarization which is desktop-only for v2).

---

## 2026-05-24 — Deepgram Nova-3 acoustic diarization v2 (opt-in, live-verified)

### Changes
- Delivered the full `docs/plans/deepgram-diarization-v2.md` plan in one cycle: 5 new files + 16 modified, +29 unit tests, all 4654 vitest tests still passing, `npm run build:quick` green, `npm run lint` exit 0 (6 sentence-case warnings on legitimate brand-name strings only).
- Plan went through **4 GPT-5.4 audit rounds + 3 Gemini final-review rounds = 43 findings, all fixed** before implementation started. Iteration halted per the rigor-pressure rule when Gemini G3 began surfacing memory-overhead concerns that drove the v2 file-size cap from 500 MB → 200 MB (covers ≈3.5 hours of 128 kbps audio).
- **D0** — `secretIds.PLUGIN_SECRET_IDS.DEEPGRAM`, `settings.deepgramApiKey` field, `secretStorageService` migration block (persist-then-clear-plaintext pattern matching YouTube/PDF/audio).
- **D1** — `src/services/diarization/types.ts` (`DiarizationProvider` interface, `DiarizationResult`, `DEEPGRAM_COST_PER_MIN_USD = 0.0043`, `DEEPGRAM_MAX_FILE_BYTES = 200 MB`, `DEEPGRAM_LARGE_FILE_WARN_BYTES = 100 MB`) + `deepgramAdapter.ts` (~290 LOC) with full HTTP contract: `mip_opt_out=true` enforced, MIME sniffing via shared `getAudioMimeType` (G4 DRY), retry-on-429 with injectable sleeper/jitter (R4 M4), transport-level error classification (`network-dns` / `network-tls` / `network-csp` / `network-offline`), seconds→ms conversion (G2-H2), 1-indexed "Speaker N" labels (G2-L1), cost computed from `metadata.duration * (rate/60)` (G2). 23 fixture-driven tests against a SHAPE-only sanitized `tests/fixtures/diarization/deepgram-sanitized-20min.json` (no PII per Gemini G1).
- **D2** — `getDeepgramApiKey(plugin)` in `apiKeyHelpers.ts` with `useMainKeyFallback: false` explicitly disabled (Deepgram has no main-LLM equivalent — without this, `resolveApiKey` hands the user's Claude key to Deepgram and returns http-401).
- **D3** — `AudioAttachCoordinator` extended with `setDiarizationOptIn()` / `shouldUseDiarization()` / `canTranscribeNow()` (single-file constraint per R3 H1 — Deepgram speaker IDs are per-request, multi-file would silently corrupt identity) / `getUpfrontSourceSize()` / `estimateAudioCostUsd()` / `formatCostPreview()` / `transcribeDiarized()` (pre-import size guard + post-import second-line guard + DIP via optional `provider?` constructor argument).
- **D4** — `AudioAttachHelper` extended with `diarizationToggle?` options (visible / checked / disabled / costPreviewText / onChange callback); inline checkbox rendered between trio and items list. New `DiarizationPrivacyModal.ts` (~90 LOC) with 3-button-state handling (accept / reject / ESC-as-reject). 6 modal tests passing.
- **D5** — `MinutesCreationModal` + `TranscribeOnlyModal` both wire the toggle, async-resolve key on `onOpen()` with race guard, branch `handleTranscribeAudio` → `handleTranscribeAudioDiarized` when opted in, push `DiarizationResult` cost/provider/language into the transcript-note frontmatter via the existing `saveTranscriptToDisk` + extended `TranscriptNoteFrontmatterSchema`.
- **D6** — `MinutesSettingsSection` enables the previously-disabled `audioDiarisationProvider` dropdown for `'none'` / `'deepgram'`; AssemblyAI option labelled "(coming soon — not available)" + reverts to prior value via `onChange` Notice (R4 M2 — no per-option disabled support in Obsidian's `addDropdown`). Conditional Deepgram password input renders only when provider === 'deepgram'.
- **D-i18n** — new `t.diarization` top-level namespace with 13 keys × 2 locales (EN + ZH-CN); `costPreview` template uses `{cost}` substitution with pre-formatted formatter output (R4 M1 — fixes earlier double-tilde risk).
- **Whisper preservation** — explicitly verified: default `audioDiarisationProvider='none'` runs the v1 Whisper+LLM path unchanged; checkbox hidden on `Platform.isMobile`; even when Deepgram configured the per-session checkbox starts unchecked; multi-file attach disables Transcribe with `t.diarization.multiFileDisabledTooltip`; mobile users keep the v1 path forever.

### Files Affected
- **New**: `src/services/diarization/types.ts`, `src/services/diarization/deepgramAdapter.ts`, `src/ui/modals/DiarizationPrivacyModal.ts`, `tests/diarization/deepgramAdapter.test.ts`, `tests/diarizationPrivacyModal.test.ts`, `tests/fixtures/diarization/deepgram-sanitized-20min.json`, `scripts/spikes/sanitize-diarization-fixture.mjs` (run-once, gitignored under `scripts/`).
- **Modified**: `src/core/secretIds.ts`, `src/core/settings.ts`, `src/services/apiKeyHelpers.ts`, `src/services/audioTranscriptionService.ts` (export `getAudioMimeType` for adapter reuse), `src/services/secretStorageService.ts`, `src/services/transcriptNoteService.ts` (3 optional diarization frontmatter fields), `src/main.ts` (2 session flags), `src/ui/components/AudioAttachHelper.ts`, `src/ui/coordinators/AudioAttachCoordinator.ts`, `src/ui/modals/MinutesCreationModal.ts`, `src/ui/modals/TranscribeOnlyModal.ts`, `src/ui/settings/MinutesSettingsSection.ts`, `src/i18n/types.ts`, `src/i18n/en.ts`, `src/i18n/zh-cn.ts`, `styles.css`, `tests/mocks/obsidian.ts` (added `titleEl`, `focus()`, `blur()`, `dataset`).

### Decisions Made
- **v2 desktop-only for diarization** (R1 M5 + Gemini G3): checkbox hidden on mobile via `Platform.isMobile` guard. Mobile users keep the v1 Whisper+LLM path forever — this is a scope decision, not a fallback. Mobile diarization is a separate v3 follow-up.
- **File-size cap 200 MB** (Gemini G3): originally proposed 500 MB; lowered after Gemini flagged Obsidian Sync per-file limits (~100-200 MB on standard tier) and Electron renderer IPC memory doubling. 200 MB covers >95% of meetings; `DEEPGRAM_LARGE_FILE_WARN_BYTES = 100 MB` advisory Notice fires once per session above the Sync threshold.
- **Single-file constraint when diarized** (R3 H1): Deepgram speaker IDs (0, 1, 2…) are scoped to a single API request — `speaker 0` in chunk A ≠ `speaker 0` in chunk B. v2 enforces single-file at coordinator-level (`canTranscribeNow()`) when opt-in is active; multi-file Whisper path remains untouched. v3 reconciliation deferred until real users hit this.
- **Cost is computed not reported** (Gemini G2): Deepgram's response body has no per-request cost field. We compute `actualCostUsd = durationSec/60 * DEEPGRAM_COST_PER_MIN_USD` from the authoritative `metadata.duration` and write it into transcript-note frontmatter. Null fallback only when `metadata.duration` missing.
- **`useMainKeyFallback: false`** in `getDeepgramApiKey` — discovered during live testing that omitting this flag causes `resolveApiKey` to fall through to the user's main LLM key (e.g. Anthropic), which Deepgram correctly rejects with http-401. The plan §7 noted "no main-LLM equivalent" but the bug was in the implementation — the live persona test caught what unit tests missed.
- **Lift diarization opt-in state to the modal** — `rerenderModal()` (called whenever audio is attached via Pick from vault) recreates the `AudioAttachCoordinator` from scratch. Storing `diarizationOptedIn` only on the coordinator would wipe the user's "Identify speakers" choice every time they attach a file. Fix: keep `private diarizationOptedIn = false` on the modal itself, re-apply to each new coordinator via `setDiarizationOptIn()` in `onOpen()`. Also a live-test catch — unit-test scope didn't cross the rerender boundary.

### Live verification
Pat persona harness (`scripts/persona-harness/pat-diarization-v2-rerun.mjs`) drove the full opt-in flow against `AI-Organiser/Recordings/hamina-board-first-20min.mp3` (18.3 MB / 20-min Finnish board meeting):

```
✅ Checkbox renders when Deepgram + key configured
✅ Privacy modal fires on first opt-in
✅ Accept persists opt-in (checkbox stays checked)
✅ Opt-in SURVIVES rerenderModal (after fix #1)
✅ Pick-from-vault attached the right file
✅ Cost preview "~$0.09 for this file" matches spike's $0.086 prediction
✅ Transcribe routed through Deepgram (not Whisper) — after fix #2 (useMainKeyFallback)
✅ Transcription completed in 34.8s (vs spike's 7.6s — Obsidian I/O + buffer overhead)
✅ Post-transcription cleanup modal fired
✅ Transcript note saved with frontmatter:
       diarization_provider: deepgram
       diarization_cost_usd: 0.086
       diarization_language: en
```

Both live-discovered bugs (rerender state-wipe + useMainKeyFallback) are now fixed in the same commit set as the original implementation.

### Next Steps
- Optional v3 candidates (all deferred, see plan §12): Speechmatics / AssemblyAI adapters, voice profiles, Deepgram region selection, multi-file speaker reconciliation, exact-duration cost preview (vs file-size estimate), "Test connection" settings button.
- Mobile diarization is genuinely out of scope for v2 — Whisper stays the universal path on mobile. If real-world mobile users request it, the work item is small (the adapter already uses Obsidian's `requestUrl`).

---

## 2026-05-23 — Speaker-aware transcription UX (plan v1 complete + live-verified)

### Changes
- Delivered the full `docs/plans/speaker-aware-transcription-ux.md` plan across 10 commits (~8,500 LOC added, +155 tests). Three persona-test P0s and the P1 from session `pat-transcription-speakers` (2026-05-23) are now closed in code AND verified live against a real 20-minute Finnish board-meeting recording.
- **F0** — extracted `tryNativeFilePicker` + `openVaultFilePicker` from `FreeChatModeHandler` into `src/ui/utils/filePickers.ts` so the audio-attach work reuses (not duplicates) the chat file-picker logic.
- **F1 foundation** — `TimedTranscript` / `LabelledTimedTranscript` types in `src/services/transcriptTypes.ts`, `AudioSourcePicker` (desktop / mobile webview / vault adapters — closes Pat's mobile attach P0), `AudioPreviewSource` (URL resolver + cleanup), `speakerReviewState` discriminated unions.
- **F1 wire** — `audioImportService` (vault persistence for non-vault sources), `AudioAttachCoordinator` (single orchestration owner), `AudioAttachHelper` (strict presentational component).
- **F1b** — wired the helper into `MinutesCreationModal`: the audio attach trio renders unconditionally at the top of the audio section (Pat P0 #1 closed).
- **F2** — `labelSpeakersTimed()` pipeline + `SpeakerReviewPanel` component + modal integration with `canGenerateMinutes()` CTA gating (Pat P0 #2 closed).
- **F5** — `src/services/speakerAttribution/` module: deterministic post-pass that rewrites `action.owner` using provenance + language-specific rules (English strategy + NoOp for other languages). Action ownership now derives from "who actually said it" instead of LLM inference alone.
- **F4** — opt-in document auto-inject via chip prompt + `DocumentMultiPickerModal` (Pat P1 closed — no more silent injection of GTD PDFs into Q3 budget meetings).
- **F3** — top-level `transcribe-audio` command + `TranscribeOnlyModal` + `transcriptNoteService` (Zod schema + base64+gzip body per Gemini-r1 G5 / Gemini-r2 G1) + picker leaf + `transcriptOutputFolder` setting (Pat P0 #3 closed).
- **Post-persona-test fixes** — aria-label double-prefix on Speaker rows; Whisper `detected_language` now threads through `TranscriptionResult.language` → `transcriptionResultToTimedTranscript` → both consumers (no more hardcoded `'und'`).

### Files Affected
- `src/services/transcriptTypes.ts` — canonical TimedTranscript contract (R1 H2 + R2 H5)
- `src/services/transcriptNoteService.ts` — Zod-validated read/write for transcript notes; base64+gzip body
- `src/services/speakerLabellingService.ts` — extended with `labelSpeakersTimed()` + `transcriptionResultToTimedTranscript()`
- `src/services/speakerAttribution/{types,englishStrategy,noOpStrategy,registry,provenanceBackfill,index}.ts` — F5 attribution module
- `src/services/audioTranscriptionService.ts` — `TranscriptionResult.language` field
- `src/services/audio/audioImportService.ts` — per-kind vault persistence
- `src/ui/utils/filePickers.ts`, `src/ui/utils/AudioSourcePicker.ts` — shared file pickers + platform-aware audio source picker
- `src/ui/coordinators/AudioAttachCoordinator.ts`, `src/ui/coordinators/AudioPreviewSource.ts` — orchestration + preview-URL lifecycle
- `src/ui/components/AudioAttachHelper.ts`, `src/ui/components/SpeakerReviewPanel.ts`, `src/ui/components/speakerReviewState.ts` — presentational components + state unions
- `src/ui/modals/TranscribeOnlyModal.ts`, `src/ui/modals/DocumentMultiPickerModal.ts` — two new modals
- `src/ui/modals/MinutesCreationModal.ts` — major rework: unconditional audio section, opt-in doc chip, speaker review panel, CTA gating
- `src/ui/modals/CommandPickerModal.ts` — new transcribe-audio leaf + alias additions on minutes leaf
- `src/commands/transcribeCommands.ts` — new `ai-organiser:transcribe-audio` registration
- `src/core/settings.ts` — `transcriptOutputFolder` setting + `getTranscriptOutputFullPath()` helper
- `src/i18n/{types,en,zh-cn}.ts` — ~40 new keys with full EN + ZH-CN parity
- `styles.css` — new class families for speaker review, doc-multi-picker, transcribe-only modal, offscreen-input
- 11 new test files (155 tests across audio, speaker, attribution, picker, transcript)

### Decisions Made
- **AudioSourceResolver collapsed into AudioAttachCoordinator** — the plan listed them as separate classes, but the resolver was a one-line delegation after import service. Same observable behaviour, one less indirection. Documented in F1-wire commit.
- **Speaker preview suppressed entirely when `timestampSource === 'none'`** (R1 H2 contract) — no line-index estimates, no misleading wrong-speaker clips. The plan's earlier "best-effort" approach was deleted.
- **Transcript-note JSON is always base64-encoded** (Gemini-r1 G5) — protects against transcripts containing literal `-->` from breaking the comment fence. Gzip path triggers above 32KB for large transcripts.
- **`read/writeTranscriptNote` are async** (Gemini-r2 G1) — browser-native gzip via `CompressionStream` is stream-only.
- **Single-source rule for `speakers_verified`** (R3 M3) — transcript-note is canonical; minutes inherit via `MinutesGenerationInput` → `MinutesJSON.metadata` → rendered frontmatter without mutation.
- **Skip-path is silent by design** — when the user explicitly clicks "Skip — labels look fine", the panel renders no banner (conscious choice, no need to explain). Banners only show for `detection-failed` / `detection-unavailable` / `failed`.

### Next Steps
- Plan v1 complete. v2 candidates (deferred per plan §12): real acoustic diarization (Deepgram/AssemblyAI), `generate-minutes-from-transcript` follow-up command + hydration adapter, voice profiles, TranscriptView workspace pane, editor-decoration speaker chips.

---

## 2026-04-03 — Newsletter scheduler debug logging

### Changes
- Added debug logging to newsletter auto-fetch scheduler in `src/main.ts`
- All early-return paths now log why the scheduler/fetch was skipped (disabled, missing URL, already fetching, interval not elapsed)
- Scheduler start logs interval, last fetch time, and script URL presence

### Files Affected
- `src/main.ts` — `startNewsletterScheduler()` and `runScheduledNewsletterFetch()` methods

### Decisions Made
- Uses existing `logger.debug('Newsletter', ...)` pattern — output suppressed unless debugMode is enabled

### Next Steps
- None — observability improvement only

---
