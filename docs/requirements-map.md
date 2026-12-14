# Requirements Map — ai-organiser

_Generated from `.requirements/ledger.json` — 367 requirement(s) across 16 file(s). Do not hand-edit; regenerate with `node scripts/.claude-skills/requirements.mjs render`._

## At a glance

```mermaid
pie title Active invariants by kind
  "security" : 12
  "safety" : 10
  "correctness" : 24
  "behavioural" : 16
  "persistence" : 13
```

| Status | Count |
|---|---|
| 🟢 active — enforced by /audit-code | 75 |
| 🟡 needs-review — awaiting your call | 26 |
| ⚪ inferred-only — refine backlog | 266 |

## 🟡 Needs review (26)

| Gap | Assertion | Files |
|---|---|---|
| contradictory | Azure-first mode changes UI presentation but does not route requests. | src/core/settings.ts |
| observed-but-unintended | Vault migration excludes paths starting with any excludedFolders entry; folder migration does not apply that exclusion filter. | src/services/migrationService.ts |
| observed-but-unintended | Errors caught inside migrateNote return false and are counted as skipped, not errors, by batch migration. | src/services/migrationService.ts |
| contradictory | Azure migration changes a non-Azure provider to 'azure-claude' and clears cloudEndpoint when azureFirstMode is true. | src/core/settings.ts |
| observed-but-unintended | Enhancement decisions default to an empty array when absent or non-array, without validating array elements. | src/services/audioNarration/llmEnhancerProvider.ts |
| observed-but-unintended | Vault migration excludes every file whose path starts with any configured excludedFolders entry. | src/services/migrationService.ts |
| contradictory | Azure-first migration switches non-Azure providers to azure-claude, clears cloudEndpoint, and selects taskModels.chat or the Azure default Claude model. | src/core/settings.ts |
| observed-but-unintended | Exceptions caught by migrateNote return false and are counted as skipped rather than errors by migrateFiles. | src/services/migrationService.ts |
| observed-but-unintended | Plaintext resolution tries primaryKey, providerKey, then mainCloudKey, even when useMainKeyFallback is false; exhaustion returns null. | src/services/secretStorageService.ts |
| observed-but-unintended | configFilesExist checks only whether taxonomy.md resolves to a non-null vault entry, not whether every configuration file exists. | src/services/configurationService.ts |
| observed-but-unintended | Non-adaptive Bedrock requests clamp their budget before applying default-thinking parameters, which can raise it to 4096. | src/services/adapters/bedrockAdapter.ts |
| observed-but-unintended | Cached Haiku model resolutions are reused for API keys sharing the same first 16 characters. | src/services/audioNarration/llmEnhancerProvider.ts |
| observed-but-unintended | Haiku model-cache entries are keyed by the first 16 API-key characters and reused without discovery on cache hits. | src/services/audioNarration/llmEnhancerProvider.ts |
| observed-but-unintended | Individual key write failures do not prevent migration from marking secretStorageMigrated true, saving settings, and returning migrated:true. | src/services/secretStorageService.ts |
| observed-but-unintended | Plaintext fallback prioritizes primaryKey, providerKey, then mainCloudKey, even when useMainKeyFallback is false. | src/services/secretStorageService.ts |
| contradictory | Azure-first mode changes provider UI presentation without changing request routing. | src/core/settings.ts |
| observed-but-unintended | Numeric Retry-After values become milliseconds clamped to zero; HTTP-date values yield no retry delay. | src/services/audioNarration/llmEnhancerProvider.ts |
| observed-but-unintended | Migration returns migrated:true after saving even with failed entries; an outer failure returns migrated:false with accumulated entries and no rollback. | src/services/secretStorageService.ts |
| observed-but-unintended | removeSecret clears a secret by writing an empty string and resolves even when storage is unavailable or clearing fails. | src/services/secretStorageService.ts |
| observed-but-unintended | Migration attempts a versioned backup before replacing unmarked persona files, but backup creation failure does not prevent replacement. | src/services/configurationService.ts |
| observed-but-unintended | removeSecret clears secrets by writing an empty string and resolves despite unavailable storage or write failures. | src/services/secretStorageService.ts |
| observed-but-unintended | Individual migration write failures do not prevent later attempts, setting secretStorageMigrated:true, or saving settings. | src/services/secretStorageService.ts |
| observed-but-unintended | Migration attempts a .v<oldVersion>-defaults.md backup for files lacking the old marker, preserves existing backups, and overwrites even if backup creation fails. | src/services/configurationService.ts |
| contradictory | Local ONNX consent migration grants consent only when consent is undefined and the stored embedding provider is 'local-onnx'. | src/core/settings.ts |
| contradictory | Local ONNX embedding fallback requires explicit opt-in after a risk disclosure. | src/core/settings.ts |
| contradictory | Local ONNX consent is grandfathered only when consent is undefined and the saved provider is local-onnx; explicit false is preserved. | src/core/settings.ts |

