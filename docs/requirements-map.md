# Requirements Map — ai-organiser

_Generated from `.requirements/ledger.json` — 530 requirement(s) across 16 file(s). Do not hand-edit; regenerate with `node scripts/.claude-skills/requirements.mjs render`._

## At a glance

```mermaid
pie title Active invariants by kind
  "security" : 33
  "safety" : 50
  "correctness" : 84
  "behavioural" : 70
  "persistence" : 43
```

| Status | Count |
|---|---|
| 🟢 active — enforced by /audit-code | 280 |
| 🟡 needs-review — awaiting your call | 9 |
| ⚪ inferred-only — refine backlog | 241 |

## 🟡 Needs review (9)

| Gap | Assertion | Files |
|---|---|---|
| observed-but-unintended | Plaintext key migration marks migration complete and saves settings even when individual key writes failed. | src/services/secretStorageService.ts |
| observed-but-unintended | Vault migration excludes files whose paths start with any configured excluded folder string. | src/services/migrationService.ts |
| observed-but-unintended | A failed backup creation does not prevent persona migration from attempting to replace the original file. | src/services/configurationService.ts |
| observed-but-unintended | Haiku discovery caches resolved model IDs by the first 16 characters of the API key. | src/services/audioNarration/llmEnhancerProvider.ts |
| observed-but-unintended | An unresolved configured latest- model is logged as a warning and passed to the adapter unchanged. | src/services/cloudService.ts |
| observed-but-unintended | Disabling main-key fallback skips the main-provider secret lookup but does not skip an explicitly supplied plaintext main-cloud key. | src/services/secretStorageService.ts |
| observed-but-unintended | Batch migration counts a false migrateNote result as skipped, including failures normalized to false. | src/services/migrationService.ts |
| observed-but-unintended | Additive Azure RPM seeds do not overwrite existing normalized deployment entries and do not populate an empty map. | src/core/settings.ts |
| observed-but-unintended | Azure streaming holds its deployment lease for request admission, not for consumption of the stream body. | src/services/cloudService.ts |

## 🟢 Active invariants — by kind

