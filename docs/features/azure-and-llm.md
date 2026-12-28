# Azure Providers & LLM Plumbing

> Subsystem detail moved out of [AGENTS.md](../../AGENTS.md) so the canonical
> context file stays invariant-sized. AGENTS.md keeps the one-line stub and the
> load-bearing rules; the operational depth lives here.

Everything between a command and a provider HTTP call: the two Azure AI Foundry surfaces, the audio adapters, request pacing under Azure's RPM cap, the fail-closed provider profile, and Anthropic prompt caching.

---

## Azure AI Foundry Providers

**Status**: ✅ Implemented (June 2026) — config-gated, default off

Two first-class providers for Azure AI Foundry, which exposes two surfaces under one resource + one API key (`azure-ai-foundry-key`):
- **`azure-claude`** — Claude via `/anthropic/v1/messages`, `Authorization: Bearer` + `anthropic-version: 2023-06-01`. Native Anthropic request/response (mirrors `ClaudeAdapter`).
- **`azure-openai`** — GPT chat + embeddings + Whisper via `/openai/v1/*` (model-based, model in body, no api-version) or `/openai/deployments/<dep>/...?api-version=` (deployment-based); `api-key` header. Mirrors `OpenAIAdapter`.

### Core components
- `src/services/adapters/azureClaudeAdapter.ts` / `azureOpenAIAdapter.ts` — thin variants of the public `claude`/`openai` adapters (auth header + endpoint + concrete default model differ; everything else identical). **Concrete default models, never `latest-*` sentinels** (Azure deployments lag; sentinel resolution is structurally absent on the Azure path).
- `src/services/azure/endpointResolver.ts` — single source of all Azure URLs (`getClaudeMessagesEndpoint`/`getOpenAIChatEndpoint`/`getOpenAIEmbeddingsEndpoint`/`getWhisperEndpoint`/`normalizeEndpointUrl`) + `isAzureMode(settings)` (= `cloudServiceType.startsWith('azure')`).
- `src/core/modelCatalog.ts` (+ `src/core/taskTypes.ts`) — model capabilities/defaults/aliases SSOT; embedding cross-dimension aliasing forbidden (would invalidate vector indexes).
- `src/services/azure/settingsValidator.ts` — pre-flight config validation (host-anchored `*.services.ai.azure.com` / `*.openai.azure.com`, https-only, deployment-name charset).
- `src/services/azure/azureConnectionTest.ts` — **live** connection test: real round-trips to all four surfaces (Claude / OpenAI chat / embeddings / Whisper-via-tiny-silent-WAV), per-surface `{ok, status, message}` with REDACTED messages (never echoes endpoint/key/headers).
- `src/services/azure/requestLimiter.ts` — `SimpleSemaphore` concurrency cap.

#### Routing modes + api-version (2026-08-12)
`azureRoutingMode` picks the surface, and BOTH must keep working — a resource or APIM front-end exposing only the standard deployment-qualified API 404s on the v1 paths, and vice versa:
- **model-based** (default) → `/openai/v1/chat/completions` · `/openai/v1/embeddings`, deployment in the body `model`, **no api-version** (the undated `preview` sentinel belongs to this surface and we omit the parameter entirely).
- **deployment-based** → `/openai/deployments/<dep>/{chat/completions,embeddings}?api-version=<dated>`, deployment in the PATH. Default `2025-03-01-preview` (matches upstream claude-engineering-skills `DEPLOYMENT_API_VERSION_DEFAULT`); pin per-operation via `azureApiVersionOverride.chat` / `.embeddings` (embeddings falls back to `chat`, so an existing single pin still works). Whisper keeps its own `2024-10-21` — separate operation, separate cadence.
- **The deployment is route state, not body state.** Anything selecting a different deployment MUST rebuild the URL (`azureTriageRouting` does); varying only the body `model` silently hits the deployment the URL already names. `blockOverride` drops `modelOverride` for `azure-openai` in both modes for this reason.
- **Never hardcode an operation path in an adapter.** The full URL is `config.endpoint` from the resolver; `AzureOpenAIAdapter.requestFormat.url` is bound to it (it once carried a stale `/openai/v1/responses` that the code never emitted).
- **APIM front-ends carry a BASE PATH.** `normalizeEndpointUrl` PRESERVES a path prefix (e.g. `https://<apim>.azure-api.net/foundry`) and every builder concatenates onto it — dropping it silently pointed every request at the APIM root. It still rejects an endpoint containing `/openai` or `/anthropic` (a pasted operation URL would yield `…/openai/v1/openai/v1/chat/completions`) and rejects a query/fragment (would corrupt the appended `?api-version=`). `settingsValidator` accepts `*.azure-api.net` alongside the direct-resource suffixes, host-anchored.
- **Test the EMITTED url, not the constructed config** — `tests/azureEmittedUrl.test.ts` injects a fake transport and asserts full string equality on what `requestUrl` is actually handed. Substring/`toContain` assertions on a resolver stay green while the transport gets a different URL; that is exactly how the upstream bug survived its whole life.