## 🟢 Active invariants — by kind

### security (12)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-security-03a754a9` | Default Azure API credentials, AI endpoints, OpenAI endpoints, and Speech endpoints are empty. | src/core/settings.ts |
| `REQ-security-1410a870` | OpenAI gpt-audio transcription configuration is returned only when its call-time policy gate allows it and a direct OpenAI key resolves. | src/services/apiKeyHelpers.ts |
| `REQ-security-23d902ac` | Exclusion validation flags non-array values other than strings, null, or undefined, and arrays containing non-string entries. | src/core/settings.ts |
| `REQ-security-254244c3` | Closing an include scope preserves already-closed entries and prefixes other entries with the unmatchable folder; an empty scope becomes the sentinel. | src/core/settings.ts |
| `REQ-security-36b56ad0` | Bedrock headers use bearer API-key authentication and JSON request and response media types. | src/services/adapters/bedrockAdapter.ts |
| `REQ-security-58011bf4` | The default settings disable semantic search, local ONNX embeddings, attachment-text indexing, and visual synthesis images. | src/core/settings.ts |
| `REQ-security-5de2a11a` | Both enhancement providers return a non-retryable no-api-key outcome without making HTTP requests when the API key is empty. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-security-62a0918a` | In Azure mode, Claude web-search key resolution ignores dedicated Anthropic keys and returns an Azure key only for azure capability mode. | src/services/apiKeyHelpers.ts |
| `REQ-security-96158ef5` | Migration clears each plaintext key only after its secret write succeeds; failed writes retain the key and record success:false. | src/services/secretStorageService.ts |
| `REQ-security-a86354b8` | Azure transcription returns null for unavailable capability resolution and enters direct-provider fallback only after an explicit BYO result. | src/services/apiKeyHelpers.ts |
| `REQ-security-cac90e56` | External document extraction rejects URLs not starting with https:// before making a network request. | src/services/documentExtractionService.ts |
| `REQ-security-d8a049f7` | Deepgram key resolution disables provider and main-key fallback and accepts only its dedicated secret or dedicated plaintext setting. | src/services/apiKeyHelpers.ts |

### safety (10)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-safety-02a12fa9` | Claude imports refuse files exceeding claudeImportMaxKB rather than truncating them. | src/core/settings.ts |
| `REQ-safety-25b8bfb9` | A pre-aborted caller signal prevents callWithTimeout from issuing HTTP and returns a non-retryable aborted outcome. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-safety-363edcb2` | Numeric conversion accepts only strings and numbers, returning NaN for other types without invoking their conversion methods. | src/core/settings.ts |
| `REQ-safety-3f5ab148` | Parsed multi-chunk map summaries are capped at 3500 characters before reduction. | src/services/chunkingOrchestrator.ts |
| `REQ-safety-52d9df87` | Uncached Haiku discovery schedules cancellation after 10 seconds and falls back to latest-haiku on discovery failure. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-safety-6734025f` | Automatic and bulk cleanup pause when the stored protected folder list cannot be read at all. | src/core/settings.ts |
| `REQ-safety-76e50cb5` | Automatic capture runs never start before the first confirmed manual run. | src/core/settings.ts |
| `REQ-safety-988f3f5a` | The plugin never modifies, renames, trashes, or creates files inside protected folders. | src/core/settings.ts |
| `REQ-safety-c26e9865` | Multimodal requests reject images for text-only adapters and documents for text-only or image-only adapters before formatting or sending. | src/services/cloudService.ts |
| `REQ-safety-c4384b12` | Hierarchical reduction performs at most five intermediate layers before attempting final reduction. | src/services/chunkingOrchestrator.ts |