### security (33)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-5462298c` | API key resolution tries the primary secret, provider secret, optional main-provider secret, and then plaintext fallbacks in that order. | src/services/secretStorageService.ts |
| `REQ-safety-15e682de` | Settings migration resets malformed Plaud automatic processing and consent values to false and null respectively. | src/core/settings.ts |
| `REQ-security-03a754a9` | Azure API keys and Azure AI, OpenAI and Speech endpoints are empty in the default settings. | src/core/settings.ts |
| `REQ-security-053e0a6f` | Agent index output excludes frontmatter keys that the user has not named for export. | src/core/settings.ts |
| `REQ-security-065498d4` | In Azure mode, Claude web-search key resolution returns the Foundry key only for Azure capability mode and otherwise returns null. | src/services/apiKeyHelpers.ts |
| `REQ-security-090822d2` | In Azure mode, an unavailable transcription capability returns null rather than falling back to a direct provider. | src/services/apiKeyHelpers.ts |
| `REQ-security-132e6f9a` | Protected-folder migration preserves a nonblank lone string as one folder entry. | src/core/settings.ts |
| `REQ-security-1410a870` | GPT audio transcription is selected only when the call-time audio provider policy allows it and an OpenAI key resolves. | src/services/apiKeyHelpers.ts |
| `REQ-security-1766c92f` | Cohere visual key resolution uses the dedicated visual secret without a main-key or plaintext fallback. | src/services/apiKeyHelpers.ts |
| `REQ-security-1e1ad1b6` | Local ONNX consent migration enables consent only when the consent field is undefined and the saved provider is local-onnx. | src/core/settings.ts |
| `REQ-security-23d902ac` | An exclusion value is unreadable if it is a non-null, non-string, non-array value or an array containing a non-string. | src/core/settings.ts |
| `REQ-security-2808f16e` | Meeting transcript import requires automatic processing and its consent. | src/core/settings.ts |
| `REQ-security-29a9ba00` | A restrictive folder list with a requested but wholly unusable restriction resolves to the unmatchable scope folder, not an empty list. | src/core/settings.ts |
| `REQ-security-5fa7fe2f` | Azure Speech required mode refuses non-Speech audio surfaces rather than silently falling back. | src/core/settings.ts |
| `REQ-security-60c82235` | The Gemini enhancer consults the YouTube key chain only when its own key lookup fails and YouTube key reuse is enabled. | src/services/apiKeyHelpers.ts |
| `REQ-security-6118e237` | An empty AI sharing allow-list permits sharing no folders with an AI app. | src/core/settings.ts |
| `REQ-security-62134ff6` | The registry's public default endpoints for Azure Claude and Azure OpenAI are empty strings. | src/services/adapters/providerRegistry.ts |
| `REQ-security-63beba74` | Bedrock requests authenticate using the configured API key as a bearer token. | src/services/adapters/bedrockAdapter.ts |
| `REQ-security-68498393` | Closing an include scope prefixes each open entry with the unmatchable scope folder and leaves already closed entries unchanged. | src/core/settings.ts |
| `REQ-security-6cb52921` | Live workspace status is never consulted as evidence of consent. | src/core/settings.ts |
| `REQ-security-791cab94` | Azure Speech glossary terms are sent only with the MAI transcription model. | src/core/settings.ts |
| `REQ-security-79df82c2` | An unreadable agent-index exclusion causes migration to close the include scope rather than leave the exclusion unenforced. | src/core/settings.ts |
| `REQ-security-a6015eb3` | Claude cache minimum and price lookups do not treat inherited object properties as documented legacy model IDs. | src/services/adapters/modelCapabilities.ts |
| `REQ-security-aba750d4` | Gemini enhancement sends its API key in the x-goog-api-key header rather than in the request URL. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-security-b51642f9` | Local ONNX embeddings require explicit opt-in because of the documented dependency risk. | src/core/settings.ts |
| `REQ-security-b62259f4` | Closing an empty include scope returns the unmatchable scope folder rather than an unrestricted empty list. | src/core/settings.ts |
| `REQ-security-b647eb8d` | Protected-list unreadability remains true across migration once set, and is set when a damaged list has no readable entries. | src/core/settings.ts |
| `REQ-security-b73a3b15` | YouTube Gemini key resolution returns null when Azure mode explicitly disables the YouTube capability. | src/services/apiKeyHelpers.ts |
| `REQ-security-cac90e56` | External document extraction rejects URLs that do not start with the literal prefix https:// before making a request. | src/services/documentExtractionService.ts |
| `REQ-security-cff1b4d9` | The agent index does not include names of folders excluded from the index. | src/core/settings.ts |
| `REQ-security-ee973e7a` | Bedrock configuration validation requires a nonempty API key and an Anthropic Claude model identity. | src/services/adapters/bedrockAdapter.ts |
| `REQ-security-f24fb064` | YouTube key resolution permits main-cloud-key fallback only when the main cloud provider is Gemini. | src/services/apiKeyHelpers.ts |
| `REQ-security-fdd8128a` | Capture attachments larger than the configured limit are skipped without upload. | src/core/settings.ts |

### safety (50)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-18d6c832` | Tag analysis truncates content longer than the service's maximum length and appends an ellipsis before building the prompt. | src/services/baseService.ts |
| `REQ-behavioural-e4166d12` | Internal-link text extraction rejects files whose extension is not md. | src/services/contentExtractionService.ts |
| `REQ-correctness-4785323d` | Claude summary output budgets are capped at the capability model's output limit. | src/services/cloudService.ts |
| `REQ-correctness-f06d651a` | A failed multi-chunk map call records its zero-based chunk index, clears continuation context and continues with later chunks. | src/services/chunkingOrchestrator.ts |
| `REQ-safety-00ade190` | Multimodal requests containing images fail before sending when the adapter is text-only. | src/services/cloudService.ts |
| `REQ-safety-0157b8d2` | Reviewed edits are enabled in the default settings. | src/core/settings.ts |
| `REQ-safety-02a12fa9` | Claude import refuses files larger than its configured size limit rather than truncating them. | src/core/settings.ts |
| `REQ-safety-07039aba` | Unknown audio diarisation providers migrate to none, transcription providers to openai and narration providers to gemini. | src/core/settings.ts |
| `REQ-safety-1954206a` | Claude import reads from its source folder without writing to it. | src/core/settings.ts |
| `REQ-safety-2196d6da` | Newsletter migration clamps catch-up lookback to 1–14 days and maximum duration to 5–20 minutes. | src/core/settings.ts |
| `REQ-safety-2a3a9f66` | Multimodal requests containing documents fail before sending when the adapter is text-only or image-only. | src/services/cloudService.ts |
| `REQ-safety-2e64d039` | Summarize retry backoff is cancellable using the caller's abort signal. | src/services/cloudService.ts |
| `REQ-safety-305b9400` | Picker migration removes a pending resume intent that the current build cannot validate. | src/core/settings.ts |
| `REQ-safety-363edcb2` | toNumberSafe returns NaN for values other than strings and numbers without coercing objects. | src/core/settings.ts |
| `REQ-safety-3b6ad0d8` | When attachment indexing or its cap is stored, migration clamps finite caps to 1000–1000000 and replaces nonfinite caps with the default. | src/core/settings.ts |
| `REQ-safety-3f5ab148` | Multi-chunk map summaries are capped at 3500 characters before reduction. | src/services/chunkingOrchestrator.ts |
| `REQ-safety-420a65a1` | An intermediate merge failure or exception preserves the original batch inputs for subsequent reduction. | src/services/chunkingOrchestrator.ts |
| `REQ-safety-52d9df87` | Haiku discovery aborts its request after 10 seconds and falls back to latest-haiku on discovery failure. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-safety-5c37f1a9` | A nonblank scalar string in a sweep folder or exclusion list migrates to a one-entry trimmed list. | src/core/settings.ts |
| `REQ-safety-64bad1aa` | Agent connector write-back confirmation defaults to enabled unless its stored value is exactly false. | src/core/settings.ts |
| `REQ-safety-6734025f` | Automatic and bulk cleanup pauses when the stored protected-folder list cannot be read. | src/core/settings.ts |
| `REQ-safety-6d3557fb` | Azure text requests fail without further retry when a 429 is classified as exceeding the token-per-minute limit. | src/services/cloudService.ts |
| `REQ-safety-72c1c967` | Newsletter read modes not recognized by this build migrate to the default read mode. | src/core/settings.ts |
| `REQ-safety-73d9cd11` | Bedrock request output budgets are capped at the mapped Claude model's output limit. | src/services/adapters/bedrockAdapter.ts |
| `REQ-safety-76e50cb5` | Automatic capture runs do not start before the first confirmed manual run. | src/core/settings.ts |
| `REQ-safety-7a5befec` | Enhancement and Haiku discovery HTTP requests use the abortable request helper. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-safety-816dd2cf` | Scheduled Plaud checks require the integration to be enabled and its setup to have been verified. | src/core/settings.ts |
| `REQ-safety-8236d997` | The base adapter's direct request method rejects instead of issuing an HTTP request. | src/services/adapters/baseAdapter.ts |
| `REQ-safety-88b6262b` | Disposing a service aborts its registered active requests and clears their registered timers. | src/services/baseService.ts |
| `REQ-safety-89bf773b` | Office parser loading returns unavailable when the module fails to load or does not export a callable parseOffice. | src/services/documentExtractionService.ts |
| `REQ-safety-96979029` | Upkeep task flags are enabled only when their stored values are exactly true. | src/core/settings.ts |
| `REQ-safety-988f3f5a` | Protected folders are not modified, renamed, trashed, or used as creation destinations by the plugin. | src/core/settings.ts |
| `REQ-safety-a0467168` | Settings migration replaces an invalid presentation storyline gate with review. | src/core/settings.ts |
| `REQ-safety-a3adf26d` | Settings migration replaces an invalid Plaud import mode with transcript. | src/core/settings.ts |
| `REQ-safety-a3f18c62` | Bedrock configuration validation rejects a pasted InvokeModel endpoint naming a different model from the model setting. | src/services/adapters/bedrockAdapter.ts |
| `REQ-safety-ae644c66` | Attachment text indexing has a per-note cumulative character work cap. | src/core/settings.ts |
| `REQ-safety-ae82c6ed` | Enhancement requests use the context timeout when supplied and otherwise default to 90 seconds. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-safety-b39e0691` | Non-streaming summarize requests make at most three HTTP attempts. | src/services/cloudService.ts |
| `REQ-safety-bb8dd589` | The meeting inbox folder may not overlap an inbox folder. | src/core/settings.ts |
| `REQ-safety-be7f5d2c` | A numeric custom summarization timeout is clamped to 30–900 seconds before the mobile multiplier is applied. | src/services/baseService.ts |
| `REQ-safety-bf3643f3` | Newsletter catch-up audio cleanup preserves the episode note and transcript. | src/core/settings.ts |
| `REQ-safety-c1e1e9ab` | Upkeep proposal migration retains at most 200 items with a string kind. | src/core/settings.ts |
| `REQ-safety-c4384b12` | Hierarchical reduction performs at most five intermediate layers before the final reduction. | src/services/chunkingOrchestrator.ts |
| `REQ-safety-d0514be2` | Cloud inventory folder, file and deadline limits are clamped to 1–5000, 1–50000 and 1–30 respectively. | src/core/settings.ts |
| `REQ-safety-da6fcbfb` | The default Azure per-deployment RPM map assigns whisper a limit of 3. | src/core/settings.ts |
| `REQ-safety-daa5a82d` | The meeting inbox reads watched files without moving or deleting them. | src/core/settings.ts |
| `REQ-safety-db58ff6a` | Streaming summarize throws before fetching when the adapter does not support streaming. | src/services/cloudService.ts |
| `REQ-safety-dba33641` | Azure maximum concurrent requests and global RPM are clamped to 1–10 and 1–600 respectively. | src/core/settings.ts |
| `REQ-safety-ecbdb8e9` | Visual embedding has a hard cap on pages processed per attachment. | src/core/settings.ts |
| `REQ-safety-f125603a` | An unset or invalid Azure provider endpoint resolves to an empty string. | src/services/apiKeyHelpers.ts |

### correctness (84)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-77f0c866` | Azure OpenAI summary requests ignore per-call model overrides because routing uses the deployment URL. | src/services/cloudService.ts |
| `REQ-behavioural-aa26f6b3` | Claude adaptive thinking is enabled only when requested or configured, supported by the effective capability model, and not disabled per call. | src/services/cloudService.ts |
| `REQ-correctness-0a905ace` | Local and remote RTF extraction fail when parsed text is shorter than 10 characters or has at most 80% permitted printable characters. | src/services/documentExtractionService.ts |
| `REQ-correctness-0bf305c7` | Claude call cost uses the long-context rates for all input and output tokens only when input tokens exceed the configured threshold. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-0da7a808` | Numeric Retry-After headers are returned as nonnegative milliseconds in enhancer HTTP error metadata. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-correctness-10a12e89` | Claude thinking is classified as always on only for parsed Opus models at version 5.5 or later. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-10f2ca3e` | The provider registry supplies a default model and endpoint entry for every AdapterType. | src/services/adapters/providerRegistry.ts |
| `REQ-correctness-12b860e3` | A successful connection test requires a 2xx response whose body parses as a non-null object. | src/services/cloudService.ts |
| `REQ-correctness-13261e2e` | Claude adaptive thinking is enabled by the capability classifier for Opus and Sonnet at version 4.6 or newer, but not Haiku. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-13f01dc2` | Claude cache minimum and price lookups return undefined for undocumented model versions instead of inheriting another version's values. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-17a255da` | Bedrock response text joins nonempty string text blocks in order and ignores other block types. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-1ef7741c` | Successful extractions with nonempty base64 are classified as binary; other successful extractions are classified as text. | src/services/contentExtractionService.ts |
| `REQ-correctness-1f9bb6c9` | An internal note whose model-text conversion changes the raw content to whitespace-only text is reported as unreadable. | src/services/contentExtractionService.ts |
| `REQ-correctness-204e1ced` | Successful taxonomy validation places the resolved theme first and any resolved discipline next, followed by remaining tags in order. | src/services/taxonomyGuardrailService.ts |
| `REQ-correctness-21049b8d` | Binary item selection includes only successful extractions with nonempty base64 and MIME type. | src/services/contentExtractionService.ts |
| `REQ-correctness-22ec6436` | Tag analysis rejects whitespace-only content before sending a request. | src/services/baseService.ts |
| `REQ-correctness-23cb2f77` | The OpenAI-compatible SSE parser returns null for non-data lines, the DONE marker, and malformed JSON. | src/services/adapters/baseAdapter.ts |
| `REQ-correctness-24bd81f2` | Configuration paths are normalized and resolved within the currently configured folder. | src/services/configurationService.ts |
| `REQ-correctness-2aea6add` | Bedrock InvokeModel URLs use the URL-encoded configured model ID rather than a model embedded in the endpoint. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-2d1d536f` | A restrictive folder list retains trimmed nonblank string entries even when other array entries are unusable. | src/core/settings.ts |
| `REQ-correctness-2d911bc5` | Deprecated Gemini ID migration rewrites only its explicit model-ID mappings in youtubeGeminiModel and pdfModel. | src/core/settings.ts |
| `REQ-correctness-2f13fa7c` | Bedrock enables adaptive thinking only when requested and supported by the mapped Claude model. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-3fd0ddc8` | Azure deployment RPM overrides are not derived from tokens-per-minute quotas. | src/core/settings.ts |
| `REQ-correctness-41c200e3` | The default request body omits temperature for Claude model IDs and sets it to 0.3 for other IDs. | src/services/baseService.ts |
| `REQ-correctness-4e7d1be2` | An unresolved latest- per-call model override is dropped rather than sent literally. | src/services/cloudService.ts |
| `REQ-correctness-4f83907c` | A missing, non-file or unreadable taxonomy file yields the default taxonomy. | src/services/configurationService.ts |
| `REQ-correctness-4fdc3680` | Recognized Bedrock Claude IDs are converted to first-party Claude IDs by removing provider, region, and Bedrock version decorations. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-530634da` | For a split multi-chunk map prompt, an existing options stable prefix precedes the builder's stable prefix. | src/services/chunkingOrchestrator.ts |
| `REQ-correctness-5538106c` | Bounded integer settings treat blank strings, non-numeric types and non-finite conversions as missing and use their fallback. | src/core/settings.ts |
| `REQ-correctness-5c20b36e` | PDF byte extraction excludes parenthesized tokens of at most one character and exact matches for known PDF structural terms. | src/services/documentExtractionService.ts |
| `REQ-correctness-66e6dc83` | The default timezone is the runtime's resolved timezone, or UTC if it is empty or resolution throws. | src/core/settings.ts |
| `REQ-correctness-670e3054` | Changing the visual embedding dimension requires rebuilding the visual index. | src/core/settings.ts |
| `REQ-correctness-6d3df62e` | A truncated summarize response with no visible content returns a failure marked truncated. | src/services/cloudService.ts |
| `REQ-correctness-6ea8b910` | PredefinedTags analysis rejects an absent or empty candidate-tag list before sending a request. | src/services/baseService.ts |
| `REQ-correctness-73220081` | Enhancement output is accepted only when parsed JSON contains a string enhancedMarkdown field. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-correctness-74442393` | Taxonomy validation fails when the theme cannot be resolved to a taxonomy theme, even after any attempted repair. | src/services/taxonomyGuardrailService.ts |
| `REQ-correctness-7680caea` | OpenAI max-completion-token classification includes reasoning-parameter models and IDs beginning with gpt-4o. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-7a76d3af` | For nonnegative integer maxTags, tag analysis returns at most maxTags entries in each result array separately. | src/services/baseService.ts |
| `REQ-correctness-7c3c5be3` | processTagsFromResponse removes duplicate sanitized tags and drops empty sanitized tags. | src/services/baseService.ts |
| `REQ-correctness-7e28a1ec` | Gemini thinking support is classified true only for parsed Pro or Flash models at version 2.5 or newer. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-862afd8e` | Bedrock tag parsing treats a missing tag array as empty and drops nonstrings and blank trimmed strings. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-8da8e670` | A Bases template is accepted only when its parsed name and fenced content are nonempty. | src/services/configurationService.ts |
| `REQ-correctness-8f865a8b` | Discipline appends deduplicate against loaded discipline names and within the batch using lowercase names with whitespace and underscores replaced by hyphens. | src/services/configurationService.ts |
| `REQ-correctness-9265c587` | Bounded integer settings floor finite numeric inputs and clamp them to their configured limits. | src/core/settings.ts |
| `REQ-correctness-938cc2a6` | Visual embedding dimensions other than 256, 512, 1024, or 1536 are replaced with the default when the field is present. | src/core/settings.ts |
| `REQ-correctness-9d247ca9` | Azure Whisper retirement is reported from 2026-12-15T00:00:00Z onward and is not reported for non-Whisper deployments. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-9db1b029` | OpenAI-compatible summarize requests omit temperature for reasoning models and Claude model IDs. | src/services/cloudService.ts |
| `REQ-correctness-9dce8277` | Haiku discovery selects the parseable Haiku ID with the highest major version, then minor version, then descending ID. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-correctness-9e2b781e` | The base service trims the configured endpoint and model name when constructed. | src/services/baseService.ts |
| `REQ-correctness-9f26ffcb` | An unmapped provider returns null on key lookup and raises an error on key storage. | src/services/secretStorageService.ts |
| `REQ-correctness-9fa4186e` | A successful reduction after any map failure returns the partial summary with ok false and the map errors. | src/services/chunkingOrchestrator.ts |
| `REQ-correctness-a208373b` | A resolved per-call model override supplies both the request body model and the capability model. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-a58b38bb` | The effective output root uses the normalized plugin folder when the normalized output root is empty. | src/core/settings.ts |
| `REQ-correctness-b3441c7a` | OpenAI reasoning-parameter classification includes o-series prefixes and GPT major versions 5 or newer, except Azure's gpt-35 spelling. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-b516c4ba` | Tag sanitization trims surrounding whitespace and removes one leading hash after removing recognized malformed prefixes. | src/services/baseService.ts |
| `REQ-correctness-b60d97d6` | BaseAdapter response parsing requires a configured provider response path. | src/services/adapters/baseAdapter.ts |
| `REQ-correctness-b6a4b9dd` | Tag constraint enforcement removes empty normalized tags and retains only the first tag for each normalized value. | src/services/taxonomyGuardrailService.ts |
| `REQ-correctness-b7a11cca` | A non-streaming summarize response with visible content preserves the provider's truncation indication. | src/services/cloudService.ts |
| `REQ-correctness-b90ebbc2` | Azure Speech text-to-speech is unavailable until a voice is selected. | src/core/settings.ts |
| `REQ-correctness-b92397ef` | Creating default configuration files invalidates the configuration cache. | src/services/configurationService.ts |
| `REQ-correctness-ba234b56` | Bedrock tag response parsing fails when neither matchedTags nor newTags is an array. | src/services/adapters/bedrockAdapter.ts |
| `REQ-correctness-bc78ab42` | Azure summarize requests use the request body's model, when present, to select the pacing bucket. | src/services/cloudService.ts |
| `REQ-correctness-bd5ced81` | Changing the configuration folder invalidates the cached configuration. | src/services/configurationService.ts |
| `REQ-correctness-c221d5ff` | A taxonomy-matched tag resolves to the canonical name from the corresponding taxonomy. | src/services/taxonomyGuardrailService.ts |
| `REQ-correctness-c33c2aaf` | resolvePluginPath preserves a plugin-folder-prefixed legacy path without adding another root prefix. | src/core/settings.ts |
| `REQ-correctness-cc86112b` | Output path resolution replaces a legacy plugin-folder prefix with the effective output root when the roots differ. | src/core/settings.ts |
| `REQ-correctness-d31447dd` | Picker category migration remaps legacy category IDs and deduplicates resulting strings in first-seen order. | src/core/settings.ts |
| `REQ-correctness-e1004bc2` | Local document extraction rejects extensions outside the configured extractable extensions and PDF. | src/services/documentExtractionService.ts |
| `REQ-correctness-e1215a82` | Persona section headers inside backtick fences do not start new persona sections. | src/services/configurationService.ts |
| `REQ-correctness-e2d093fc` | Local PDF extraction returns failure when both office parsing and byte-level extraction yield no nonblank text. | src/services/documentExtractionService.ts |
| `REQ-correctness-e3d0cf17` | Streaming summarize uses the same request body builder as non-streaming summarize and adds stream: true. | src/services/cloudService.ts |
| `REQ-correctness-e6bc31cd` | Combined prompts include only successful, nonbinary extracted items with nonempty content. | src/services/contentExtractionService.ts |
| `REQ-correctness-e734b06c` | The effective output root trims whitespace, converts backslashes to slashes, and removes leading and trailing slashes. | src/core/settings.ts |
| `REQ-correctness-eac543e5` | A single-chunk LLM failure or exception returns a failed result with error chunkIndex 0. | src/services/chunkingOrchestrator.ts |
| `REQ-correctness-ed85307a` | External image responses with HTTP status 400 or higher fail extraction. | src/services/contentExtractionService.ts |
| `REQ-correctness-edb02429` | Tagging fails when the adapter extracts no content from a successful response. | src/services/cloudService.ts |
| `REQ-correctness-f6983fbe` | When aio-status is selected, a note counts as migrated if aio-status is truthy or status contains an AI processing mark. | src/services/migrationService.ts |
| `REQ-correctness-f84c8c2f` | Without a per-call override, a nonblank trimmed capability model governs capability checks while the configured model remains the body model. | src/services/adapters/modelCapabilities.ts |
| `REQ-correctness-f8e14738` | Static available model IDs exclude entries beginning with latest-. | src/services/cloudService.ts |
| `REQ-correctness-f9f369b1` | Enhancement cost is calculated from provider-reported token usage and pricing rather than model-claimed cost. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-correctness-faee7361` | Missing, non-file, unreadable, or unparseable Bases template files yield the built-in templates. | src/services/configurationService.ts |
| `REQ-correctness-fd3a56c0` | Persona prompt extraction preserves nested code fences between the section's first and last fence lines. | src/services/configurationService.ts |
| `REQ-persistence-1f14befc` | Capture migration floors a finite nonnegative captureSince value and replaces other values with zero. | src/core/settings.ts |
| `REQ-persistence-214360b6` | Secret writes reject when SecretStorage is unavailable or the underlying write fails. | src/services/secretStorageService.ts |

### behavioural (70)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-015ead77` | Azure-first mode changes settings presentation but does not itself route requests. | src/core/settings.ts |
| `REQ-behavioural-049fa539` | Migration supplies detected content type only when autoDetectContentType is enabled. | src/services/migrationService.ts |
| `REQ-behavioural-0a5a7e3f` | Writing persona prompts are wrapped in persona tags, while summary and minutes persona prompts are returned unwrapped. | src/services/configurationService.ts |
| `REQ-behavioural-122cd227` | Hierarchical reduction runs only for the hierarchical strategy when successful map results exceed the hierarchical threshold. | src/services/chunkingOrchestrator.ts |
| `REQ-behavioural-12b3b059` | If Azure-first mode is enabled with a non-Azure provider, migration switches to azure-claude and clears the cloud endpoint. | src/core/settings.ts |
| `REQ-behavioural-12cb17fb` | Before each extraction, the progress callback receives the one-based item index, total count, and display name. | src/services/contentExtractionService.ts |
| `REQ-behavioural-1353c172` | A positive maxTags limit truncates the deduplicated tag list to at most that many entries. | src/services/taxonomyGuardrailService.ts |
| `REQ-behavioural-16d3e5ab` | Azure capability migration seeds missing capability choices only for Azure users. | src/core/settings.ts |
| `REQ-behavioural-179f1f4b` | Folder migration recursively selects files with the md extension. | src/services/migrationService.ts |
| `REQ-behavioural-1f801f5b` | An adapter-provided summarize request formatter takes precedence over the service's provider-specific builders. | src/services/cloudService.ts |
| `REQ-behavioural-266569b7` | A forced configuration load bypasses the cache. | src/services/configurationService.ts |
| `REQ-behavioural-2751c6d7` | Non-Azure summarize retries honor a positive Retry-After delay without applying the fallback delay cap. | src/services/cloudService.ts |
| `REQ-behavioural-2af49920` | Specialist model resolution retains an unresolved latest sentinel rather than returning null. | src/services/adapters/modelCapabilities.ts |
| `REQ-behavioural-313c0cec` | Enhancement HTTP errors are retryable only for status 429 or 503. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-behavioural-31aa57d5` | Chunking uses assessment.qualityChunkChars as its maximum chunk size and defaults overlap to 1000 characters. | src/services/chunkingOrchestrator.ts |
| `REQ-behavioural-337305d5` | A single chunk is summarized without a reduce call, using reduceOptions when supplied and mapOptions otherwise. | src/services/chunkingOrchestrator.ts |
| `REQ-behavioural-33d81351` | An empty or legacy regionless Bedrock endpoint is replaced with the registered Bedrock endpoint. | src/services/adapters/bedrockAdapter.ts |
| `REQ-behavioural-375234f3` | Claude and Azure Claude summarize requests resolve per-call model overrides before building the request. | src/services/cloudService.ts |
| `REQ-behavioural-3763e482` | Local PDF extraction tries the office parser first and falls back to byte extraction when parser output is empty or parsing fails. | src/services/documentExtractionService.ts |
| `REQ-behavioural-3b656529` | Opening a configuration file invokes the workspace only when its resolved path refers to a file. | src/services/configurationService.ts |
| `REQ-behavioural-4644ca41` | Managed folders include the workspace pack folder only when AI workspaces are enabled and the configured path is nonblank. | src/core/settings.ts |
| `REQ-behavioural-4692c964` | Cloud inventory placement defaults to beside unless the stored value is exactly inside. | src/core/settings.ts |
| `REQ-behavioural-469ffac7` | External audio extraction fails without invoking the transcription workflow. | src/services/contentExtractionService.ts |
| `REQ-behavioural-4f55ee81` | YouTube extraction uses Gemini when its configured API key is nonempty and caption scraping otherwise. | src/services/contentExtractionService.ts |
| `REQ-behavioural-589a1998` | Failed extracted items with an error contribute a display-name-prefixed entry to the extraction errors. | src/services/contentExtractionService.ts |
| `REQ-behavioural-5f4e4b78` | PDF extraction uses the multimodal path only when PDF configuration is present and textOnly is false. | src/services/contentExtractionService.ts |
| `REQ-behavioural-62b3b7ec` | Latest-model resolution returns non-symbolic model IDs unchanged and returns null for unresolvable latest sentinels. | src/services/adapters/modelCapabilities.ts |
| `REQ-behavioural-63cedef3` | Hybrid analysis without candidate tags builds a GenerateNew prompt but parses the response in Hybrid mode. | src/services/baseService.ts |
| `REQ-behavioural-67cdf7d9` | A concrete per-call model override passes through even if it is absent from the available model catalog. | src/services/cloudService.ts |
| `REQ-behavioural-6a3f0a1b` | The default adapter declares text-only multimodal capability and formats multimodal requests using extracted text parts. | src/services/adapters/baseAdapter.ts |
| `REQ-behavioural-6b50aa63` | Multi-chunk map calls run sequentially and pass the preceding successful chunk's extracted continuation context to the next builder. | src/services/chunkingOrchestrator.ts |
| `REQ-behavioural-6ba9ce4d` | Settings migration converts the legacy HTML presentation engine to structured-ir. | src/core/settings.ts |
| `REQ-behavioural-6de7861b` | Gemini latest-tier resolution prefers Google's matching latest alias when it is present in the available IDs. | src/services/adapters/modelCapabilities.ts |
| `REQ-behavioural-7330462c` | An absent, null, blank-string, or empty-array restrictive folder list resolves to an empty list. | src/core/settings.ts |
| `REQ-behavioural-77fbcdaa` | GenerateNew tag analysis passes no candidate tags to the prompt builder. | src/services/baseService.ts |
| `REQ-behavioural-7958913c` | A successful generateTags result includes the raw response alongside parsed tags and any suggested title and folder. | src/services/baseService.ts |
| `REQ-behavioural-7e6c7559` | The one-time Azure TTS migration changes a stored byo TTS capability to azure and retains its deployment field. | src/core/settings.ts |
| `REQ-behavioural-7e94897c` | Secret reads return null when SecretStorage is unavailable, returns an empty value or raises an error. | src/services/secretStorageService.ts |
| `REQ-behavioural-8721be2b` | Default persona selection uses the first marked persona, then the first configured persona, then the first built-in persona. | src/services/configurationService.ts |
| `REQ-behavioural-894dea88` | Non-streaming summarize requests retry HTTP responses only for statuses 429, 502, 503, 504, and 529. | src/services/cloudService.ts |
| `REQ-behavioural-8b534c6b` | External image extraction prefers the response content-type header over the MIME type inferred from the URL. | src/services/contentExtractionService.ts |
| `REQ-behavioural-8bcbba1d` | Cloud inventory migration accepts an empty string as a vault-root destination. | src/core/settings.ts |
| `REQ-behavioural-8f37e83f` | Specialist latest-model resolution uses a nonempty live model pool in preference to the static pool. | src/services/adapters/modelCapabilities.ts |
| `REQ-behavioural-9a582df9` | Claude import auto interval preserves numbers rounding to zero; other finite numbers are rounded and clamped to 2–240 minutes. | src/core/settings.ts |
| `REQ-behavioural-a3743132` | Settings migration converts the retired zh-cn interface language to en. | src/core/settings.ts |
| `REQ-behavioural-a6fa1a77` | When video metadata is available, extracted YouTube content includes the title, channel, and source URL before the transcript. | src/services/contentExtractionService.ts |
| `REQ-behavioural-ad8cf8af` | A populated live model catalog takes precedence over the static registry when computing available model IDs. | src/services/cloudService.ts |
| `REQ-behavioural-aeab42b3` | Parsed persona IDs are derived from the heading name by lowercasing and replacing non-alphanumeric runs with hyphens. | src/services/configurationService.ts |
| `REQ-behavioural-af883e9a` | Taxonomy validation searches all tag positions for normalized theme and discipline matches before using positional fallbacks. | src/services/taxonomyGuardrailService.ts |
| `REQ-behavioural-b10fa3dc` | Provider-formatted tagging requests include the system prompt and the user's prompt as system and user messages. | src/services/adapters/baseAdapter.ts |
| `REQ-behavioural-ba941b20` | A saveSettings failure causes plaintext key migration to return migrated false with the entries collected so far. | src/services/secretStorageService.ts |
| `REQ-behavioural-bc0cc94a` | Scheduled Plaud checks list recordings but do not import them. | src/core/settings.ts |
| `REQ-behavioural-c5ebea3a` | An unmatched nonempty discipline candidate is accepted as novel and retains its original value. | src/services/taxonomyGuardrailService.ts |
| `REQ-behavioural-ca2d725c` | The default request body includes the configured model, a system message, and the supplied user prompt. | src/services/baseService.ts |
| `REQ-behavioural-cb36db91` | A Bases template category is persona only when its category marker equals persona ignoring case; otherwise it is default. | src/services/configurationService.ts |
| `REQ-behavioural-cee4b8fa` | Local document extraction requires a resolved file rather than looking it up by URL. | src/services/contentExtractionService.ts |
| `REQ-behavioural-cfc6ee7b` | Bedrock summarize requests disable adaptive thinking when disableThinking is set, even if thinking was otherwise requested. | src/services/adapters/bedrockAdapter.ts |
| `REQ-behavioural-d2d6f40a` | Tagging requests do not retry HTTP 401, 403, or 404 responses. | src/services/cloudService.ts |
| `REQ-behavioural-d3267d89` | Agent-index migration warns when the normalized include scope contains a closed-scope entry. | src/core/settings.ts |
| `REQ-behavioural-dcecee47` | Migration determines a note's AI status as processed when frontmatter tags is a nonempty array, and pending otherwise. | src/services/migrationService.ts |
| `REQ-behavioural-dd57378f` | The default quick-request timeout is 30 seconds on desktop and 60 seconds on mobile. | src/services/baseService.ts |
| `REQ-behavioural-e253e567` | Gemini enhancement requests target the gemini-flash-latest model alias. | src/services/audioNarration/llmEnhancerProvider.ts |
| `REQ-behavioural-e3fbcc20` | generateTags returns success false with an error message instead of throwing when request or parsing fails. | src/services/baseService.ts |
| `REQ-behavioural-e7f5d28a` | Taxonomy response parsing uses theme, discipline, and topics when no nonempty sanitized tags were extracted from the tags array. | src/services/baseService.ts |
| `REQ-behavioural-e8b1ab39` | Chunk orchestration returns an empty successful summary for blank input without calling the LLM. | src/services/chunkingOrchestrator.ts |
| `REQ-behavioural-e8d566d6` | When JSON extraction from a provider response string fails, response parsing falls back to extracting tags from the text. | src/services/adapters/baseAdapter.ts |
| `REQ-behavioural-f1ac31d2` | Content extraction processes detected items sequentially in input order. | src/services/contentExtractionService.ts |
| `REQ-behavioural-f66a2e2d` | A missing discipline does not by itself make taxonomy validation fail. | src/services/taxonomyGuardrailService.ts |
| `REQ-correctness-5160aade` | An empty parsed taxonomy category falls back to its corresponding default category independently of the other category. | src/services/configurationService.ts |
| `REQ-security-5de2a11a` | An enhancer call with an empty API key returns a non-retryable no-api-key outcome before making a request. | src/services/audioNarration/llmEnhancerProvider.ts |

### persistence (43)

| ID | Assertion | Governs |
|---|---|---|
| `REQ-behavioural-a6e17070` | The configuration folder resolves under the plugin folder rather than the effective output root. | src/core/settings.ts |
| `REQ-persistence-05fec1d5` | Plaintext key migration returns migrated false without changing settings when SecretStorage is unavailable. | src/services/secretStorageService.ts |
| `REQ-persistence-09c6f40a` | Migration preserves a stored NotebookLM format-agnostic inclusion setting when its legacy PDF-specific counterpart is also present. | src/core/settings.ts |
| `REQ-persistence-0a492b78` | Picker migration copies legacy favourites only when the new pinned-command field is not already an array, then removes the legacy field. | src/core/settings.ts |
| `REQ-persistence-186b2ed7` | Plaintext key migration clears each source field only after its corresponding secret write succeeds. | src/services/secretStorageService.ts |
| `REQ-persistence-233eeda6` | When migration assigns processed status, it supplies an ISO processed timestamp based on file mtime or the current time if mtime is falsy. | src/services/migrationService.ts |
| `REQ-persistence-28999903` | The Azure deployment RPM seed runs only when the map is empty and does not rerun after a deliberate clear. | src/core/settings.ts |
| `REQ-persistence-2a84db0b` | Unreadable portions of the stored protected-folder list are retained for recovery. | src/core/settings.ts |
| `REQ-persistence-2c672530` | When using standard status, migration does not supply a replacement for a non-null user status that is not an AI processing mark. | src/services/migrationService.ts |
| `REQ-persistence-2dab47b6` | A successful discipline batch append writes once, invalidates the cache and returns the number of novel entries. | src/services/configurationService.ts |
| `REQ-persistence-2dfb1976` | Persona migration does nothing when the supplied old version is at least the current schema version. | src/services/configurationService.ts |
| `REQ-persistence-307e84b5` | Migration replaces an existing persona file containing the exact old-version marker with current generated defaults. | src/services/configurationService.ts |
| `REQ-persistence-3403eb63` | The Azure model-default migration changes only exact matches to superseded defaults, not custom deployment names. | src/core/settings.ts |
| `REQ-persistence-37319013` | Appending disciplines returns zero without creating a taxonomy file when that file is missing or not a file. | src/services/configurationService.ts |
| `REQ-persistence-394d24ef` | A saved upkeep run is discarded if any outcome has an unrecognized task or status. | src/core/settings.ts |
| `REQ-persistence-3f554353` | The minutes and transcribe-audio output folders resolve under the effective output root. | src/core/settings.ts |
| `REQ-persistence-407cfa56` | External PDFs used for multimodal extraction are downloaded to the vault before being read as base64. | src/services/contentExtractionService.ts |
| `REQ-persistence-458791d8` | A non-null Azure visual probe is discarded unless its status is supported or unsupported and its identityHash is a string. | src/core/settings.ts |
| `REQ-persistence-50202940` | Provider settings retain separate API key and model fields for each supported provider. | src/core/settings.ts |
| `REQ-persistence-5c2424bb` | Meeting-action identity is carried only when the source is meeting-action and both meeting and block IDs are nonempty strings. | src/core/settings.ts |
| `REQ-persistence-5ed514c6` | Chat persistence is enabled by default with a retention setting of 90 days. | src/core/settings.ts |
| `REQ-persistence-6aa6a044` | Sweep approval migration preserves existing quarantine entries before appending newly rejected approvals. | src/core/settings.ts |
| `REQ-persistence-7494e5bc` | Azure-first migration remembers a string prior provider when switching to Azure if no prior provider is already stored. | src/core/settings.ts |
| `REQ-persistence-7622d75f` | When using standard status, migration does not supply a replacement status for frontmatter containing the project role key. | src/services/migrationService.ts |
| `REQ-persistence-787f8efe` | Migration includes a word count computed from the full note content in its metadata update. | src/services/migrationService.ts |
| `REQ-persistence-7a92e8a8` | Azure model-default migration runs only for Azure users and replaces only the specified old defaults in their corresponding fields. | src/core/settings.ts |
| `REQ-persistence-7f8377d6` | Persona migration does not overwrite an existing versioned backup. | src/services/configurationService.ts |
| `REQ-persistence-80883ad1` | Pending live-pack revocations are retained until the affected files are replaced with no-longer-shared text. | src/core/settings.ts |
| `REQ-persistence-84fd4507` | Migration includes detected language in its metadata update only when the detector returns a value other than unknown. | src/services/migrationService.ts |
| `REQ-persistence-90f66b25` | Protected-folder migration saves the original list in protectedListRejected when it detects damaged entries. | src/core/settings.ts |
| `REQ-persistence-9d07fc76` | Sweep reported-item history retains at most the last 500 string keys per path. | src/core/settings.ts |
| `REQ-persistence-9d8f83aa` | Cloud inventory and Tasks test records are discarded unless ok is boolean and configHash and at are strings. | src/core/settings.ts |
| `REQ-persistence-9feede27` | Invalid sweep approval records are retained verbatim in quarantine and are never trimmed. | src/core/settings.ts |
| `REQ-persistence-a7aa83d6` | Invalid workspace live approvals with a readable destination and string anchor ID are added to the revocation list before workspace normalization. | src/core/settings.ts |
| `REQ-persistence-a9e32214` | Visual image probe results marked needs-retry are never persisted. | src/core/settings.ts |
| `REQ-persistence-ada21590` | Sweep ledger migration retains only entries with string sha256, sweptAt, and runId fields. | src/core/settings.ts |
| `REQ-persistence-c413ffda` | A non-null invalid sweep approval is moved whole to quarantine instead of being partially retained or deleted. | src/core/settings.ts |
| `REQ-persistence-ce320830` | The automatic capture cutoff is set once and is not moved. | src/core/settings.ts |
| `REQ-persistence-d7c91a50` | Creating default configuration files does not overwrite paths already present in the vault. | src/services/configurationService.ts |
| `REQ-persistence-e2612ce7` | When aio-status is selected, migration writes the determined AI status to aio-status without writing status. | src/services/migrationService.ts |
| `REQ-persistence-e7e187c4` | Azure migration copies a boolean workplaceMode to azureFirstMode only when the new field is absent, then removes workplaceMode. | src/core/settings.ts |
| `REQ-persistence-e9a87e9f` | Migration changes adaptive Claude thinking to standard only when the one-time migration guard is not true. | src/core/settings.ts |
| `REQ-persistence-f632a507` | A note already classified as migrated is skipped when overwriteExisting is false. | src/services/migrationService.ts |

## By file

| File | 🟢 | 🟡 | ⚪ |
|---|--:|--:|--:|
| `src/core/settings.ts` | 101 | 1 | 93 |
| `src/services/adapters/baseAdapter.ts` | 6 | 0 | 2 |
| `src/services/adapters/bedrockAdapter.ts` | 11 | 0 | 4 |
| `src/services/adapters/modelCapabilities.ts` | 16 | 0 | 13 |
| `src/services/adapters/providerRegistry.ts` | 2 | 0 | 2 |
| `src/services/apiKeyHelpers.ts` | 8 | 0 | 12 |
| `src/services/audioNarration/llmEnhancerProvider.ts` | 11 | 1 | 7 |
| `src/services/baseService.ts` | 17 | 0 | 21 |
| `src/services/chunkingOrchestrator.ts` | 12 | 0 | 8 |
| `src/services/cloudService.ts` | 25 | 2 | 18 |
| `src/services/configurationService.ts` | 22 | 1 | 21 |
| `src/services/contentExtractionService.ts` | 16 | 0 | 16 |
| `src/services/documentExtractionService.ts` | 7 | 0 | 4 |
| `src/services/migrationService.ts` | 11 | 2 | 10 |
| `src/services/secretStorageService.ts` | 7 | 2 | 5 |
| `src/services/taxonomyGuardrailService.ts` | 8 | 0 | 6 |