### Azure mode (auto-routing, no silent fallback)
`isAzureMode` (main provider is `azure-*`) auto-routes specialist services to the right Azure surface — both surfaces share one resource+key:
- **Audio → Azure AI Speech, else an Azure OpenAI transcription deployment** (see below), **embeddings → Azure OpenAI**, **PDF → Azure Claude** (documents). **No silent fallback**: in Azure mode a missing/invalid Azure surface surfaces a clear error, never quietly borrows the user's personal key. **YouTube** genuinely needs a separate Gemini key (Azure has no path) — shown explicitly, not a fallback.
- Settings UI is streamlined while the main provider is an Azure one (there is no separate "Azure-first" switch any more): provider choice lives in the Chat group; the generic provider config (endpoint/key/model/test) is not drawn for an Azure main provider (layout: [platform](platform.md#settings-ui-map)); Specialist Providers show "handled by Azure". A "use a different provider" escape hatch reveals the full provider dropdown to switch (a switch, NOT a fallback).

#### Flexible per-capability Azure routing (azure-capability-flexibility, 2026-06-07)
Azure specialist routing is **config-driven, not hardcoded** — any user's Foundry (full / partial / no coverage) is handled, nothing fails silently. SSOT registry `src/services/azure/azureCapabilities.ts` declares the 5 specialist capabilities (transcription, embeddings, websearch, tts, youtube) with support level (full/partial/none), surface, BYO providers, and feature gates. Each is configured **3-state** per capability via `settings.azureCapabilities[id] = {mode: 'azure'|'byo'|'off', deployment?}` (the map is consulted ONLY in Azure mode; non-Azure byte-identical):
- **Resolution**: `resolveAzureCapability.ts` is the single decision owner — fail-closed off-Azure, **never-throws** (wraps the SSOT endpoint builders), `isByoConfigured` uses LOW-LEVEL SecretStorage/settings primitives (NOT the resolver-aware key helpers → no recursion), reason on the caller's stack (no shared-state race). Wired at each capability's existing resolution entry (`getAudioTranscriptionApiKey`, `getClaudeWebSearchKey`, `getYouTubeGeminiApiKey`, narration `prepareNarration`, newsletter podcast). `getAzureApiKey` extracted to `azure/azureKey.ts` to break the apiKeyHelpers↔resolver module cycle.
- **TTS now HAS an Azure path**: `azureSpeechTtsEngine.ts` (Azure OpenAI Speech, PCM via `getSpeechEndpoint` SSOT, `abortableRequestUrl`) — registered as the `internalOnly` `azure-openai` narration provider (not shown in the non-azure dropdown). Narration + newsletter podcast select it when `tts` capability = azure; byo → Gemini; off/unavailable → clear notice. (For a Foundry with no speech deployment, `mode:'azure'` → `unavailable('no-deployment')`.)
- **Web search works for azure-openai-main too** (Foundry Claude surface + a configured Claude deployment), gated on the websearch capability `mode==='azure'` (`researchSearchService` only hands the Claude adapter the azure base when `wsAzure`).
- **UI**: `AzureCapabilitiesSettingsSection` renders the per-capability rows (Use Azure deployment / Bring your own / Off) under AI provider → Azure capabilities, with a ✓/⚠/✗ situation line; BYO shows a configured/not-set status (no key field — keys live in the existing specialist sections).
- **Migration** (`migrateOldSettings`, sync, no secret reads): seeds `azureCapabilities` from observable specialist settings to PRESERVE each capability's prior reachable behaviour — azure-claude users keep transcription/embeddings/websearch on Azure; an azure-openai user on Tavily/non-OpenAI-embeddings keeps BYO (never force-converted to a blank Azure deployment).
- **Deferred follow-ups**: Azure connection-test tts/websearch probes, TTS request-pacer integration, `resolveEndpoint` azure-claude SSOT routing, research fallback-on-throw.
- **Plan**: [docs/completed/azure-capability-flexibility.md](../completed/azure-capability-flexibility.md).

### Model-name convention (what to edit when a new model ships)
- **Family and version rules live only in `modelCapabilities.ts`**, written as "this generation and later", so a new release works without an edit (GPT-5+ and the o-series take `max_completion_tokens`; an unrecognised Claude tier from generation 5 is assumed to think). `tests/modelNameConvention.test.ts` fails on a GPT version tested by name at a call site: every GPT-6 text request once failed on four copies of `startsWith('gpt-5')`.
- **Azure default models live only in `src/core/azureDefaults.ts`.** Historical migrations keep their own literals.
- **Per-model data** (cache minimums, prices, catalog entries, RPM seeds) stays exact-keyed: a model without a row degrades (no caching, no price), it does not fail.
- **Retired or renamed names are changed by the user, never by a migration** (deployment names are user-chosen, so another tenant may still serve the old one). The command **Use another model everywhere** (`modelNames/modelNameSettings.ts`) changes every setting holding a name; a new `*Model` / `*Deployment` setting must be listed there (`tests/modelNameSettings.test.ts`). A "model does not exist" response from any provider gains that next step (`modelNames/modelNotFound.ts`: chat, multimodal, streaming and local calls; not embeddings, audio or research web search).
### Claude 5.6 on Azure: offered, never assumed (2026-12-22)
Sonnet 5.6 and Opus 5.6 are catalog entries marked `optIn`. The defaults stay on 5.5 (`azureDefaults.ts`), because a tenant may have no 5.6 deployment and the defaults also fill empty fields of saved setups. A person picks 5.6 in the deployment dropdown, or moves every setting at once with **Use another model everywhere**. A `latest-*` name or the Quality speed setting reaches an `optIn` model only once the person has chosen that exact model as the main model or a task model (`chosenAzureClaudeIds`; `tests/azureClaude56.test.ts`, `tests/azureChosen56.test.ts`). Move a default only when the older deployment is retiring. A switch pauses automatic meeting processing until the person confirms the new model (`meetingConsent.ts`); a notice says so as the setting is saved (`meetingConsentNotice.ts`).

**Opus 5.6 keeps data.** It is a Covered Model, hosted on Anthropic infrastructure only (Global Standard), so prompts may be processed outside Azure and the chosen geography. Anthropic is the data processor. Prompts and outputs are kept at least 30 days and then deleted, longer when flagged or legally required. Eligible organisations may use zero data retention instead; only the Anthropic account team or the Microsoft seller can confirm that for a subscription. Sonnet 5.6 offers Azure hosting; which one a deployment uses is chosen when it is created. Sources (read 2026-12-22): [hosting comparison](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/claude-models-hosting-comparison), [data, privacy and security](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/claude-models/data-privacy), [data handling on Foundry](https://platform.claude.com/docs/en/manage-claude/microsoft-foundry-data-handling), [Covered Models](https://support.claude.com/en/articles/15425695-covered-models).

### Transcription deployment (Whisper retirement)
Azure OpenAI Whisper retires 2026-12-15 (`modelCapabilities.ts`: the date and the family rules; never test the name at a call site).
- **No default deployment name.** `azureWhisperDeployment` and `taskModels.transcription` default to empty; without a name or Azure AI Speech the capability resolves `no-deployment` in both routing modes. A saved name is never rewritten.
- **Warn only:** `whisperRetirementNotice` feeds the Transcription settings group and the connection test, only while the deployment is what transcription would call. A `DeploymentNotFound` upload returns `azure-transcription-deployment-missing`.
- **Request shape:** a Whisper deployment gets the unchanged request. A `gpt-*-transcribe` deployment gets `response_format=json` (so no timestamps), a `model` field and api-version `2025-04-01-preview`; a custom name is asked the Whisper way and resent in that shape on a format or api-version 400. Not proven against a live deployment.

- **Known gap:** `latest-gpt` / `latest-gpt-mini` rank only ids without a variant or ending `mini` / `nano`, so suffixed releases (`-sol`, `-terra`, `-luna`) are never picked.

### Key patterns
- **`getAzureApiKey(plugin, provider)`** — `useMainKeyFallback: false` always (no personal-key borrow). `azure-openai` falls back to the shared Foundry key via two sequential lookups.
- **A request to the direct Foundry host takes `getFoundryApiKey(plugin)`**, never `getAzureApiKey(plugin, 'azure-claude')`, which in gateway mode returns the gateway key. This covers Azure AI Speech and the visual lane's `/models/*` routes.
- **"GPT model" is also the chat model when Azure OpenAI is the main provider**: chat is built from `cloudModel`, so every user action that sets `azureGPTModel` (picker, config import) goes through `applyAzureGptModel` (`azureModelSync.ts`), and the connection test probes `effectiveAzureGptModel`. Values that already differ are never rewritten on load.
- **`blockOverride = adapterType === 'azure-openai'`** in `cloudService` drops `modelOverride` on the deployment-routed URL.
- **"Claude model (optional)"** (`azureClaudeModel`): the body `model` is always the deployment name (`cloudModel`); capability and limit rules read `resolveRequestModels(...).capabilityModel`, which is the setting when filled, else the name. A per-call override governs both. Empty is byte-identical to before (`tests/azureClaudeRequestBaseline.test.ts`). In Azure mode PDFs go to Azure Claude; the Claude deployment of the texts reads them; with a GPT main AI that is sent on its own service (`pdfUsesMainService`) with the main requests' gateway auth header. Outside Azure, the specialist PDF model list comes from the model registry (`getProviderModels`), keeping an unlisted stored value. Both Claude fields are catalog-backed pickers (`getAzureModelPresets('claude')` for the deployment, with a Custom name; `getAzureClaudeModels()` plus "None" for the model); a changed deployment resets the model. In Azure mode PDF requests send `effectiveAzureClaudeDeployment`, never a GPT chat model. Every budget, limit and tool choice outside the adapter reads `mainCapabilityModel` / `azureCapabilityModel` (`azureModelSync.ts`), never the raw deployment name. Setup import writes the Claude deployment through `applyAzureClaudeDeployment`, and an explicit blank Claude model clears the stored one.
- **Capability detection**: the resolved canonical model id flows as `modelName` (so `modelCapabilities`/`tokenLimits` regexes match); the deployment name never escapes the adapter.
- **Hygiene**: `PROVIDER_ENDPOINT` Azure entries `''`; no corporate endpoints/keys in defaults; redacted logs. `docs/plans/sync/azure-providers.md` (+ audit summary) are gitignored.

### Tests
`tests/azureClaudeAdapter.test.ts`, `tests/azureOpenAIAdapter.test.ts`, `tests/endpointResolver.test.ts`, `tests/modelCatalog.test.ts`, `tests/requestLimiter.test.ts`, `tests/openaiEmbeddingService.test.ts`, `tests/azureMode.test.ts` (isAzureMode, no-fallback, connection-test redaction).

## LLM Option Fidelity (capability table, fidelity report, stream parity)

**What it is.** Per-call options (`maxTokens`, thinking flags, `modelOverride`, `timeoutMs`, `signal`, `stablePrefix`) used to be dropped silently on several paths. Now one capability table says what each provider can honour, every summarize result reports what it actually did, and the stream path reuses the non-stream request body.

**Read this before** adding a provider, a per-call option, a streaming caller, or anything that compares which model answered.

### Core components
- `src/services/llm/optionCapabilities.ts` — the SSOT. `OPTION_CAPABILITIES[provider]` gives `modelOverride` routing (`per-call` | `service-config` | `deployment` | `none`), thinking (`model-gated` | `none`), `maxTokens`, `timeoutMs`. An unknown provider **fails closed** ("cannot honour"). `routeRole(provider, sameProvider)` is the critic routing matrix (`per-call` / `specialist` / `downgrade`), read by the resolver instead of provider-name branches.
- `Fidelity` (`src/services/types.ts`) on `SummarizeResult` / `LLMCallResult` / `StreamSummarizeResult`: `requestedModel` (id sent) and `reportedModel` (id the response or stream carried) are **never merged**; `routing`; `dropped[]` (closed `DropReason` set); `adjusted[]` (closed `AdjustReason` set). It is optional: absent means *unknown*, never *independent*.
- `CloudLLMService.buildSummarizeBody()` — the one request builder (adapter-owned `formatSummarizeRequest`, i.e. Bedrock, first). The stream path posts it plus `stream: true`. `BaseAdapter.formatStreamingRequest` and `buildOpenAIStreamingRequest` were **removed**; adapters keep only `parseStreamingChunk`.
- `src/services/llm/streamLifecycle.ts` — one owner for the stream's controller, first-byte timer and the caller-signal listener; `disposeStreamLifecycles()` aborts live streams on plugin unload (next to `disposeAzurePacers`). `src/services/llm/streamConsumer.ts` — the shared SSE read loop (cloud and local). `src/services/llm/streamMetadata.ts` — response identity from `message_start` (`message.model`) or a chunk's `model`, kept off the content channel.

### Key patterns
- **`timeoutMs` on a stream is a time-to-first-byte deadline only.** It starts at the request and ends at the first body byte; after that only the caller's signal bounds the stream. The non-stream fallback keeps its own per-attempt `timeoutMs`.
- **Fallback rules (facade).** Caller abort or unload never falls back. A throw or an empty stream (`code: 'STREAM_EMPTY'`) before the first chunk falls back to non-stream and returns the **fallback attempt's** fidelity. A failure after content is `{ success: false, partial: true }` with the stream attempt's fidelity.
- **Application floors are not provider rules.** The 4096 always-thinking floor and the 64000 adaptive floor are this repo's policy; they surface as `raised-to-app-minimum`. The order is: resolve the model, apply the floor, then clamp to the model's output limit (the limit wins).
- **Identity comparison** (critic independence): *same* / *different* only from two **concrete** identities from the same provider (a `reportedModel`, or a per-call `requestedModel`); aliases, `service-config` names and deployment names are routing evidence only. Everything else is *unknown*.
- **Option-less stream bodies changed once, on purpose:** the stream body is now the non-stream body plus `stream: true` (Claude's hard 4096 cap is gone; OpenAI-shaped providers gain the token-cap field and `temperature`). `tests/fixtures/stream-body-baseline.json` was recorded from the code before the extraction and pins the url, headers and key set.
- **Local** honours a concrete `modelOverride`, `signal` (including during retries), `stablePrefix` and a clamped `maxTokens` on both paths, and reports the thinking flags as dropped (`no-model-capability`). Its table row is `per-call`, which makes the local same-provider critic `per-call`; local cross-provider stays a downgrade.

### Tests
`optionCapabilities`, `cloudServiceGeminiOverride`, `cloudServiceStreamBody` (baseline pin + options honoured), `cloudServiceStreamLifecycle`, `llmFacadeStreamFidelity`, `localServiceOptions`, and the registry-driven `adapterOptionFidelity` (expectations from `tests/fixtures/providerWireContract.ts`, with positive and negative controls). Stream tests stub `window.fetch` through `tests/helpers/streamHarness.ts`.

## Claude Adaptive Thinking

**Claude adaptive thinking** (`claudeAdapter.ts`, capability checks in `modelCapabilities.ts`): Opus and Sonnet from 4.6 support adaptive thinking (`claudeSupportsAdaptiveThinking`; Haiku excluded). The `claudeThinkingMode` setting (`standard` default | `adaptive`) controls it: in adaptive mode `applyThinkingParams()` sends `thinking: { type: 'adaptive' }` and raises `max_tokens` to at least 64000. Models that think when `thinking` is omitted (Opus and Sonnet 5.x, Haiku 5.5: `claudeThinksByDefault`) get `output_config.effort: 'low'` and a 4096 `max_tokens` floor on a standard-mode request (`claudeAlwaysThinkingParams`), because thinking shares `max_tokens`; `thinking: { type: 'disabled' }` is never sent (it is a 400 on Opus 5.5 and Sonnet 5.5). No Claude request sends `temperature` / `top_p` / `top_k`: Claude rejects them, and OpenAI-shaped builders drop them for a Claude model id (`isClaudeModelId`). `parseResponseContent()` skips thinking blocks; `parseStreamingChunk()` skips `thinking_delta` events.

---

## Azure Audio Adapters (Azure AI Speech in-region + gpt-audio private)

**Status**: ✅ Implemented (June 2026) — Clusters A–D via `/cycle --autonomous`, per-cluster GPT fix-gates + consolidated Gemini gate (R1 CONCERNS → **R2 APPROVE**). Plan archived (gitignored): `docs/completed/azure-audio-adapters.md`.

First-class **text-to-speech** and **speaker-diarizing speech-to-text** for BOTH audiences: **Azure AI Speech** (regional → in-region processing — the strict-compliance path) and **gpt-audio** (OpenAI-direct, Global-Standard — private/BYO ONLY). The governance pivot (D1): Azure OpenAI audio (Whisper, `/audio/speech`, gpt-audio) is Global-Standard, so the in-region boundary is modelled as a **new `AzureSurface` `'azure-speech'`** — different host (`{region}.tts.speech.microsoft.com` / `<resource>.cognitiveservices.azure.com`), auth (`Ocp-Apim-Subscription-Key`), and body shapes (SSML / multipart).

### Core components
- `src/services/azure/audioProviderPolicy.ts` — **`assertAllowed(plugin,{op,providerId,resolvedSurface?})`**, the SINGLE call-time compliance guard (D5/D8) consulted by narration, engine factories, transcription key resolution, and coordinator diarization selection. Matrix: non-Azure → azure surfaces refused; Azure + `azureSpeechRequired` STRICT → azure-speech ONLY (Whisper//audio/speech/gpt-audio/BYO all refused fail-closed); Azure strict-OFF → legacy + BYO stay reachable EXCEPT `openai-gpt-audio` (never in Azure mode). Unknown provider ids + provider/op mismatches (e.g. deepgram TTS) fail CLOSED.
- `src/services/azure/azureSpeechCredential.ts` — `resolveAzureSpeechCredential` (dedicated `PLUGIN_SECRET_IDS.AZURE_SPEECH` secret → shared Foundry key, NEVER a personal key) + per-op readiness (TTS = region+key; Fast Transcription = explicit custom-domain endpoint+key — no prefix derivation, D10). Returns `source: 'dedicated'|'foundry'`; the connection test appends a dedicated-Speech-key hint to a 401/403 only when the Foundry fallback was used (a stored APIM subscription key is rejected by the direct Speech resource).
- `endpointResolver.ts` — Speech builders return typed `Result` and are host-anchored (R2-M2): `getSpeechFastTranscriptionEndpoint` (`.cognitiveservices.azure.com` + `:transcribe?api-version=2025-10-15`), `getSpeechRealtimeTtsEndpoint`/`getSpeechVoicesListEndpoint` (regional TTS host, charset-validated region).
- `resolveAzureCapability` — strict-aware audio branch: strict ON → speech-only with typed reasons (`no-region`/`no-voice`/`no-key`/`no-endpoint`); strict OFF + mode azure → speech once configured, else legacy azure-openai (UI discloses Global-Standard); explicit BYO respected when strict OFF.
- `src/services/diarization/azureSpeechDiarizationAdapter.ts` — second `DiarizationProvider` (D2): Fast Transcription transcribes-and-diarizes in ONE call. **Seam change (H3): `transcribeWithDiarization(app,bytes,opts)` — the positional `apiKey` is GONE; each provider resolves its own creds** (Deepgram → `createDeepgramProvider(plugin)`). **Typed cost (M6)**: `cost {kind:'actual'|'estimated'|'unknown', usd?, basis?}` (Deepgram actual, Azure unknown). Multipart gotcha (§A, live-verified): the `definition` part MUST be inline `application/json` (a file-shaped part is silently ignored → no diarization). v1 is single-call, 200 MB shared cap (G4 — chunked Azure diarization deferred §8).
- `audioTranscriptionService.ts` — shared `fastTranscribeRequest` (paced via `buildAzureSpeechKey` resource buckets, Azure-aware 429 backoff, abortable) + plain `azure-speech` STT + **gpt-audio bounded STT** (G1/G2: wav/mp3 only, ~5-min caps — Chat Completions bills audio against the context window; ineligible clips fall back to Whisper with the SAME OpenAI key, warning carried, never silent) + `PROVIDER_PRODUCES_TIMESTAMPS` (R2-M4 — gpt-audio false → speaker preview/attribution degrade via `timestampSource:'none'`) + `normalizeSpeechLocale` (short code → BCP-47, §2e).
- `src/services/tts/` — `ssmlBuilder.ts` (D11/H6: XML-escapes untrusted note text, strips XML-forbidden control chars BEFORE empty/budget validation, validates voices incl. dialect subtags `zh-CN-liaoning-*` + `:DragonHD` variants, fail-closed), `voiceCatalogService.ts` (cached regional `voices/list`, grammar backstop offline), `cognitiveSpeechTtsEngine.ts` (SSML → `raw-24khz-16bit-mono-pcm` Int16Array; binds `azureSpeechVoice`), `gptAudioTtsEngine.ts` (Chat Completions `modalities:['text','audio']` `pcm16` = 24 kHz mono LE; newest `gpt-audio-*` from the live catalog, segment-wise version sort). Registry: `azure-speech` + `azure-openai` are `internalOnly` (capability-resolved; `listProviders()` filters them); `openai-gpt-audio` is user-selectable private-only.
- `AudioAttachCoordinator.resolveDiarizationSelection()` — policy-driven provider selection: Azure mode → in-region azure-speech first once configured; strict NEVER falls back to BYO; private + `'deepgram'` → Deepgram (unchanged). Modals gate on availability (no key handling) and use **provider-aware copy**: Deepgram cost preview + third-party disclosure are Deepgram-only; azure-speech shows the own-resource billing note and skips the disclosure.

### Key patterns
- **Compatibility ≠ compliance (D3)**: `azureSpeechRequired` strict mode is fail-closed — an unconfigured Speech surface yields a typed `unavailable` Notice, never a silent Global-Standard fallback. Default OFF = existing users byte-identical.
- **`useMainKeyFallback`-class discipline**: the Speech chain never borrows personal keys; `getGptAudioApiKey` uses main `cloudApiKey` ONLY when the main provider IS openai.
- **Engines never cross surfaces**: the azure-openai `/audio/speech` engine refuses `azure-speech` resolutions and vice versa (factory guards) — a resolution's SURFACE picks the engine.
- **Latest-sentinel rule**: gpt-audio model resolved from the live OpenAI catalog (`gpt-audio-<ver>` newest), pinned fallback only offline.

- **MAI-Transcribe (opt-in, default off)**: `azureSpeechModel: 'default'|'mai-transcribe'` (+ `azureSpeechGlossary`). The model pin lives only in `azureDefaults.ts` (`AZURE_SPEECH_MAI_MODEL`); `buildFastDefinition` with no `enhanced` argument is the old definition byte for byte (pinned in `tests/speechModel.test.ts`). MAI sends `enhancedMode`, a short locale only when certain, `phraseList` (names + glossary, de-duplicated, 10,000-word cap) and no `maxSpeakers`. A model- or region-shaped 4xx (`isMaiUnavailable`) retries once on the default model, one notice, and `MaiAvailability` skips MAI until the model or endpoint setting changes; a 401, 429 or timeout is never a model fallback. MAI may number speakers from 0 (`withOneBasedSpeakers`). The consent recipient's `deployment` is the MAI model only when selected, so choosing it asks for consent again; the text says "Sweden Central or the EU data zone". Applies to the diarized route only; plain STT stays on the default model. Not updated: `azureConfigTransfer` / `azureEffectiveFields` (a pasted config must not enable MAI silently).
- **Names and terms for the standard speech model (opt-in, default off)**: `azureSpeechPhraseHints` sends a `phraseList` with the default model: people there, kept people, correction hints, the person's own names, then the glossary (`buildStandardPhrases`: at most 500 phrases, 60 characters each, 8,000 together; `left` counts the rest). Off, the request is byte-identical. When Azure refuses the list itself (`isPhraseListRefused`, a 400 that names it), one request without it follows, after `onPhrasesRefused` was awaited; any other error is not retried. The MAI fallback sends no list. Settings say how many are sent (`tests/meetingPhraseHints.test.ts`). The choice of speech model (`renderSpeechModel`), the switch and the list of terms (`renderNamesAndTerms`) are in AI provider > Transcription. MAI processes sound in another region, which the description of the choice says.
- **Per-request limits** are one table (`azure/speechLimits.ts`): 5 h / 200 MB for both routes and both models. 5 h is Microsoft's documented fast-transcription limit ("< 5 hours per file", "< 500 MB", quotas page updated 2026-12-15, no separate figure for diarization); 200 MB is the app's own cap. Measured 2026-12-12: up to 240 min (57.6 MB) accepted by both models with diarization on. MAI rejects `maxSpeakers` (HTTP 400), so it over-splits speakers (27 clusters on a 4-person, 99-minute meeting): `foldMinorSpeakers` acts only on a response with 8 or more clusters of which 4 or more are minor: it folds clusters under 5% of the speech into the one major speaker within 3 s, else leaves the phrase unlabelled. The default model is recommended for meetings. Long recordings split: see [meeting-pipeline](meeting-pipeline.md).

### Tests
`tests/speechModel.test.ts`, `tests/longRecording.test.ts`, `tests/speakerStitch.test.ts` +
`tests/{audioProviderPolicy(19),azureSpeechCredential(11),azureSpeechDiarizationAdapter(21),ssmlBuilder(15),cognitiveSpeechTtsEngine(11),gptAudioTtsEngine(17),azureCapabilitiesSettingsSection(5)}.test.ts` + extended `endpointResolver`/`resolveAzureCapability`/`settingsMigration`/`tests/diarization/deepgramAdapter` (seam-migrated) + fixture `tests/fixtures/azureSpeech/fast-transcription-2speaker.json` (live-verified §A shape).

## Azure 429 Rate-Limit Throttling (RPM pacing + Azure-aware retry)

**Status**: ✅ Implemented (June 2026) — pass 1 (text egress) + **coverage pass (ALL egress)**

Paces outbound Azure requests under the low Azure RPM cap (~10/min) so batch tagging / index rebuilds don't 429-storm, + Azure-aware retry. A concurrency cap **alone is not RPM pacing** (cap-2 × fast calls ≈ hundreds/min), so the pacer enforces TWO gates.

### Coverage (azure-throttle-coverage) — EVERY Azure egress is paced
Non-Azure byte-identical; embeddings excluded (already cap-1 `embeddingQueue`):
- **Shared seam**: `withAzureLease(key, signal, fn)` (the ONE lease wrapper for fetch/cross-module egress) + **SSOT key builders** `buildAzureClaudeDeploymentKey` / `buildAzureOpenAIDeploymentKey` (over the ONE canonical `normalizeAzureEndpointToHost` — no raw fallback; host+model canonicalized) + `isAzureHost`. The old divergent `azureRateLimitKey` was REMOVED. `cloudService.pacedRequestUrl` + `azurePacerKey()` route through these.
- **Multimodal** (`sendMultimodal`, PDF/image — the high-TPM gap): paced + retried + an **exhausted-token-429 → actionable `AzureRateLimitError`** fallback. **No pre-emptive >TPM fail-fast** — a base64 body has no reliable client-side token estimate and `max_tokens` is only a ceiling, so `estimateMultimodalMinTokens` returns 0 (`classifyTpm` never fires for multimodal); every 429 retries and a genuine >TPM surfaces via the exhausted path.
- **Streaming** (`summarizeTextStream` + web-search `runStreamLoop`): **admission-ONLY** lease — wraps just the initial fetch + status read so the RPM start is counted, then releases; the SSE body streams un-leased (a whole-stream lease would freeze all other Azure calls at `maxConcurrent`). Initial-429 retries outside the lease.
- **Web-search** (`claudeWebSearchAdapter`): per-attempt admission lease on the **SAME** `buildAzureClaudeDeploymentKey` bucket the text path uses → text + research share ONE deployment RPM budget (released before the WS backoff — deadlock-safe).
- **Audio/Whisper** (`audioTranscriptionService`): `pacedWhisperRequest` **self-detects** Azure from the resolved endpoint (`resolveWhisperPacingKey` → `extractWhisperDeployment`) — NO `TranscriptionOptions` change, NO edits to the 9 call sites. It OWNS its request timeout via an internal `AbortController` (clears the timer + aborts the retry loop on timeout → no leaked timer, no zombie paced loop; at most one in-flight `requestUrl` dangles since Obsidian can't cancel it).
- Tests: `withAzureLease.test.ts`, `cloudServiceAzureThrottle.test.ts` (extended), `claudeWebSearchPacing.test.ts`, `audioTranscriptionPacing.test.ts`. **Plan**: [docs/completed/azure-throttle-coverage.md](../completed/azure-throttle-coverage.md).

### Pass 1 (text egress) — the pacer core
- `src/services/azure/azureRequestPacer.ts` — **`AzureRequestPacer`**: a self-contained, bounded-FIFO, two-gate scheduler — (a) max-concurrency + (b) a rolling-60s **request-START window** (max-RPM admission). Single FIFO, atomic dual-gate grant (start ts recorded at grant), **abortable leases** (cancel-while-queued removes the waiter), **in-place `setPolicy`** (preserves window/active/FIFO — no recreation), injectable `{now,setTimeout,clearTimeout}`. Per-deployment registry `getAzurePacer(key)` keyed by the SSOT `buildAzure{Claude,OpenAI}DeploymentKey` builders (see Coverage above); `setAzurePacerPolicy` (global, in-place) + `disposeAzurePacers` (unload). `AZURE_PACER_MAX_QUEUE=256`. **Supersedes** the previously-unused `requestLimiter.SimpleSemaphore` for the Azure path (a fixed-size semaphore queue can't express a dual gate).
- `src/services/azure/azureRateLimitHeaders.ts` (pure) — parse BOTH Azure header shapes (`x-ratelimit-*` + `-reset-*`/`-renewalperiod-*` + `retry-after` + `retry-after-ms`/`x-ms-retry-after-ms`). **`computeAzureBackoffMs`**: exhausted-dimension reset → MAX-of-resets (never min — min re-429s) → capped exponential; **authoritative resets/retry-after honoured uncapped**, only the fallback capped at 60s. **`classifyTpm` + `estimateMinProcessedTokens`** — the text >TPM fail-fast = token-dim 429 body AND the **INPUT-ONLY** lower bound (`len/5`) > `limit-tokens`. It does NOT count `max_tokens` (a ceiling, not committed usage): live-proven that counting it hard-failed a tiny Mermaid prompt as "~64k tokens" at a 10k TPM when it would have succeeded on retry. Fail-fast only when the INPUT alone can never fit; everything else retries. `logAzureRateLimitHeaders` (allowlisted numeric headers only).
- `src/services/azure/azureRateLimitError.ts` — typed `AzureRateLimitError{kind:'tpm-exceeded'|'queue-full'}`; `formatAzureRateLimitNotice.ts` — shared i18n mapper (`t.azureRateLimit.*`).
- `cloudService.ts` — wired into BOTH `postWithRetry` (summarize) + `makeRequestWithRetry`/`tryOneRequest` (tagging) via `pacedRequestUrl`, **Azure-gated** (`isAzureAdapter` = `adapterType.startsWith('azure')`). The lease is held ONLY for the in-flight HTTP (released before backoff → no pool stall — the deadlock crux). >TPM throws `AzureRateLimitError` (non-retriable via `isNonRetriableError`). **Non-Azure path byte-identical.** Summarize path propagates the caller `AbortSignal`; tagging path has no caller signal (pre-existing, not cancellable) → waiters drain via the RPM window + are rejected on dispose.
- `main.ts` sets the policy from settings on init + change, disposes on unload. At most 4 requests at a time for each deployment (`FIXED.azureConcurrentRequests`); setting: `azureMaxRpm` + migration + `LLMSettingsSection` controls.
- Tests: `azureRequestPacer.test.ts` (FIFO/RPM-window/abort/deadlock/NaN/policy/dispose), `azureRateLimitHeaders.test.ts`, `cloudServiceAzureThrottle.test.ts` (>TPM fail-fast, non-Azure-untouched, RPM-retry), `formatAzureRateLimitNotice.test.ts`, `azureThrottleWiring.test.ts`. **Plan**: [docs/completed/azure-429-throttling.md](../completed/azure-429-throttling.md) (GPT R1-R2 + Gemini; caught: concurrency≠RPM, output-budget TPM, single-FIFO cancellation, dimension-aware backoff).

## LLM Gateway-Lite (fail-closed profile + observability + contention-safe indexing)

**Status**: ✅ Implemented (June 2026)

A thin coordination layer over the existing long-lived LLM service — NOT a gateway rewrite. Three plugin-scoped SSOTs the rest of the code reads, fixing three live-session failures (Azure routing leak, background-indexer 429 storm, invisible call fan-out).

### Core components
- `src/services/providerProfile.ts` — `resolveProviderProfile(plugin): ProviderProfile` (D1 SSOT): `{ valid, mode: 'azure'|'personal'|'local', provider, providerLabel, endpointHost, model, keySource, error? }`. Composes `isAzureMode`/`resolveEndpoint`/`getAzureApiKey`/`getProviderKey`; never throws (secret lookups wrapped); Azure validity requires a well-formed **HTTPS** endpoint + non-blank key.
- `src/services/llm/nullLLMService.ts` — `NullLLMService` (D2): a SEPARATE fail-closed class (not a flag) implementing `MultimodalLLMService` whose every method returns `{ success:false, error }` with **no network path**. Installed by `initializeLLMService` when `mode==='azure' && !valid` + one Notice. The structural reason the negative test holds.
- `src/services/foregroundGate.ts` — `ForegroundGate` (D3): ref-counted boolean mutex. `isActive()`, `withForeground<T>(fn)` (acquire→`try/finally` release — leak-safe, the ONLY access), `onIdle(listener)` (fires on end→idle, returns unsubscribe). Constructed ONCE in `onload`.
- `src/services/embeddings/embeddingCooldown.ts` — `EmbeddingCooldown` (D4.2): `note429(retryAfterHeader)` sets `max(Retry-After, escalating backoff)` clamped to a **10-min ceiling**; `isCoolingDown()`/`remainingMs()`/`reset()`. `parseRetryAfter` handles delta-seconds + HTTP-date. Injectable clock for tests.
- `src/services/vector/embeddingQueue.ts` — `EmbeddingQueue` (D4.4): plugin-scoped cap-1 serializer. One enqueue = one note (`ChunkTask[]` + `onBatchSuccess`). The drain dequeues exactly `maxBatchSize` **chunks**/iteration so one iteration = one request (no double-billing on partial failure). Typed re-enqueue on `cooldown`/`rate-limit`; drop+settle on `error`/throw; **90s per-request timeout** (cap-1 liveness); foreground-yield via one-shot `onIdle`; path-dedup/supersede; per-batch completion promise. **Disposed only in `onunload`** (NOT `vectorStoreService.dispose()`, which runs on settings re-init).
- `src/ui/components/providerBadge.ts` — pure `renderProviderBadge(container, profile, t)`: `🏢 Azure`/`👤 Personal`/`💻 Local`/`⚠ not configured` pill, `role="img"` + `aria-label`, host tooltip. Warns for ANY invalid profile.
- `src/utils/abortableSleep.ts` — `abortableSleep(ms, signal)`: resolves early on abort, clears timer, never rejects.

### Key wiring
- `main.ts`: constructs `foregroundGate`/`embeddingCooldown`/`embeddingQueue` ONCE in `onload`; `initializeLLMService` resolves+caches `providerProfile` (init-epoch guard so the latest init wins), installs `NullLLMService` on invalid Azure, wires the `onCall` counter + `onProfileChange` listener set. Plugin contract gains `providerProfile`, `foregroundGate`, `withForeground`, `onProfileChange`, `llmCallCounter`, `embeddingQueue`, `embeddingCooldown`.
- `IEmbeddingService` (`embeddings/types.ts`) gains a typed failure `reason: 'cooldown'|'rate-limit'|'error'` + `readonly maxBatchSize` (implemented on all 6 providers). Only network providers set cooldown/rate-limit. `openaiEmbeddingService` short-circuits on cooldown, uses `requestUrl({throw:false})`, reads `Retry-After`. The shared cooldown is injected via `createEmbeddingServiceFromSettings(settings, key, cooldown)`.
- `vectorStoreService`: splits notes → `ChunkTask` → `embeddingQueue.enqueue`; `indexNote` is fire-and-forget, `rebuildVault`/`indexAllNotes` `await` the per-batch completion (truthful "rebuild complete"); `removePath` on delete/rename. `batchGenerateEmbeddings` CONTRACT: any-size input → multi-request → strict 1:1 output (the queue passes ≤`maxBatchSize`; bulk callers rely on the split loop).
- `CloudLLMService`: per-call attribution `logger.debug('LLM', …)` + injected `onCall()` counter + `options.label`; `postWithRetry` threads `signal` + `onRetryStatus`, uses `abortableSleep` (Cancel interrupts a 429 stall), an aborted op throws `'Aborted'` (not the last 429 response). `summarizeTextStream` gains a trailing `options` param; the facade merges options into the stream→non-stream fallback.
- `withForeground` wraps user-entry flows: chat send (`UnifiedChatModal.handleSend`), presentation build/polish/brand-audit (`PresentationModeHandler`), `summarize`/`translate`/`minutes` (the minutes wrap is in `MinutesCreationModal` — the real LLM call site). Tagging + newsletter deferred (graceful, additive).

### Patterns
- **NullLLMService over a flag**: no two-mode service, no method can forget the guard. Negative test (`azureMode.test.ts`): misconfigured Azure ⇒ `NullLLMService` ⇒ zero `requestUrl` calls to any `anthropic.com` host.
- **Cap-1 serializer is the real thundering-herd fix** (not the cooldown alone): the first 429 sets the cooldown before the next request fires.
- **Queue reaches the CURRENT embedding service indirectly** (`getEmbeddingService()` accessor) so a settings-driven swap doesn't leave a stale instance.
- **i18n**: `t.llmGateway.*` (badge labels, status line, retry/cancel, Azure-misconfig notice).

### Tests
`tests/providerProfile.test.ts`, `tests/foregroundGate.test.ts`, `tests/embeddingCooldown.test.ts`, `tests/embeddingQueue.test.ts`, `tests/providerBadge.test.ts`, `tests/abortableSleep.test.ts`, extended `tests/azureMode.test.ts` (keystone negative test) + `tests/openaiEmbeddingService.test.ts` (cooldown short-circuit + Retry-After + maxBatchSize).

**Plan**: [docs/completed/llm-gateway-lite.md](../completed/llm-gateway-lite.md) · **Audit summary** (gitignored): `docs/completed/llm-gateway-lite-audit-summary.md`.

## Anthropic Prompt Caching (Phases 1/2/2c/3)

**Status**: ✅ Implemented (May 2026), extended to batch tagging, the presentation iterate loop and the summarise map phase (Oct 2026) — Claude-only, opt-in per call

### Overview

The Claude adapter emits `cache_control: {type: 'ephemeral'}` markers on stable prompt prefixes so repeat calls within the 5-minute TTL read prefix tokens at 0.1× the input cost instead of 1× (Anthropic's 90% cache-read discount). Cache writes cost 1.25×, so a marker only pays from the second call within the TTL: callers mark a prefix only when they know it will be re-sent (a multi-note batch, an iterate loop, the chunks of one document) — never a one-shot call. The marker is emitted only when the prefix clears the model's *documented* cache minimum; below it (or for a model whose minimum is not documented) the prefix is concatenated and the prompt is unchanged. Anthropic ignores a marker below the minimum at no charge, so the gate exists to leave prompts alone, not to avoid a fee.

#### Per-model minimum (`claudeMinCacheableTokens`)

[src/services/adapters/modelCapabilities.ts](../../src/services/adapters/modelCapabilities.ts) holds an exact `(tier, major, minor) → tokens` table (checked against Anthropic's docs 2026-10-22). It is **not monotonic across generations**, so a newer version never inherits an older row:

| Minimum | Models |
|---|---|
| 512 tokens | Opus 5 / 5.5 / 5.6, Sonnet 5.5 / 5.6, Haiku 5.5, Fable 5 / 5.1, Mythos 5 / 5.1 |
| 1024 | Opus 4 / 4.1 / 4.8, Sonnet 4 / 4.5 / 4.6 / 5 |
| 2048 | Opus 4.7, Mythos Preview (`claude-mythos-preview`), Haiku 3.5 (`claude-3-5-haiku-*`, retired on the first-party API) |
| 4096 | Opus 4.5 / 4.6, Haiku 4.5 |
| *undocumented* | everything else — renamed Azure deployments, non-Claude ids, a version not yet in the table → `undefined`: **never cached, prompt unchanged** |

The gate compares `stablePrefix.length` to `minTokens × 4` chars. **When Anthropic ships a new model, add its row** — until then it simply runs uncached.

### Architecture

**Provider-neutral API** ([src/services/types.ts:96-127](../../src/services/types.ts)):
- `SummarizeOptions.stablePrefix?: string` — optional cacheable prefix
- Callers pass volatile content via `prompt`, stable content via `stablePrefix`
- `GenerateTagsOptions.stablePrefix` / `label` — the same contract for `generateTags(prompt, options?)`
- `PromptParts { stablePrefix?, prompt }` + `joinPromptParts` ([src/services/prompts/promptParts.ts](../../src/services/prompts/promptParts.ts)) are the single recombination rule; builders expose `buildXParts()` and keep `buildX()` as the joined string, byte-identical to the pre-split prompt
- Non-Claude providers (Gemini, OpenAI, Azure OpenAI), the local provider, below-minimum prefixes and the stream path all send `joinPromptParts(stablePrefix, prompt)` — no caller-side branching. (The local provider and the stream path used to *drop* the prefix; fixed Oct 2026.)

**Claude-specific shaping** ([src/services/cloudService.ts:632-720](../../src/services/cloudService.ts)):
- `buildClaudeCachedPrompt(systemPrompt, prompt, modelName, stablePrefix)` ([src/services/adapters/claudePromptCache.ts](../../src/services/adapters/claudePromptCache.ts)) returns `{ systemField, userContent }`; used by the summarize path and by the Claude adapters' `formatCachedRequest`
- At or above the model minimum: `systemField = [{type:text, boilerplate}, {type:text, stablePrefix, cache_control:{type:'ephemeral'}}]`, `userContent = prompt`
- Below the minimum, an undocumented model, or no stablePrefix: `systemField = string boilerplate`, `userContent = joinPromptParts(stablePrefix, prompt)`
- Composes with adaptive thinking — both can be present in the same body

**Tagging path** (Oct 2026): `generateTags(prompt, { stablePrefix, label })` threads through `sendRequest` → `makeRequestWithRetry` → `CloudLLMService.buildTagRequestBody`. An adapter that implements the optional `formatCachedRequest(prompt, stablePrefix)` (`claude`, `azure-claude`) gets the split; any other adapter receives `formatRequest(joinPromptParts(...))`, so a provider that doesn't understand the split can never lose the prefix. The Azure TPM fail-fast sizes the same body that is sent.

**Cache usage instrumentation** ([src/services/llm/llmUsageLog.ts](../../src/services/llm/llmUsageLog.ts)):
- `logLlmUsage(label, adapterType, model, usage)` is called by `CloudLLMService` after parsing each response (summarize, tagging, multimodal) and by the Claude adapters on the stream `message_start` event
- Understands the Anthropic usage shape and the OpenAI-compatible one (Azure OpenAI's `prompt_tokens_details.cached_tokens` / `cache_write_tokens`)
- Format: `[Cache] {label} {adapter} model=X in=N cache_write=N cache_read=N out=N` — numbers, label, provider and model only, **never prompt or response text**. Labels: `tagging`, `presentation-refine`, `presentation-polish`, `chat` (default), `multimodal`, or the caller's `SummarizeOptions.label`. The stream line is labelled `stream-start` (cache counters are final there, the output count is provisional)
- Routes through `logger.debug` — silent in production, visible when `debugMode` is on
- Foundation for measuring hit rates without external metrics pipeline

### Wired call sites

| Site | File | Stable header | Volatile payload |
|---|---|---|---|
| Minutes chunked extraction (Phase 2) | [minutesService.ts:587-606](../../src/services/minutesService.ts) | `buildChunkExtractionPrompt({dictionary, agenda, participants, contextSummary, ...})` | per-chunk transcript |
| Minutes single-call (Phase 2c) | [minutesService.ts:302-336](../../src/services/minutesService.ts) | `getStyleSystemPrompt({...})` | `buildMinutesUserPrompt({...meta, transcript, ...})` JSON |
| Minutes consolidation (Phase 2c) | [minutesService.ts:672-700](../../src/services/minutesService.ts) | `buildStyleConsolidationPrompt({...})` | `JSON.stringify(consolidationPayload)` |
| Minutes intermediate-merge (Phase 2c) | [minutesService.ts:909-919](../../src/services/minutesService.ts) | `buildIntermediateMergePrompt(mergeContext)` | `Extracts to merge:\n${JSON.stringify(batch)}` |
| Free Chat (Phase 3) | [FreeChatModeHandler.ts:203-333](../../src/ui/chat/FreeChatModeHandler.ts) | auto-memory instruction + global memory + project instructions/memory/files + flat attachments | conversation history + RAG retrieval + question |
| Batch tagging (≥2 notes) — folder / vault / multi-select, newsletter fetch post-processing (≤ `newsletterFetchLimit`, default 20 notes, tagged back to back), Kindle import (one call per book) | [main.ts](../../src/main.ts) `analyzeAndTagNote` (`cacheTagPrefix`), [newsletterService.ts](../../src/services/newsletter/newsletterService.ts) `postProcessNotes`, [KindleSyncModal.ts](../../src/ui/modals/KindleSyncModal.ts) | `buildTaxonomyTagPromptParts` head: language, folder scope, task, taxonomy structure, taxonomy | the note + output rules |
| Presentation refine / polish / selective refine (+ repair) | [presentationHtmlService.ts](../../src/services/chat/presentationHtmlService.ts), [refineDeckIrSelective.ts](../../src/services/chat/refineDeckIrSelective.ts) | `buildIrSystemPrompt({outputLanguage})` (~5k chars, shared by all three) | current deck + request / selections |
| Summarise chunk map phase | [summarizeCommands.ts](../../src/commands/summarizeCommands.ts) via [chunkingOrchestrator.ts](../../src/services/chunkingOrchestrator.ts) `resolveMapCall` | injection guard + persona (`buildSummaryPromptParts`) | requirements (language, user context, previous-chunk context), chunk position, content |

#### Deliberately not wired

A marker on a one-shot call pays +25% on the prefix and is never read back, and a prefix under the smallest minimum (512 tokens ≈ 2 KB) cannot be cached at all. So: **translate, research extraction/synthesis/decompose/triage, newsletter triage, integrate and improve** are left alone (fixed block < 512 tokens, or a single call); a one-off single-note tag (the command, the integrate follow-up — not the loops above), **new-deck generation** (its prefix carries the slide count, so only a rare repair would reuse it) and the single-chunk/reduce summarise calls are unmarked; the **storyboard** is deliberately unwired (see below); the **newsletter daily brief** needs ≥2 buckets in one fetch and a join-separator change. The no-persona summary prompt is unsplit (its fixed head is too small to cache).

### Where caching pays off

- **Chunked minutes** (90-min meeting → 12+ sequential calls): 1 write + 11 reads = ~80% prefix-token cost reduction
- **Truncation retries** (`retryIfTruncated` re-fires with same prefix + larger maxTokens): write on attempt 1, read on attempts 2-3
- **Regeneration** (user re-runs minutes for same meeting after tweaking persona / re-running on Low-coverage warning): cache_read across runs within TTL
- **Multi-turn chat** (project mode with substantial instructions + attached files): write on turn 1, read on turns 2-N. TTL refreshes on every hit
- **Hierarchical merge** (multiple batches within one reduction pass): same merge header reused across batches

### Phase 3 — chat stable/volatile split discipline

Free Chat reorganised `buildPrompt` ([FreeChatModeHandler.ts:203-333](../../src/ui/chat/FreeChatModeHandler.ts)) so stable parts collect into one contiguous prefix, volatile parts into a separate suffix:

```
STABLE (eligible for cache_control):
  1. auto_memory_instruction          ← only when memory exists
  2. global_memory
  3. project_instructions
  4. project_memory
  5. project_files (pinned)
  6. flat attachments                  ← moved AHEAD of history to stay contiguous

VOLATILE (must come AFTER cache marker):
  7. conversation_history              ← grows per turn
  8. attachment_context (RAG retrieval) ← varies per query
  9. question                          ← the new user input
```

`SendResult.stablePrefix?: string` ([ChatModeHandler.ts:110-133](../../src/ui/chat/ChatModeHandler.ts)) carries the split; `UnifiedChatModal.processChatRequest` forwards it to `summarizeText` options when present.

### officeparser bundling fix (related)

Phase 2 work surfaced that officeparser was silently broken in the production bundle (cascade: `util.inherits is not a function` → `file-type` chain throws → esbuild's `__commonJS` caches half-initialised exports → all subsequent calls return broken module with missing `parseOffice`). Root cause: the original `electronBuiltinShimPlugin` in [esbuild.config.mjs:42-60](../../esbuild.config.mjs) wrote literal `require('util')` inside the shim, which esbuild's static scanner rewrote to point at the shim itself — infinite cycle, esbuild returned `{}`. Fixed by resolving require indirectly via `window.require || globalThis.require || null` so esbuild can't see the call site. Also added [src/stubs/tesseractNoop.cjs](../../src/stubs/tesseractNoop.cjs) and aliased `'tesseract.js' → stub` so officeparser's eager `require('tesseract.js')` (for OCR support we never use) doesn't pull in Web Worker spawning code that fails to bundle for Electron renderer. Diagnostic logging in [documentExtractionService.ts:148-172](../../src/services/documentExtractionService.ts) surfaces the actual exception on future officeparser load failures + defensively returns null when `parseOffice` is missing.

### Verifying caching is working

1. Enable Debug mode (Settings → AI Organiser → Your AI → AI provider)
2. Open Dev Tools (Ctrl+Shift+I), filter Console by `Cache`
3. Run any Claude-routed flow that has a long stable prefix (Minutes with a loaded dictionary, chat with a project + memory + attached doc)
4. Look for `cache_write=N` on first call, `cache_read=N` on subsequent calls within 5 min
5. If `cache_write` stays 0: the prefix is below the model's minimum (see the table above), or the model id has no row in `claudeMinCacheableTokens` — check the `model=` field of the line
6. If writes happen but `cache_read` stays 0 between calls: something dynamic is busting the prefix (timestamp? date? user-id?) — diff two consecutive prefixes

#### Storyboard caching: decision (Oct 2026) — not wired

Measured from the code (`buildStoryboardPrompt`, `runStoryboardLLM`):

- **Prefix size clears the minimum.** The base storyboard prompt is ≈3.3 KB (≈830 tokens) with an empty evidence catalog and ≈9.5 KB (≈2.4k tokens) with a 20-span catalog of ~300 chars each, so it clears 512 tokens (Sonnet 5.5) and, with sources, 2048 (Opus 4.7). Size is not the obstacle.
- **Reuse is conditional.** Only repair attempts re-send the base prompt (up to 3 attempts per run, `MAX_STORYBOARD_ATTEMPTS`); a first-attempt success never reads a cache entry. A marker on every run pays +25% on the whole prompt, so caching only wins when the expected number of *additional attempts issued per run* exceeds ≈0.28 (0.25 write premium ÷ 0.9 read saving, 5-minute TTL).
- **The repair rate is not known.** No usage log in the repo carries it, and the only evidence is anecdotal (the 2026-06 comment on `MAX_STORYBOARD_ATTEMPTS`: "1 of 2 cold runs failed through both the generator AND the one repair" on Azure Claude, before the third attempt was added).
- **Wiring is not byte-identical.** The storyboard prompt is one block: attempt 1 *is* the whole prompt, so there is no volatile tail to send as the user message. Marking it needs either an added fixed tail sentence or a reordered prompt (`<user_brief>` currently precedes the requirements and the catalog), both of which change what the model sees on every run — a quality-sensitive change, not a caching change.

**Decision:** leave it unwired. `runStoryboardLLM` now logs one content-free debug line per run — `storyboard run <label>: attempts=N/3 outcome=ok|exhausted|llm-error|aborted|threw` — so the rate can be computed (extra attempts = Σ(attempts−1) ÷ runs, first-attempt successes included in the denominator). **Revisit** when that average exceeds ≈0.28 over a representative window; the cheapest wiring then is `stablePrefix = systemPrompt` with a fixed one-line tail on every attempt, gated on a quality check of attempt-1 output with and without the tail.

#### Stream errors

A provider `error` event inside an HTTP-200 SSE stream (`event: error` / `data: {"type":"error","error":{...}}`, e.g. `overloaded_error`) used to be dropped as an unknown event, so a stream that died mid-way read as a successful, merely short, answer. `parseAnthropicSseLine` ([src/services/adapters/anthropicStream.ts](../../src/services/adapters/anthropicStream.ts), shared by the direct and Azure Claude adapters) now throws `StreamProviderError`; `CloudLLMService.summarizeTextStream` turns it into `{ success: false, error: "<provider> stream error (<type>): <message>" }` (partial text already delivered through `onChunk` stays delivered; none is returned as a success) and the facade does not retry it as a non-stream call.

#### Declined answers

A service can decline one request and still answer HTTP 200: Claude `stop_reason: "refusal"`, OpenAI and Azure OpenAI `finish_reason: "content_filter"` or a `refusal` field (a blocked prompt is HTTP 400 `content_filter`), Gemini `finishReason` `SAFETY`, `RECITATION` and the like or `promptFeedback.blockReason`. It happens with harmless text, and it can cut a text off part way. [src/services/adapters/declined.ts](../../src/services/adapters/declined.ts) is the one detector; **every route that turns a reply into text asks it** and returns a failure (`declined: true`, or `DeclinedError` where the route throws), never success. A new route must too.

- The guidance codes are `ai-declined` and, after streamed text is already on screen, `ai-declined-partway`. Provider words are never shown.
- A decline says nothing about the key or the job: nothing is told to the AI status (`tell`), a settings test reports it as unclear, and nothing is retried on its own.
- Nothing is reworded to get past the filter.

### Azure / APIM: what is and is not verified

- `azure-claude` builds the **same Anthropic body** as direct Claude (`/anthropic/v1/messages`; gateway mode only swaps the auth header), so `cache_control` leaves the plugin unchanged. Microsoft Foundry supports Claude prompt caching (caches are per workspace).
- **Verified end to end (2026-10-23):** one company APIM gateway in front of Foundry Claude (`azure-claude`, `claude-sonnet-5-5`) forwards `cache_control` untouched — a first call reported `cache_write=5628` and the next `cache_read=5628`. Another gateway may differ; if one strips the field the call still succeeds, just uncached. **Probe (to check a gateway):** Debug mode on, run *Tag folder* on ≥3 notes, read the `[Cache] tagging azure-claude model=…` lines. A nonzero `cache_write` on the first line proves the marker reached Anthropic through the gateway; later lines with `cache_read > 0` prove hits. All zeros is inconclusive unless eligibility is checked first (the model has a table row and the first call's `in=` exceeds its minimum).
- Azure OpenAI (`gpt-5.x`) caches automatically on an identical ≥1024-token prefix and reports it as `cached_tokens`. The plugin never sends `cache_control` or `prompt_cache_*` to an OpenAI-shaped body (the latter returns 400 on pre-5.6 models); prefix-first ordering is what keeps automatic caching working.

### Tests

- [tests/promptCachingGate.test.ts](../../tests/promptCachingGate.test.ts): the minimum table (every row + undocumented ids), `joinPromptParts`, `buildClaudeCachedPrompt` (boundary at `min×4`, per-model outcomes, undocumented model never caches)
- [tests/promptCachingPipelines.test.ts](../../tests/promptCachingPipelines.test.ts) and [tests/promptCachingSummarisePresentation.test.ts](../../tests/promptCachingSummarisePresentation.test.ts): byte identity against `tests/fixtures/prompt-caching-baseline` (prompts rendered before the rollout) for the tag, summary and presentation builders; byte-stable heads across a batch/chunk run; tag transport per provider (`claude`, `azure-claude`, `openai`, `gemini`, `azure-openai`, local); adapter envelope parity; local and stream no-longer-drop; `resolveMapCall` and orchestrator single-chunk flattening
- [tests/promptCachingTagWiring.test.ts](../../tests/promptCachingTagWiring.test.ts): which tag calls carry a prefix (batch of 2+ yes, single note no)
- [tests/promptCachingUsageLog.test.ts](../../tests/promptCachingUsageLog.test.ts): both usage shapes, label defaulting, no prompt/response text in the `[Cache]` lines
- [tests/streamProviderError.test.ts](../../tests/streamProviderError.test.ts): SSE error events through both Claude adapters and `summarizeTextStream` (text-then-error, error first, error in the final buffer, facade no-fallback, healthy-stream control)
- [tests/storyboardAttemptLog.test.ts](../../tests/storyboardAttemptLog.test.ts): the per-run attempts / outcome line, content-free
- [tests/dollarTokenInsertion.test.ts](../../tests/dollarTokenInsertion.test.ts): text containing `$&`, `$1`, `$$`, `$` + backtick and `$'` round-trips verbatim through the prompt placeholders and the note-writing sinks

Earlier tests (May 2026):

- [tests/claudeAdapterCacheUsage.test.ts](../../tests/claudeAdapterCacheUsage.test.ts) (10 tests): `logCacheUsage` fires correctly on both code paths, silent when `debugMode` off, graceful when `usage` field missing or response is null/undefined
- [tests/claudePromptCaching.test.ts](../../tests/claudePromptCaching.test.ts) (10 tests): body shape transformation, per-model thresholds from the documented table, idempotency (same prefix → byte-identical system field across calls), no marker for non-Claude providers, composes with adaptive thinking
- `tests/freeChatModeHandler.test.ts` (5 new): stable/volatile split, prefix invariance across turns with same context, prefix-busting when memory is added between turns
- `tests/minutesService.test.ts` (5 updated): assertions migrated from `prompt`-only to combined `prompt + options.stablePrefix` (style instructions moved out of user message into stablePrefix)

### Key patterns
- **Threshold gate, fail closed**: the prefix is concatenated when it is below the model's documented minimum **or the model is not in the table**. Below-threshold and unknown-model callers get no behaviour change.
- **Mark only expected reuse**: the caller decides (batch, iterate loop, multi-chunk), not the transport. A one-shot marker costs +25% and is never read.
- **Fingerprint discipline**: same patterns from audio narration's `LLM_ENHANCEMENT_PROMPT_VERSION` salting apply here — any change before the cache marker busts the cache hash. Avoid embedding timestamps, dynamic IDs, or per-call counters in the stable prefix.
- **Volatile-after-stable invariant** (chat handler): test `freeChatModeHandler.test.ts` asserts `stablePrefix` is byte-identical between turns 1 and 2 when context doesn't change. The reorder of "flat attachments above history" is what makes this true — pre-Phase-3, attachments sat AFTER history, so the prefix wasn't contiguous.
- **Provider-neutral API**: `stablePrefix` on generic `SummarizeOptions` works for all providers. Claude uses it for `cache_control`; others silently concatenate. Adding Gemini context caching later doesn't require changing callers.

### Model pickers (settings)

The Azure settings' Default model, GPT model, Embedding model and deployment-name fields are dropdowns built from `MODEL_CATALOG` (`getAzureModelPresets`; entries flagged `superseded` are hidden) plus the saved value as a passthrough and a "Custom deployment name…" free-text escape — deployment names are tenant-chosen, so a free-text path must always remain. The azure-claude Default model writes `cloudModel` (what the runtime actually sends) as well as `taskModels.*`; `taskModels` alone is not read by chat. Tenant codenames (e.g. `gpt-5.6-terra`) never become presets or defaults.

**Option capability table and fidelity (llm-option-fidelity, Cluster A).** `src/services/llm/optionCapabilities.ts` is the one table of which per-call options a provider honours (`modelOverride`: `per-call` / `service-config` (Bedrock) / `deployment` (azure-openai) / `none` (local); unknown provider fails closed). `CloudLLMService.summarizeText` returns an optional `fidelity` (`requestedModel` vs `reportedModel` never merged, `routing`, `dropped`, `adjusted`); `reportedModel` is read from a top-level string `model` in the response body. Gemini now honours `modelOverride` and clamps `max_tokens` to `getModelOutputLimit`. Streaming, local and web-search parity are Cluster B.

## Which AI can do which job

`src/services/aiJobs.ts` is the one list: eleven jobs (text, pictures, PDF, recordings, who is speaking, YouTube, search, read aloud, podcast,
web research, pictures in PDFs), per job the ways to do it (company, the value the setting stores, what it needs), the Azure part, the names of
companies, and one line of text per answer (`t.aiJobs`). It holds data and pure functions, no key and no plugin.

- `readAiFacts(plugin)` (`src/services/aiJobFacts.ts`) asks the real key routes once and keeps only yes and no. When a look-up fails it returns
  `ai-facts-unreadable`: a failed look-up does not mean that a key is missing.
- `answerJob(job, facts)` then answers without waiting: `now` (what would do it as things are set), `ready` (every way that has what it needs),
  `add` (every other allowed way) and `azure` (how far Azure can do it, and what is missing). It says what is filled in, never that it worked.
- The features keep their own routes and read their companies here. The guard for sound (`audioProviderPolicy`) and `AZURE_CAPABILITIES` stay
  separate: the list asks them. With strict sound no outside company is named for sound.
- **To add a company or a job**: the entry in `WAYS`, the route of the feature, and a case in `tests/aiJobsContract.test.ts`, which runs the
  routes with fake keys in about 20,000 situations and compares. Pictures and documents per adapter are in `PROVIDER_READS`.

## The main AI: check and store

- **One meaning per failure** (`src/services/aiFailure.ts`): `aiFailureOf(status, body)` gives one kind (key refused, no access, no credit, model unknown, not there, busy, no connection, no answer), each a guidance code. `testConnection` and a failed summary carry it as `failure`, so a screen never reads English error texts. `testConnection` is one request, without retries, and can be stopped.
- **`src/services/mainAi.ts` is the only place that changes the main AI.** A candidate (company, key, the settings that differ) never changes; `checkMainAi` asks it without storing anything, and `useMainAi` stores exactly the one that answered: key, settings, save, and all of it back when a part fails (`ai-setup-unfinished` when that fails too).
- A `latest-*` name that the company no longer knows is looked up once in its list, and the name that answered is stored. A name that a person or IT gave is never replaced.
- Azure: one address gives the surfaces to try, all of the same resource; only the surface that answered is stored, and the address of another resource is cleared, because the key is not its own. A host that is not Azure is refused before anything is sent.
- Tests: `aiFailure`, `mainAi`, `firstTimeModal`, `firstSummary`.

## Your AI: what worked, the check and choosing a way

The settings section "Your AI" (`src/ui/settings/YourAiSection.ts`) has one line per job of a feature that is on. A job is not set up (with what it needs), worked, or did not work (with what to do). There is no "not tested": when the page is open, what is set up and has no result on this device is tested once by itself. A test that said nothing about the job (busy, no connection, stopped, the test itself refused) says that in words with "Test again"; that is kept on the device too, so it is not sent again without a click.

- **What was heard** (`aiHeard.ts`): a service tells `heard(use, failure)` with exactly what its request was made with (job, company, address, model or voice, key). Kept per device under a hash of all of that, never in the settings, so another key or model has no result by itself and is tested anew. Only a refusal, missing access, credit, model or address takes a success away; a busy or lost connection does not. A job is told only by its own route.
- **The check** (`aiCheck.ts`): `askOf(plugin, job)` says who would do the job and how to ask; equal requests go out once, two at a time. Each job goes through its own route with fixed content that ships with the plugin (`aiTestContent.ts`: a picture and a PDF of one word, a public video, one search, a second of silence); an answer without that word is "did not work". No test reads the vault, repeats a request (only the search is asked once more without its site when the site is what was refused), or tells `heard` by itself (the option `test`). `aiJobsContract.test.ts` compares `askOf` with the real route in every situation, so **a new way needs its `askOf` too**.
- **What a refusal means.** A test request that the company does not take (400) says nothing about the key; a video that is gone is told apart by one "ping" with the same key; an error inside a good reply of the Claude search counts as a failure. The picture test of Azure is `probeAzureCohereV4Image`, and `keep` stores it where `selectVisualBackend` reads it, only while the settings still name the same thing.
- **After a change** (`aiRetest.ts`): while the settings or the set-up window are open, it compares what every job uses (`askOf(...).use`) with before and tests what is different, or what uses a key that was just entered. No field asks for it. It waits while somebody types, because half an address would get the key. `first()` is the other half: the page "Your AI" (not the pages of the places, not the start of Obsidian) lets it test what has neither a result nor a test without an answer. Closing the settings does not stop it. The result of a change stands under the row that was changed (`aiResults.ts`) and in "Your AI".
- **An address that is missing in Azure**: the check asks the same resource at its other address with the same key and offers what answered. Never through a gateway, never stored by itself.
- **Choosing** (`aiChoice.ts`): `prepareWay` asks and stores nothing; `applyWay` stores exactly that proposal through `storeTogether` (`mainAi.ts`: one queue, all or nothing, refused with `ai-settings-changed` when the settings moved on). One key per company in one place; an outside company for a part of Azure only on the person's click.
- **What to do** (`aiAdvice.ts`, pure): the ways per line, best first, the request for IT (no address, key or name in it) and "Help me choose" of the first-time window.
- Tests: `aiHeard`, `aiCheck`, `aiRetest`, `aiResults`, `aiChoice`, `aiAdvice`, `yourAi`; `tests/helpers/aiServer.ts` answers for every company, and only with the word when the content is really in the request.

## Which company a key belongs to

- The search key can be a key of any search company. `labelSearchKey` (`apiKeyHelpers.ts`) stores its company beside it on the device (`EMBEDDING_COMPANY`, with a hash of the key, so a key that an older version writes later counts as unlabelled). It runs at load, when the key is typed and when the keys move out of the settings. `getEmbeddingApiKey` uses the key only for that company; the key is never deleted, so going back works.
- The keys for recordings (OpenAI or Groq) and for PDFs (Claude or Gemini) carry their company the same way (`labelKeys`, `labelTypedKey`, `SHARED_BOX`) and are handed out only to it.
- `companyByShape` (`keyCompany.ts`) reads the beginning of a key. It is a hint that only keeps a key back from another company.
- The order for search (`getEmbeddingApiKey`, secret storage first, then the settings): the search key, a key of the search company, then the main key only when the main AI is that same company. Never one company's key for another; without a key nothing is sent.
- **`cloudApiKey` is never an Azure key.** With Azure as the main AI its field is not shown, so a key in there is a personal one: `resolvePlainTextKey`, `resolveApiKey` and the move to secret storage leave it alone.
- Test: `embeddingKeyCompany`.