### correctness (24)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-correctness-0bf305c7` | Claude long-context pricing applies to the whole call only when input tokens strictly exceed the configured threshold. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-11502802` | The presentation export engine setting permits only structured-ir. | src/core/settings.ts |
| `REQ-correctness-13261e2e` | Claude adaptive thinking is supported only for parsed Opus and Sonnet versions at least 4.6; Haiku is excluded. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-202b47a8` | Base tag analysis rejects whitespace-only content and empty prompts before sending a request. | src/services/baseService.ts |
| `REQ-correctness-22de8629` | The effective output root normalizes backslashes and boundary slashes, falling back to the normalized plugin folder when empty. | src/core/settings.ts |
| `REQ-correctness-3b43ff0b` | When both slots select one index and multiple tags exist, semantic scanning keeps the theme index and assigns discipline another index. | src/services/taxonomyGuardrailService.ts |
| `REQ-correctness-41c200e3` | Base request formatting omits temperature for recognized Claude models and uses temperature 0.3 otherwise. | src/services/baseService.ts |
| `REQ-correctness-4785323d` | Built-in Claude summarization clamps its output budget using the resolved capability model's output limit. | src/services/cloudService.ts |
| `REQ-correctness-4ddf4c69` | Plugin path resolution accepts legacy plugin-prefixed paths and collapses repeated leading plugin-folder prefixes. | src/core/settings.ts |
| `REQ-correctness-4e151225` | Summarization fidelity keeps the requested model separate from the provider-reported model and records dropped or adjusted options. | src/services/cloudService.ts |
| `REQ-correctness-670e3054` | Changing the visual embedding dimension requires rebuilding the visual index. | src/core/settings.ts |
| `REQ-correctness-743bd035` | Bedrock tag parsing requires at least one tag array, treats the other as empty, and retains only trimmed nonempty strings. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-7a76d3af` | For nonnegative integer maxTags, base parseResponse limits each returned tag list independently to maxTags. | src/services/baseService.ts |
| `REQ-correctness-8f865a8b` | Discipline appends deduplicate against loaded taxonomy and within the batch using lowercase names with whitespace and underscores replaced by hyphens. | src/services/configurationService.ts |
| `REQ-correctness-97615be5` | Bedrock request bodies use anthropic_version bedrock-2023-05-31 and one user message, without model or sampling fields. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-9db1b029` | The built-in OpenAI-compatible summarize builder omits temperature for reasoning models and Claude model IDs. | src/services/cloudService.ts |
| `REQ-correctness-9dce8277` | Haiku discovery ranks parseable Haiku IDs by descending major version, minor version, then lexicographic ID. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-correctness-bd5ced81` | Changing the configuration folder invalidates cached configuration. | src/services/configurationService.ts |
| `REQ-correctness-c381bc50` | Bedrock response text joins nonempty string text blocks with blank lines and ignores thinking blocks. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-c4acc6a1` | normalize lowercases tags, converts whitespace and underscores to hyphens, collapses repeated hyphens, and removes boundary hyphens. | src/services/taxonomyGuardrailService.ts |
| `REQ-correctness-cc86112b` | Output path resolution replaces one legacy plugin-folder prefix with the effective output root when the roots differ. | src/core/settings.ts |
| `REQ-correctness-d269cbe1` | Chunking uses assessment.qualityChunkChars and defaults overlap to 1000 characters only when overlapChars is nullish. | src/services/chunkingOrchestrator.ts |
| `REQ-correctness-e46c0d7b` | Bedrock invocation URLs encode the configured model ID, and summarize model overrides do not change that identity. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-fd3a56c0` | Persona prompts retain content between the section's first and last fence lines, including inner code blocks. | src/services/configurationService.ts |

### behavioural (16)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-03b5dcd7` | postWithRetry makes at most three attempts and retries HTTP responses only for statuses 429, 502, 503, 504, and 529. | src/services/cloudService.ts |
| `REQ-behavioural-337305d5` | A single chunk skips reduction and uses reduceOptions when non-nullish, otherwise mapOptions. | src/services/chunkingOrchestrator.ts |
| `REQ-behavioural-4c380fef` | Migration skips empty keys and unmapped providers without recording migration entries for them. | src/services/secretStorageService.ts |
| `REQ-behavioural-5f4e4b78` | PDF extraction uses multimodal processing only when PDF configuration exists and textOnly is false. | src/services/contentExtractionService.ts |
| `REQ-behavioural-6b50aa63` | Successful map responses supply their parsed continuation context to the next chunk's prompt builder. | src/services/chunkingOrchestrator.ts |
| `REQ-behavioural-7330462c` | Absent, null, empty-array, and blank-string restrictive folder values return an empty list. | src/core/settings.ts |
| `REQ-behavioural-8854e4e9` | Multimodal PDF extraction falls back to text extraction on missing PDF data, unsuccessful responses, empty responses, or exceptions. | src/services/contentExtractionService.ts |
| `REQ-behavioural-8bbd1c2c` | Intermediate layers batch at HIERARCHICAL_CHUNK_THRESHOLD and pass singleton batches through without an LLM call. | src/services/chunkingOrchestrator.ts |
| `REQ-behavioural-a2759c69` | getSecret returns null when SecretStorage is unavailable, a read fails, or the stored value is falsy. | src/services/secretStorageService.ts |
| `REQ-behavioural-aa26f6b3` | Claude adaptive thinking requires model support and either adaptive service mode or enableThinking; disableThinking prevents adaptive thinking. | src/services/cloudService.ts |
| `REQ-behavioural-be755cd3` | GenerateNew analysis ignores candidates, PredefinedTags requires candidates, and Hybrid without candidates builds a GenerateNew prompt. | src/services/baseService.ts |
| `REQ-behavioural-c18d4d22` | Specialist latest-model resolution uses nonempty live pools instead of static pools and preserves unresolved sentinels. | src/services/adapters/modelCapabilities.ts |
| `REQ-behavioural-d07a10d6` | Unknown or omitted persona IDs fall back to the default; writing prompts use persona tags, while summary and minutes prompts return raw prompt text. | src/services/configurationService.ts |
| `REQ-behavioural-d22bfa39` | An unresolved configured latest-* model produces a warning but is still passed to the adapter. | src/services/cloudService.ts |
| `REQ-behavioural-e253e567` | Gemini enhancement requests target the gemini-flash-latest alias rather than a versioned model. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-behavioural-e8b1ab39` | Empty or whitespace-only input returns ok=true and an empty summary without calling the LLM. | src/services/chunkingOrchestrator.ts |

### persistence (13)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-persistence-09c6f40a` | NotebookLM legacy inclusion settings are copied and deleted only when their replacement keys are absent. | src/core/settings.ts |
| `REQ-persistence-0c4a4630` | With status selected, migration preserves non-null user status values and status on notes owning AIO_ROLE_KEY, even when overwriteExisting is true. | src/services/migrationService.ts |
| `REQ-persistence-2166b62f` | Filing restoration accepts only trash or move with a nonblank string folder, and retains outcomes only as done or skipped. | src/core/settings.ts |
| `REQ-persistence-297b34c8` | Migration writes the main cloud key before provider-specific keys, allowing a later provider key to overwrite the same secret. | src/services/secretStorageService.ts |
| `REQ-persistence-2dab47b6` | Successful discipline appends use one file modification, invalidate configuration cache, and return the number of novel entries. | src/services/configurationService.ts |
| `REQ-persistence-394d24ef` | Upkeep migration discards the entire saved run if any outcome has an unrecognized task or status. | src/core/settings.ts |
| `REQ-persistence-7b23e1e6` | Invalid sweep approvals are preserved verbatim in quarantine, newest last, without trimming. | src/core/settings.ts |
| `REQ-persistence-a7aa83d6` | Invalid workspace live approvals with readable destinations and string anchor IDs generate revocation records before workspace normalization. | src/core/settings.ts |
| `REQ-persistence-a9e32214` | Azure visual image probe results with needs-retry status are never persisted. | src/core/settings.ts |
| `REQ-persistence-c9d14d56` | The stored presentation rail width retains the user's raw preference and is clamped only when applied. | src/core/settings.ts |
| `REQ-persistence-ce320830` | The automatic capture cutoff captureSince is set once and never moved. | src/core/settings.ts |
| `REQ-persistence-e2612ce7` | With aio-status selected, migration writes AI status to aio-status and does not include status in its metadata update. | src/services/migrationService.ts |
| `REQ-persistence-e9a87e9f` | The thinking migration changes adaptive to standard only when thinkingDefaultOffV1 is not true, then sets that guard to true. | src/core/settings.ts |

## By file

| File | 🟢 | 🟡 | ⚪ |
|---|--:|--:|--:|
| `src/core/settings.ts` | 24 | 7 | 57 |
| `src/services/adapters/baseAdapter.ts` | 0 | 0 | 7 |
| `src/services/adapters/bedrockAdapter.ts` | 5 | 1 | 8 |
| `src/services/adapters/modelCapabilities.ts` | 3 | 0 | 8 |
| `src/services/adapters/providerRegistry.ts` | 0 | 0 | 4 |
| `src/services/apiKeyHelpers.ts` | 4 | 0 | 8 |
| `src/services/audioNarration/llmEnhancerProvider.ts` | 5 | 4 | 13 |
| `src/services/baseService.ts` | 4 | 0 | 10 |
| `src/services/chunkingOrchestrator.ts` | 7 | 0 | 32 |
| `src/services/cloudService.ts` | 7 | 0 | 37 |
| `src/services/configurationService.ts` | 5 | 3 | 25 |
| `src/services/contentExtractionService.ts` | 2 | 0 | 15 |
| `src/services/documentExtractionService.ts` | 1 | 0 | 6 |
| `src/services/migrationService.ts` | 2 | 4 | 4 |
| `src/services/secretStorageService.ts` | 4 | 7 | 12 |
| `src/services/taxonomyGuardrailService.ts` | 2 | 0 | 22 |
