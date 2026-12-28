# Research & Content Capture

> Subsystem detail moved out of [AGENTS.md](../../AGENTS.md) so the canonical
> context file stays invariant-sized. AGENTS.md keeps the one-line stub and the
> load-bearing rules; the operational depth lives here.

Pulling new content into the vault: the research assistant and its providers, article triage, fast source peeking, Kindle highlights, and the newsletter digest.

---

## Web Research Assistant

**Status**: Phases 1-3 ✅ Implemented (February 2026)

### Overview

Full-featured research chat mode with web search, smart escalation, usage guardrails, quality scoring, academic mode, vault pre-check, multi-perspective decomposition, and Zotero integration. Three phases: Core MVP, Bright Data Integration, Research Intelligence.

### Architecture

**Pipeline**: User question → LLM query decomposition → multi-provider search → LLM triage scoring → content extraction → LLM synthesis → note insertion

**3-Tier Escalation**: Free `requestUrl` + Readability → Bright Data Web Unlocker → Scraping Browser (CDP/WebSocket), each with user consent

### Core Components

**Research Types** (`src/services/research/researchTypes.ts`):
- `SearchResult`, `SearchProviderType`, `ResearchSessionState`, `PaidTier`, `UsageLedger`, `ResearchBudgetStatus`
- `SourceMetadata`, `CslJsonItem`, `VaultPrecheckResult`, `QualitySignals`

**Research Orchestrator** (`src/services/research/researchOrchestrator.ts`):
- `decomposeQuestion()`: LLM query decomposition with perspective-aware parsing
- `executeSearchCycle()`: Multi-query search → triage → quality scoring → extraction → synthesis
- `precheckVaultContext()`: RAGService integration for vault pre-check advisory
- Session persistence with save/load/clear/expiry

**Research Search Service** (`src/services/research/researchSearchService.ts`):
- Provider orchestrator: Tavily, Bright Data SERP, Claude Web Search adapters
- Multi-query merge with URL dedup via `normalizeUrl()` (from `src/utils/urlUtils.ts`)
- Academic query expansion via `buildAcademicQueries()`
- Provider fallback: If primary returns no results, tries remaining configured providers; `fallbackProviderUsed` flag for UI notice

**Research Mode Handler** (`src/ui/chat/ResearchModeHandler.ts`):
- Phase-based UI: idle → searching → reviewing → extracting → done
- Controls row: provider dropdown, scope dropdown, recency dropdown (Any time / Past week / Past year), academic mode toggle
- Budget warn/block messaging with one-time override
- Quality badges, academic DOI badges, perspective chips
- Vault pre-check 3-button advisory (Use Vault / Continue Web / Always Search Web)
- Zotero send + CSL-JSON copy + Save Findings actions in done phase
- Session persistence includes `dateRange` for recency filter resume

**Research Usage Service** (`src/services/research/researchUsageService.ts`):
- JSON ledger at `AI-Organiser/Config/research-usage.json`
- Per-operation cost tracking by provider/tier
- Warn threshold (default 80%) + hard block (default 100%) with `checkBudget()` convenience
- Month rollover auto-reset, malformed file recovery (.bak backup)

**Source Quality Service** (`src/services/research/sourceQualityService.ts`):
- 5 weighted signals: relevance (0.45), authority (0.20), freshness (0.15), depth (0.10), diversity (0.10)
- Built-in authority profiles for ~25 domains
- Deterministic scoring with explainable signal breakdown

**Academic Utils** (`src/services/research/academicUtils.ts`):
- `ACADEMIC_DOMAINS` exported const — shared by `urlUtils.ts` and query expansion (DRY)
- DOI extraction via regex, author/year parsing from snippets
- Academic query expansion with `site:` scoping for academic domains
- Citation formatting: numeric `[1]` and author-year `(Smith, 2024)`

**URL Utilities** (`src/utils/urlUtils.ts`):
- `normalizeUrl()`: Lowercase host, strip trailing slash, remove tracking params (UTM etc.) for dedup
- `extractDomain()`: Strip `www.` prefix for display
- `classifyUrlSource()`: Classify URL as `'web' | 'youtube' | 'academic' | 'pdf'` using `ACADEMIC_DOMAINS`

**Token Limits** (`src/services/tokenLimits.ts`):
- `PROVIDER_LIMITS`: Per-provider max input/output tokens and chars-per-token
- `MODEL_INPUT_TOKEN_OVERRIDES`: Model-specific input token overrides (e.g., Claude 4.6 → 1M tokens)
- `getMaxContentChars(provider)`: Provider-only budget
- `getMaxContentCharsForModel(provider, model?)`: Model-aware budget (prefers model override when matched)
- `truncateContent()`: Paragraph/sentence-boundary truncation with `[Content truncated...]` suffix

**Zotero Bridge Service** (`src/services/research/zoteroBridgeService.ts`):
- Connector detection via `app.plugins.enabledPlugins`
- CSL-JSON transform with type inference (webpage/article-journal/report)
- HTTP send to `localhost:23119` with clipboard fallback
- Desktop only — disabled+tooltip when connector unavailable, hidden on mobile

**Bright Data Adapters** (`src/services/research/adapters/`, `src/services/research/brightdata/`):
- `brightdataSerpAdapter.ts`: SERP API search with date range support
- `webUnlocker.ts`: Anti-bot bypass for Cloudflare-protected sites
- `scrapingBrowser.ts` + `cdpClient.ts`: CDP/WebSocket for JS-rendered pages

**Research Prompts** (`src/services/prompts/researchPrompts.ts`):
- `buildQueryDecompositionPrompt()`: With `academicMode` and perspective-aware output
- `buildSourceTriagePrompt()`: Score 0-10 relevance assessment
- `buildSourceExtractionPrompt()`: Focused findings extraction
- `buildSynthesisPrompt()`: With `citationStyle` parameter

### Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `researchProvider` | `'claude-web-search'` | Search provider |
| `enableResearchUsageGuardrails` | `true` | Budget tracking and enforcement |
| `researchMonthlyBudgetUsd` | `10` | Monthly budget limit; a warning comes at 80% (`FIXED`) |
| `researchBlockAtLimit` | `true` | Hard block at 100% |
| `researchCitationStyle` | `'numeric'` | Citation format in synthesis |
| `enableResearchVaultPrecheck` | `true` | Check vault before web search |
| `enableResearchPerspectiveQueries` | `true` | Multi-perspective decomposition |
| `researchPerspectivePreset` | `'balanced'` | Perspective preset |
| `enableResearchZoteroIntegration` | `false` | Zotero integration (feature-flagged) |

### Commands
- `research-web`: In Command Picker → Capture category

### Tests
- `tests/researchOrchestrator.test.ts`: 41 orchestrator tests (pipeline + Phase 3 budget/precheck/perspectives/quality/academic)
- `tests/researchUsageService.test.ts`: 24 usage ledger tests
- `tests/sourceQualityService.test.ts`: 20 quality scoring tests
- `tests/academicUtils.test.ts`: 18 academic utility tests
- `tests/zoteroBridgeService.test.ts`: 22 Zotero bridge tests (CSL-JSON + HTTP)
- `tests/researchPrompts.test.ts`: Prompt invariant tests
- `tests/streamingSynthesis.test.ts`: P2 fixes, adapter streaming, Siliconflow
- `tests/llmFacadeStream.test.ts`: 6 facade fallback tests (incl. abort guard)
- `scripts/automated-tests.js`: Research command + export integration checks

### Key Patterns
- **Phase-based UI**: Handler manages state machine transitions, action descriptors per phase
- **Budget delegation**: Orchestrator calls `usageService.checkBudget(tier)` — no budget math in orchestrator
- **Perspective fallback**: Structured `{ query, perspective }` JSON with backward-compatible plain `string[]` fallback
- **Vault pre-check**: Advisory only, never blocking. One-per-session guard. "Always Search Web" suppresses for remainder of session
- **Zotero gating**: `enableResearchZoteroIntegration` setting + connector awareness + Platform.isMobile check
- **Streaming synthesis**: SSE via native `fetch()` (not `requestUrl`), adapter-level `supportsStreaming()`/`parseStreamingChunk()` with the stream request built by `CloudLLMService.buildSummarizeBody()` plus `stream: true` (so research "Deep thinking", `maxTokens` and `modelOverride` reach the stream; see azure-and-llm.md "LLM Option Fidelity"), `summarizeTextStream` facade with automatic fallback to `summarizeText`, AbortController wired in `ResearchModeHandler.dispose()`
- **Search retry**: `searchWithRetry` wrapper in `researchSearchService.ts` — 1 retry on 429/5xx with 2s delay
- **Provider fallback**: If primary provider returns 0 results, automatically tries remaining providers; `fallbackProviderUsed` flag triggers UI notice
- **Date range filtering**: `dateRange` on `SearchOptions` ('recent'|'year'|'any') — Tavily maps to `days` param (7/365), persisted in session state

**Plan**: [docs/completed/web-research-plan.md](../completed/web-research-plan.md)

## Claude Web Search Provider

**Status**: Phases 1-3 ✅ Implemented (February 2026)

### Overview

Alternative research provider using Anthropic's native web search tool. Replaces the 4-LLM-call pipeline (decompose → search → triage → extract → synthesize) with a single Claude API call that autonomously searches, fetches, filters with code, and synthesizes — with built-in citations.

### Architecture

**Single API Call**: User question → Claude API with `web_search` tool → Claude autonomously searches → fetches → filters → synthesizes → response with native citations + source metadata.

**Provider-Level Integration** (AD-1): Added as a search provider with an orchestrator-level branch, not a pipeline replacement. All existing providers remain fully functional.

### Core Components

**Claude Web Search Adapter** (`src/services/research/adapters/claudeWebSearchAdapter.ts`):
- `searchAndSynthesize()`: Single API call with web search tool, returns `ClaudeWebSearchResponse`
- `searchAndSynthesizeMultiTurn()`: Multi-turn with conversation history
- `continueSearch()`: Auto-continue for `pause_turn` responses (max 3 continuations)
- `parseResponse()`: Extracts search results, citations, synthesis text from response blocks
- `buildToolDefinition()`: Domain filtering — academic takes precedence, mutually exclusive `allowed_domains`/`blocked_domains`
- `buildSystemPrompt()`: Language, citation style (forces author-year for academic mode), perspective instructions
- Tool version auto-detect: `web_search_20260209` (dynamic filtering) for Claude 4.6, `web_search_20250305` (basic) for older models
- A deployment may refuse the dynamic tool (Azure-hosted Claude offers only the basic one). The adapter then resends once with the basic tool and keeps using it for that adapter instance; the model id cannot predict this
- Citation-frequency scoring: implicit quality signal from citation counts

**Orchestrator Branch** (`src/services/research/researchOrchestrator.ts`):
- `executeClaudeWebSearch()`: Unified pipeline with budget check, `pause_turn` loop, usage recording, quality scoring
- `executeClaudeWebSearchMultiTurn()`: Multi-turn with message history
- `buildSourceMetadataMap()`: Deduplicates citations by URL, propagates academic metadata (DOI, authors, year)
- Phase transitions: `searching` → `continuing` (on pause_turn) → `done`

**Research Mode Handler** (`src/ui/chat/ResearchModeHandler.ts`):
- `executeClaudeWebSearchCycle()`: Branch in `executeSearchCycle()` for `claude-web-search` provider
- Phase simplification: skips reviewing/extracting/synthesizing, goes straight to done
- `onClear()`: Resets conversation history and handler state
- Session persistence includes `conversationHistory` for multi-turn resume
- Perspective resolution from `PERSPECTIVE_PRESETS` for Claude Web Search system prompt

### Key Decisions

- **API Key Reuse** (AD-4): resolution is **provider-gated** (`getClaudeWebSearchKey`, `apiKeyHelpers.ts`). Under `azure-claude` the **Azure Foundry key wins** and any dedicated research key is IGNORED — a dedicated key is a DIRECT-Anthropic (`x-api-key`) credential, so Bearer-sending it to the Foundry passthrough 401s ("invalid subscription key"). For non-Azure providers: dedicated research key → main SecretStorage anthropic key → `cloudApiKey`. So Azure overrides while it's the selected provider; private keys reactivate when Azure is off. (Order is Azure-first by design — verified live against the Foundry endpoint June 2026; the old dedicated-first order was the root cause of a web-search 401.)
- **Domain Filtering** (AD-5): `researchExcludedSites` → `blocked_domains`; academic mode → `allowed_domains` for academic sites
- **Cost Tracking** (AD-6): `$0.01/search` via `usage.server_tool_use.web_search_requests` count
- **Dynamic Filtering** (AD-7): asked for when `claudeSupportsDynamicWebSearch` says the model can; a service that refuses it (Azure) gets the basic tool from then on (`withToolFallback`). No setting
- **Phase Simplification** (AD-3): `idle` → `searching` → `done` (skips reviewing/extracting)

### Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `researchClaudeMaxSearches` | `5` | Max searches per query (1-10) |

### Tests
- `tests/claudeWebSearchAdapter.test.ts`: 60 adapter tests (parseResponse, isConfigured, searchAndSynthesize, buildSystemPrompt, tool version, scoring, pause_turn, academic, perspective, multi-turn)
- `tests/claudeWebSearchIntegration.test.ts`: 22 orchestrator integration tests (pipeline, pause_turn accumulation, metadata dedup, budget, quality scoring, academic enrichment, multi-turn)
- `tests/claudeWebSearchStreaming.test.ts`: 56 streaming tests (SSE parsing, citations_delta, mode-switch abort, continuing phase, multi-turn stream)
- **Total**: 138 Claude Web Search tests

### Key Patterns
- **Preamble filtering**: `parseResponse()` excludes pre-search narrative ("I'll search for...") from synthesis
- **Citation-frequency scoring**: Citation counts normalized by max → implicit quality ranking
- **Snippet enrichment**: First `cited_text` per URL fills empty `snippet` on search results
- **Academic metadata propagation**: DOI/authors/year from enriched `SearchResult` copied to `SourceMetadata`
- **Stale-generation guard**: Streaming callbacks check `isStaleGeneration()` to prevent writes after mode switch
- **3-layer abort**: Network abort → callback suppression → final-write guard

**Plan**: docs/claude-web-search-plan.md (`docs/claude-web-search-plan.md` — removed)

## Web Reader

**Status**: ✅ Implemented (February 2026)

### Overview
Article triage workflow: extract web URLs from a note, fetch brief LLM summaries, present in an interactive modal for multi-select grouping, create notes ready for full summarization.

### Core Components
- `src/services/prompts/triagePrompts.ts`: 5-10 line triage prompt
- `src/services/webReaderService.ts`: Fetch + triage + note creation
- `src/ui/modals/WebReaderModal.ts`: Two-phase modal (progress → triage)
- `src/commands/webReaderCommands.ts`: Command registration

### Key Patterns
- Sequential fetch with progressive rendering
- LLM failure → Readability excerpt fallback
- Iterative multi-select: create note → remove from list → repeat
- Output notes contain URLs only (user runs normal summarization)
- AbortController for cancellation during fetch phase
- Privacy consent gate before LLM calls
- URL count warning threshold (20+) with confirmation modal

### Settings
| Setting | Default | Description |
|---------|---------|-------------|
| `webReaderOutputFolder` | `'Web Reader'` | Subfolder under plugin folder for output notes |

### Commands
- `web-reader`: In Command Picker → Capture category

### Tests
- `tests/triagePrompts.test.ts`: 17 prompt invariant tests (10 base + 7 content-type)
- `tests/webReaderService.test.ts`: 13 service tests (fetch, LLM fallback, progress, note creation)
- `scripts/automated-tests.js`: 2 integration checks (command registration + index)

## Quick Peek — Fast Triage

**Status**: ✅ Implemented (March 2026)

### Overview

Fast 1-paragraph triage summaries for embedded sources (URLs, PDFs, YouTube, documents, audio) with action cards. Three trigger modes: command palette (full note), right-click selection, right-click cursor-on-link.

### Core Components

- `src/services/quickPeekService.ts`: Orchestrator — detect → extract → triage per source with specialist/main provider
- `src/ui/modals/QuickPeekModal.ts`: Phase-based modal (detecting → extracting → triaging → done) with source cards
- `src/commands/quickPeekCommands.ts`: Command registration + smart dispatch
- `src/services/prompts/triagePrompts.ts`: Extended with `contentType` parameter and type-specific hints

### Smart Dispatch (3 Trigger Modes)

- **Command palette**: All sources in active note
- **Right-click selection**: Links in selection range (line-filtered)
- **Right-click cursor on link**: Single link under cursor

### Source Cards

- Type icon + display name per source
- Triage paragraph (or error/fallback excerpt with ⚠ indicator)
- **Full Summary**: Opens MultiSourceModal with single source pre-selected
- **Open**: Platform-safe via `openInBrowser()` or `openLinkText()`
- **Remove from Note**: Content-match removal with 5-second undo notice

### Key Patterns

- **Provider**: the main AI, as for flashcards
- **API key inheritance**: SecretStorage → provider key → main key (3-level fallback)
- **Source filter**: `getQuickPeekSources()` includes web-link, youtube, pdf, document, audio; excludes image, internal-link
- **Insert All Peeks**: Idempotent `## Quick Peek` section via `insertOrReplaceQuickPeekSection()`
- **Fallback excerpt**: First 200 chars of extracted content when LLM fails
- **AbortSignal**: Best-effort cancellation on modal close
- **Privacy consent**: Gated before LLM calls
- **Content-type hints**: `buildTriagePrompt()` receives source type for targeted prompts

### Commands
- `quick-peek`: In Command Picker → Active Note category

### Tests
- `tests/quickPeekService.test.ts` (9 tests): Pipeline, provider resolution, abort, fallback excerpt
- `tests/triagePrompts.test.ts` (17 tests): Shared with Web Reader — includes 7 content-type tests
- `scripts/automated-tests.js`: 3 Quick Peek integration checks

**Plan**: [docs/completed/quic-plan.md](../completed/quic-plan.md)

## Kindle Scribe import

The second Kindle route: PDFs that a Kindle Scribe shares to a Drive for desktop or OneDrive folder, or that the person picks by hand, become one note per book or notebook. Own switch (`kindleScribeOn`), off by default and byte-identical when off; the Kindle window asks "Which Kindle do you have?" once. No Google script or sign-in; files are read through `services/localFolder/sourceFolder.ts`, the reader Import from Claude also uses.

**Code** (`src/services/scribe/`): `scribePdf.ts` (the only pdf.js code) -> `scribeParse.ts` -> `scribePlan.ts` (identity and what is new) -> `scribeImport.ts` + `scribeNote.ts` -> `scribeRecord.ts`; `scribeRuntime.ts` joins them; `scribeCleanup.ts` is the only code that removes anything.

**Invariants**
- The `(n)` in a file name is never trusted. A book is its ASIN; a notebook is its name and at least one shared page, else the person is asked.
- Pages are compared by the embedded picture, never a rendering.
- Every block stands between `aio:scribe` markers; an id in the note is never written again, so a lost record doubles nothing. Nothing outside the markers is changed, and a block the person edited is kept, with the new reading below.
- "Unchanged" is asked of `unchanged` (`scribeNote.ts`) only: Obsidian rewrites a block's picture links when the pictures move, so the folder of the block's own pictures is looked past, and nothing else. What cannot be shown to be unchanged is changed. Filing moves the note alone; its pictures stay, and their full-path links keep working.
- A note is found by what it records (ASIN or notebook id), wherever it was filed. Before a first note of a book, notes another importer made (ASIN property or link, never the title) are offered; nothing is added to one without that click.
- Order of work: AI readings saved, pictures, note, record. A cancel or failure never pays twice.
- AI only after a click that says how many pages go to which company; highlights are copied by code.
- A picture the service declines is said to be declined (not unread), stays in the note and can be read again. If another AI that reads pictures is set up (`otherPictureAi` in `scribeAi.ts`; in Azure mode only the person's Azure), the window offers one button naming it. Nothing goes there before the click, and the first use asks that company's privacy consent.
- An older copy is offered for the bin only when it is unchanged since it was read, everything in it is in the note and a newer copy is imported and present. It goes to the system bin or stays.
- A copy that stays is listed with its reason (`sortCopies`); what is offered did not change.
- A new block has the words first and the picture after them (a page's folded unless unread; a margin note at the width of its box). Blocks already in a note are never re-laid out: identity is the marker ids and fingerprints only, and the marker format is unchanged so an older version on a synced computer still finds its blocks. The editor draws the marker lines small (`ui/editor/scribeMarkerLines.ts`).
- A stopped run writes no note; its saved answers go in with the next run without being sent again, and the window says both numbers (`alreadyRead`).

## Kindle Sync

**Status**: Phases 1-3 ✅ Implemented (February 2026) | Phase 4 ⏳ TODO

### Overview

Kindle highlights sync with dual-mode import: My Clippings.txt file import and Amazon cloud sync via direct HTTP using Obsidian's `requestUrl`. Differential sync, note creation/update, four-phase modal UX, and ASIN-keyed deduplication for Amazon path.

### Core Components

**Kindle Types** (`src/services/kindle/kindleTypes.ts`):
- `KindleHighlight`, `KindleBook`, `KindleSyncState`, `KindleSyncProgress`, `KindleSyncResult`
- `KindleCookiePayload`, `KindleCDPCookie`, `KindleScrapedBook`
- Hash functions: `generateHighlightId()`, `generateBookKey()`, `generateAmazonHighlightId()`
- `toKindleBook()`: Convert scraped book + highlights → `KindleBook`

**Clippings Parser** (`src/services/kindle/kindleClippingsParser.ts`):
- `parseClippings(content)`: Splits by `==========`, parses metadata regex, groups by book
- Deduplicates by content hash, attaches notes to highlights, skips bookmarks

**Note Builder** (`src/services/kindle/kindleNoteBuilder.ts`):
- `buildBookNote()`, `buildFrontmatter()`, `formatHighlight()` (3 styles: blockquote/callout/bullet)
- `appendHighlightsToExisting()`, `updateFrontmatterInContent()` for incremental sync

**Auth Service** (`src/services/kindle/kindleAuthService.ts`):
- `validateCookies()`: HTTP validation via `requestUrl` against notebook page
- `getNotebookUrl()`: Region-specific domains (read.amazon.com, lesen.amazon.de, etc.)
- `buildRequestHeaders()`: Cookie + User-Agent headers for all requests
- `openAmazonInBrowser()`: Opens notebook URL in system browser
- `detectAuthExpiry()`: HTML-based login page detection
- Cookie CRUD: `isAuthenticated()`, `getStoredCookies()`, `storeCookies()`, `clearCookies()`
- `parseManualCookies()`: Cookie string validation (session-id + ubid required)

**Scraper Service** (`src/services/kindle/kindleScraperService.ts`):
- `fetchPageHTML()`: Core HTTP fetcher using `requestUrl` with Cookie auth
- `fetchBookList()` + `parseBookListHTML()`: Book list from Amazon notebook page
- `fetchHighlightsForBook()`: Per-book highlights with server-side pagination
- `parseHighlightsHTML()`: Highlight text, color, location, notes extraction
- `fetchAllHighlights()`: Orchestrator for all ASINs
- Pagination via `contentLimitState` + `token` hidden inputs

**Sync Service** (`src/services/kindle/kindleSyncService.ts`):
- `syncFromClippings()`: Clippings file import path
- `syncFromAmazon()`: Amazon cloud sync via HTTP, auth expiry detection
- `getNewHighlights(book, state, asin?)`: Optional ASIN-keyed lookup
- `updateSyncState(plugin, book, highlights, asin?)`: Dual-write state

**Login Modal** (`src/ui/modals/KindleLoginModal.ts`):
- 3-step flow: open Amazon in browser → copy cookies → paste and validate
- HTTP validation before storing cookies

**Sync Modal** (`src/ui/modals/KindleSyncModal.ts`):
- Four-phase modal supporting both clippings import and Amazon cloud sync
- Mobile vault file picker, cancel support, file tracking

**Settings** (`src/ui/settings/KindleSettingsSection.ts`):
- Amazon Region, Login/Logout, output folder, highlight style, toggles

### Architecture: Direct HTTP (v2)

All scraping via Obsidian's native `requestUrl` with Cookie header:
- Amazon notebook is server-rendered HTML — no JavaScript execution needed
- Region-specific reading domains (`REGION_DOMAINS` mapping, 11 regions)
- Server-side pagination via `contentLimitState` + `token` hidden inputs
- Cookie persistence in SecretStorage with structured `KindleCookiePayload`
- No external dependencies (no Bright Data, no CDP, no WebSocket)

### Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `kindleOutputFolder` | `'Kindle'` | Subfolder under plugin folder |
| `kindleAmazonRegion` | `'com'` | Amazon domain for cloud sync |
| `kindleHighlightStyle` | `'blockquote'` | How highlights render |
| `kindleGroupByColor` | `false` | Group highlights by color |
| `kindleIncludeCoverImage` | `true` | Embed cover image in note |
| `kindleAutoTag` | `true` | Run AI tagging after import |

### Commands
- `kindle-sync`: In Command Picker → Capture category

### Tests
- `tests/kindleClippingsParser.test.ts`: 21 parser tests
- `tests/kindleNoteBuilder.test.ts`: 34 builder tests
- `tests/kindleSyncService.test.ts`: 26 service tests (clippings + Amazon sync)
- `tests/kindleAuthService.test.ts`: 25 auth tests (cookie CRUD, headers, URL building)
- `tests/kindleScraperService.test.ts`: 20 scraper tests (HTML parsing, ID generation)
- `tests/fixtures/amazon-*.html`: HTML fixtures for `happy-dom` tests

### Remaining Work
- Phase 4: AI enhancement + polish
- Plan: docs/kindle-plan.md (`docs/kindle-plan.md` — removed)

## Newsletter Digest

**Status**: ✅ Tier 1 Implemented (March 2026)

### Overview

Fetches unread Gmail newsletters via a deployed Google Apps Script (single `doGet` with `action` parameter: default fetches unread, `action=confirm` marks read + archives). Triages each newsletter with AI and writes individual notes + a rolling daily digest.

### Core Components

- `src/services/newsletter/newsletterService.ts`: `fetchFromAppsScript()` passes `?label=...&limit=...` query params; `fetchAndProcess()` sets `hitLimit` flag; `createVaultNotes()` appends `## Key Links` section (top 10 content links, spam-filtered via `extractNewsletterLinks()`); `buildDigestEntry()` writes digest line
- `src/services/newsletter/newsletterTypes.ts`: `NewsletterFetchResult` with `hitLimit: boolean`; `ProcessedNewsletter` with `_rawBody?: string`
- `src/commands/newsletterCommands.ts`: `registerNewsletterCommands()` registers `newsletter-fetch`; `showNewsletterFetchResultNotice()` shows hit-limit warning when fetch count reached limit
- `src/main.ts`: `newsletterLastFetchTime` public field; `startNewsletterScheduler()` / `stopNewsletterScheduler()` / `runScheduledNewsletterFetch()` — interval-based auto-fetch with overdue-check on startup
- `src/ui/settings/NewsletterSettingsSection.ts`: Gmail label, fetch limit dropdown, Test Connection button (uses static `requestUrl` import), auto-fetch toggle + interval, Last Fetched display, Reset Import History

### Key Patterns
- **GET-only Apps Script**: Single `doGet` routes on `action` param (`fetch` default, `confirm` marks read + archives via `getThread().moveToArchive()`). POST was removed — Apps Script redirects POST (302→GET) dropping the body
- **Seen-ID dedup**: persisted in plugin data (`newsletter-seen-ids`); in-memory cache on plugin object
- **HTML login detection**: `response.text.trimStart().startsWith('<')` → throws actionable error before `JSON.parse`
- **Static requestUrl**: must use static import from `'obsidian'` — dynamic `import('obsidian')` hangs in bundled plugins
- **Auto-fetch scheduler**: `setInterval` + overdue-check on startup; stopped in `onunload()`

### Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `newsletterEnabled` | `false` | Master toggle |
| `newsletterScriptUrl` | `''` | Deployed Apps Script URL |
| `newsletterGmailLabel` | `'Newsletters'` | Gmail label to fetch from |
| `newsletterFetchLimit` | `20` | Max emails per fetch (10/20/30/50) |
| `newsletterAutoFetch` | `false` | Background auto-fetch |
| `newsletterAutoFetchIntervalMins` | `60` | Interval in minutes |
| `newsletterOutputFolder` | `'Newsletter Inbox'` | Subfolder under plugin folder |
| `newsletterAutoTag` | `false` | Run AI tagging after import |
| `newsletterHomeRegion` | `''` | `''` = off. Semicolon/comma-separated aliases, e.g. `Leidschendam; Voorburg; Netherlands` |
| `newsletterStoryMemory` | `true` | Cross-day story memory; `false` also PURGES both data keys |

### Commands
- `newsletter-fetch`: Fetch newsletters now — in Command Picker → Capture
- `newsletter-mark-caught-up`: Assert you are up to date, so earlier stories stop repeating — Capture
- `newsletter-audio`: Open the catch-up window — Capture → Newsletters
- `newsletter-mark-catchup-listened`: Mark the catch-up episode in the active note as heard — Capture → Newsletters

## Newsletter catch-up audio (elective audio)

**Plan**: [docs/plans/newsletter-catchup-audio.md](../plans/newsletter-catchup-audio.md)

The written daily brief stays automatic. Only the AUDIO is elective: one episode covering everything
since the last audio, synthesised across the missed days (no repetition, no stale news), instead of a
paid audio every day that may never be heard.

### Modes (`newsletterAudioMode`, under the master `newsletterAudioPodcast` toggle)

| Mode | Behaviour | Who gets it |
|---|---|---|
| `daily` | The original pipeline, **byte-identical** (`brief-<date>-<fp>.mp3`, embed under the H1, 3-day recovery sweep) | An install that had audio ON when the mode shipped (`migrateNewsletterAudioSettings`) |
| `on-demand` | Nothing automatic. The `Listen to my newsletters` window makes ONE catch-up episode | **Default** — new installs, and installs that had audio off |
| `smart-daily` | After each fetch: an episode only if the previous one is heard, nothing is unresolved and a CLOSED day is pending | Opt-in |

`newsletterAudioPodcast` still defaults to **off**: nothing paid happens until the user turns audio on.
`daily` installs get a one-time notice offering the switch.

### Where things live (`src/services/newsletter/catchUp/`)

- `catchUpTypes.ts` / `catchUpCoverage.ts` — **pure rules**. Coverage per bucket date is an explicit
  union: absent (never covered), `whole` (covered, no revision known) or `revision(n)`, n ≥ 1. **Zero
  is never a valid revision.** Merge is order-independent (`whole` absorbs everything; revisions keep
  the max). A bucket is pending as `full`, or as a `delta` when the current ledger revision is known
  and newer than the covered one; an unknown or LOWER current revision (memory off, aged out of the
  7-day ledger, memory purged and restarted) is treated as `whole` — a late addition may be missed, a
  story is never re-told. Length: aim for 15 minutes, 20 once 4+ days are pending, always capped by
  the user's ceiling (5–20); never linear in days.
- `catchUpSelection.ts` — one read pass: digests in the window (a COUNT of calendar dates, today
  included, clamped to retention), ledger revisions, episode notes, legacy daily audio. Read-only.
- `catchUpEpisode.ts` — the **episode note is the coverage record**: `Catch-up/Catch-up <from> to <to>
  <id>.md`, frontmatter `catchup_coverage`, written ONCE after the audio exists, idempotent by
  operation id. Reads are tri-state (ok / invalid / unreadable) and never fail open. Everything is
  confined to the newsletter output root with a containment assertion before each create and trash.
  **`Catch-up/` notes are never auto-pruned** (retention would roll coverage back); only the MP3 of
  a heard episode can be removed, by the opt-in cleanup below.
- `catchUpDraft.ts` — two durable stores (`DATA_ONLY_KEYS`): the **operation record** (script + the
  coverage it claims, phase-validated, compare-and-set on the operation id, a future-version record is
  preserved) and the **ack map** (which episodes were heard).
- `catchUpService.ts` — the orchestration state machine and recovery protocol. Ports (LLM, TTS,
  prompt) are injected; `catchUpRuntime.ts` binds them to the plugin.
- `catchUpListen.ts` — what "heard" means.
- `catchUpDigestLink.ts` — **the Digest's pointer to the current episode**, so the note the person reads
  daily leads to the one in `Catch-up/`. One owned block directly under the Digest's H1 between
  `<!-- ai-organiser:catchup-link:start/end -->`: `🎧 **Catch-up audio:** [[<note>|Catch-up <from> to <to>]] · new|heard`.
  - **Current** = `findLatestNarratedEpisode` (latest narrated end); a newer episode replaces the link in
    place, an older remake never moves it back.
  - **State follows the durable ack**, so Mark listened / playing / Mark caught up flips `new` to `heard`
    (an audio-removed episode reads `heard`). Refreshed after the episode commit (`CatchUpPorts.afterCommit`),
    after every ack (`catchUpListen`), and when a fetch writes a digest (`newsletterService.writeBucket`).
  - **Insert vs update.** Today's digest, the episode's last day and a digest a fetch just wrote get the
    block; any other digest in the window is only UPDATED when it already has one (no stale `new`).
  - **Safety.** `applyNoteEdit` (`review: false`, same narrow exemption as the tidy), `assertWritable`
    before each write, compare-and-commit baseline; a malformed marker pair (duplicate, unpaired, inverted)
    refuses that digest. Best effort: a failed or protected write is logged and never fails the episode
    (the episode note is the coverage record). Idempotent (no write when the text is unchanged).
  - **Off is byte-identical**: audio off, `daily` mode or the newsletter feature off = no read, no write
    (`isCatchUpEnabled` gates every entry point; pinned in `tests/catchUpDigestLink.test.ts`).
- `catchUpCleanup.ts` — **opt-in audio cleanup** (`newsletterCatchUpAudioCleanupDays`, 0 = off and
  byte-identical: no read, no write, no listener; 1-28 days). Removes the MP3 of a HEARD episode whose
  newest covered day is older than N days and keeps the note (coverage + transcript). Invariants:
  - **The removed state keeps covering.** Stage 1 inserts `catchup_audio_removed: '<date>'` and rewrites
    only the generated `🎧` listen line to "Audio removed on <date>"; `loadEpisodes` keeps such an
    episode in `episodes` (never `missingAudio`), `unheardEpisodes` ignores it, listen detection is
    unchanged (the `catchup_audio` identity line stays). Trashing the audio first would reopen the
    covered days, so the note edit always comes first.
  - **Two stages, one per sweep.** The MP3 is trashed (`fileManager.trashFile`, the user's trash
    setting) only when the marker date is EARLIER than today, so another device has had time to receive
    the marked note. Both stages require the heard ack: the marker alone is never authority to delete,
    and age never substitutes for an ack. The cap of 28 days keeps stage 2 before ack pruning
    (`to` + lookback + 30).
  - **Fail closed.** Link index not PROVEN complete (`src/utils/metadataIndexState.ts`, plus a present link
    table; see "Link-index readiness" below), a stored
    operation record that is unsupported or corrupt, an episode named by a valid operation record,
    an unreadable or unparsable note, a protected folder, a reference from any other note (resolved
    links, or a mention in another `Catch-up/` note; an unreadable note makes it unknown), a reference
    anywhere in the episode's own note except the validated identity line (`ownNoteIsReferenceFree`,
    re-checked from a fresh read before the trash) all skip. Only the exact generated listen shape is
    rewritten; a second reference, a code span or a transcript mention aborts without writing.
  - **Link-index readiness is proven, never assumed** (`getMetadataIndexState`; the same check gates the
    audio-reference test, the Drive offload eligibility gate and the protected-referrer guard, which used to
    treat an absent flag as ready). `metadataCache.resolved` no longer exists on current Obsidian, and
    `initialized` only means link resolution was QUEUED (read from the 1.15 app bundle), so flags can say
    "building" but never "done". A proof is Obsidian's own `isCacheClean()` (or the fields it reads:
    `inProgressTaskCount === 0` and an idle `linkResolverQueue`; an unreadable queue is unknown, never
    idle), the old `resolved` flag, or an observed documented `resolved` event. A `changed` event not
    yet followed by `resolved` is building. With no proof the state is `building`/`unknown` and the
    sweep skips as `index-not-ready`/`index-unavailable`; `main.ts` arms a one-shot gate so the next
    `resolved` event (or the 30-minute tick) retries instead of waiting for tomorrow. The sweep waits
    (bounded, cancellable) before reading and re-awaits before each marker write or trash, because its own
    write re-indexes the note. Obsidian 1.15.0 behaviour was read from its app file, not measured live.
  - **Protected output folder.** `runCatchUp`/`resumeCatchUp` check the episode folder before any spend, the
    audio step before ANY file operation, and `writeEpisodeNote` immediately before the create; a refusal is
    `catchup-output-protected` ("choose a different output folder or stop protecting it"), not an AI
    provider error. A kept script/audio record stays resumable.
  - **The snapshot must stay valid.** The sweep watches the vault from before discovery to the last
    destructive step; any markdown change it did not cause (its own note write is recognised by
    one-shot expected-event tokens, revoked if the write fails) ends the sweep as
    `changed-during-sweep`. The reference index is one snapshot per sweep (one pass over the link
    table, one read per folder note), so work is linear in the notes.
  - **`review: false` is a documented, narrow exemption** from reviewed edits: opt-in with a described
    policy, a plugin-generated artifact under the newsletter output folder, a deterministic mechanical
    edit (no LLM content), baseline-divergence refusal and protected-folder checks retained. It is not a
    precedent for arbitrary notes.
  - Shares the catch-up single-flight lock (`runExclusive`), so it never runs during an episode.

### Invariants that are each load-bearing

1. **Generated is not heard.** Coverage advances at generation; the story-memory watermark and the
   ack advance only when the reader plays the episode, runs Mark listened, or runs Mark caught up. The
   ack is the authority on "heard" (the 7-day watermark expires and does not exist with memory off);
   the watermark only decides whether the PROMPT may omit a story, at the **frozen** revisions.
2. **Order is script → audio → note LAST.** Each transition is persisted before the next side effect.
   The record names the audio path BEFORE the file is written (write-ahead); audio is reusable only in
   `audio-ready` with size + sha256 verified; an interrupted write is treated as incomplete.
3. **Reconcile first, delete last.** One transition table (committed note ⇒ keep its audio, clear the
   record; expired/discarded ⇒ trash only audio that is opId-owned AND provably unreferenced).
   `unknown` (an episode note could not be read) is never `no`.
4. **Cancel is honest.** Before commit: no note, no coverage, and the message follows the durable state
   (a script is only "kept" if a record exists). At the commit the reporter is made non-cancellable.
5. **The limit is binding before spend.** One automatic shrink, then an interactive run asks (continue /
   shorten / cancel); an automatic run fails with guidance rather than overrun.
6. **Legacy daily audio is coverage only where it was HEARD, and only as far as it was heard.** Provenance
   (a recorded ledger revision for a file that still exists) says what a recording narrated; the reader's
   consumption watermark says what was heard; the coverage is `revision(min(narrated, heard))`, or
   `revision(heard)` when provenance is gone. A recording that merely EXISTS, an embed, and story-memory-off
   all prove nothing, so those days are offered (this was the "catch-up only picks up today" defect: a
   Daily-mode install has an unheard daily audio per day). Days left out because they WERE heard, and a
   still-open day with memory off, are listed in the window (`CatchUpSnapshot.skipped`) with an "Include them
   too" button; an unreadable listening history is flagged (`evidenceDegraded`) and holds back the automatic run.
7. **One TTS authority** (`resolveNewsletterTts`) for the daily audio and the catch-up; in Azure mode
   there is no silent fallback to a personal key.

### The three modes in words, and the waiting state

Dropdown labels are the plain names `On demand`, `Smart daily`, `Daily`; the line under the dropdown says what the
SELECTED mode does. `Daily` is byte-identical (only its label changed). When Smart daily is holding back because an
earlier episode is unheard and days an automatic run would cover are waiting, the window and the status bar say
**"Waiting: your last episode is unheard, N days pending"** and what ends the wait (`deriveWaiting`, `autoPendingDays`
counts closed days only, so the message is always true; every blocking episode is listed).
On screen the status bar shows only a few words ("4 newsletters · 1 to hear"); the whole sentence is its hover text and accessible name.

### Replace an unheard episode (`catchUpReplace.ts`)

"Replace my unheard episode with one fresh catch-up covering everything". **The new episode is made and committed FIRST**
(the old episodes' days are made pending read-only with `excludeEpisodeIds`), then each old note and its audio go to
the user's trash (`fileManager.trashFile`, never permanent), so a failed script or voice can never leave the reader
with neither. One single-flight lock covers generation and retirement. Every episode is judged by `assessReplace`
under the lock and AGAIN right before each trash (direct child of `Catch-up/`, id and audio identity from a fresh read,
not protected, not acknowledged, no operation record naming it, index ready, not playing now, and for `auto` also: no
inbound links, at least 12 h old, played-recently clear, not already retired today). Retirement is reported per file
(note trashed then audio failed is an orphan, never "kept"); a committed replacement is never reported as failed.
Days of the old episode that cannot be made again (`lostDays`) are shown to the person, and an automatic replace refuses them.
**Crash states are all benign** (two episodes, or an inert orphan MP3); no durable retirement record was added on purpose.

### Tidy the superseded daily audio (`catchUpTidy.ts`)

A checkbox, **on by default** when such files exist (product-owner decision), "Also remove the daily audio for these
days (N files, X MB)". It acts only on the files shown (path, size, mtime, narrated revision, brief hash), only after the
episode is saved, only for days its committed note covers, never on the automatic path. Per day: validate, rewrite the
digest's generated listen line to `🎧 **Listen:** Audio removed on <date>` through `applyNoteEdit` (the same documented
narrow `review:false` exemption as the audio cleanup), THEN trash the audio; every precondition (change tracker, identity,
protection) is judged again right before each trash. `catchUpDailyEmbed.ts` is the one definition of "the plugin's embed
line" (exactly one, outside code fences, quotations and HTML comments); a copied or example line fails closed.
**Not built**: tidying on the automatic path; restoring from the trash.

### When I am behind (`newsletterCatchUpWhenBehind`, default `wait`)

`wait` is today's behaviour, byte-identical (`tests/catchUpWhenBehindParity.test.ts`). `replace` (Smart daily only)
replaces the unheard episode automatically at the next fetch when new closed days are waiting and every automatic
condition above is clear. The playback memory (`newsletter-catchup-playback` in `DATA_ONLY_KEYS`) exists only for this: it
is read and written **only while the setting is on** (`playbackTrackingWanted`; the player callback is always bound but
returns before any storage access otherwise). Missing history is UNKNOWN, never safe: an automatic replace needs a full
24 h of uninterrupted observation (`observingSince`, reset on any possible gap: setting off, plugin enabled mid-session, an
unclean exit via `cleanShutdown`, a failed write), a readable store under capacity, and no play in the last 24 h. The live
`probeEpisodePlaying` DOM probe (any mode) additionally blocks a replace of an episode that is playing right now, and an
unidentifiable playing source blocks too. The guarantee is "playback observed by Obsidian on this device".

### Latest episode, Start over, voice retries

- The window's "latest episode" (replay, "include again", the gap line) is the one whose **narrated range ends
  latest** (`findLatestNarratedEpisode`, snapshot `latestNarratedEpisode`), the same authority the gap rule uses.
  Remaking an older range never takes its place. The unheard box still names unheard episodes newest-made first.
- **Start over** re-offers only the unfinished episode's `full` days. A range between them could hold heard days,
  and a late-additions (`delta`) day is still pending by itself; forcing it would retell the whole day.
- A retried voice call is a run phase (`retryingVoice`) and says which attempt it is. Daily audio passes no
  callback and its output is unchanged (`tests/catchUpEpisodeAudio.test.ts`).

### Honest labels

One label, "Open to listen", replaces three buttons that all just opened the note (and closes the window first so the player is
visible); the "Regenerate audio" command in On demand/Smart daily says it applies to daily audio only
(`catchup-daily-only`); one shared note explains **listened** (you played a catch-up episode), **read** (you read a written
brief) and **caught up** (you tell the brief you know every earlier story).

### Menu layout

The newsletter commands are a **Newsletters group inside Capture** (precedent: Create → Write). There is
no sixth top-level stage — the stage vocabulary is shared with settings and CI-enforced. The daily entry
point is the status-bar item `N days pending` (desktop; mobile uses the command), and the settings grew a
"Catch-up audio" sub-heading inside the existing Newsletter section, followed by "Written brief and story
memory" and "Fetching and storage".

### Surface polish

- **Episode note template is versioned by the frozen plan.** A plan made now carries `dayTitles`, and its
  note gets a dated covered list and `cssclasses: [ai-organiser-catchup-episode]` (the stylesheet hides the
  internal `catchup_*` / `aio_type` / `cssclasses` rows and the file-name title, which carries the id, inside
  that class). A draft saved before this has no `dayTitles` and is written with the original template, byte
  for byte. **The file name keeps its id on purpose:** reconcile, Replace, cleanup and listening match the
  file-name id to the frontmatter id (`parseEpisodeName`), and existing episodes use it.
- **"Left out" days are told apart:** `noBriefDates` (a digest exists, no usable daily brief) versus not stored;
  neither is shown once you are caught up.
- **Daily mode previews the catch-up controls switched off** (one host group, every control disabled), so a Daily
  user can see what On demand offers; nothing in it can change a stored value.
- **Check folder** uses `checkMountFolderWithin` (5 s). The abandoned probe stays tracked, the same folder reuses
  it, and at most 3 can be unresolved, so clicks on a dead drive cannot pile up work. The offload itself keeps
  the unbounded check.

### Not built (deliberately)

Chapters (no navigable seek mechanism in the native player), archive-covered, a USD ceiling setting,
automatic multi-part episodes, cross-device locking, and episode retention. (Marking a brief read is the
separate **read signal** below, which is a second channel so reading never suppresses audio.)

### Tests

`tests/{batchProcessorNotice,translatePromptsEscape,offloadLocalMount,catchUpLegacyHeard,catchUpSkipped,catchUpEvidenceDegraded,catchUpWaiting,catchUpReplace,catchUpTidy,catchUpPlayback,catchUpPlaybackTracker,catchUpWhenBehindParity,audioPlayerEnhancer}.test.ts` and
`tests/{newsletterAudioMode,newsletterAudioModeMigration,newsletterLegacyAudioParity,newsletterAudioServiceParity,catchUpCoverage,catchUpSelection,catchUpEpisode,catchUpDraft,catchUpEpisodeAudio,catchUpPrompts,catchUpService,catchUpConsumption,catchUpAudioRemoved,catchUpCleanup,catchUpRuntime,catchUpModalState,newsletterCatchUpModal,catchUpStatusBar,newsletterCatchUpCommands,newsletterCatchUpPicker,newsletterCatchUpSettings}.test.ts`.
The two `*Parity` files are the byte-identical proof for `daily` mode — captured against the unchanged code
before it was refactored.

## Newsletter read signal (the written brief adapts to what was read)

**Plan**: [docs/plans/newsletter-read-signal.md](../plans/newsletter-read-signal.md)

With on-demand audio there is no daily playback signal, so the written brief could not tell which stories the
reader had already consumed. The read signal is a **second, read-only consumption channel**, folded into the
recall join for the **written brief only** and for **prior-day buckets only**. The brief prompt is unchanged:
a read story lands in the already-told lists, and the existing "running stories shrink" rule compresses it.

### Setting (`newsletterReadMode`, default `off`, needs story memory)

| Mode | What counts as read |
|---|---|
| `off` | Nothing collected, nothing used — **byte-identical** (proved by `tests/newsletterReadOffParity.test.ts`, baseline recorded before the feature) |
| `explicit` | The `Mark this newsletter brief as read` command on a digest note |
| `read-through` | The command, plus the Reading-view detector |

A value outside the shipped set is coerced to `off` by `migrateNewsletterAudioSettings`.

### Where things live

- `newsletterReadSignal.ts` — the store (`newsletter-read-briefs`, in `DATA_ONLY_KEYS`) and the pure rules.
  **Credit is by content identity, not revision**: a rendered note carries no revision and a revision number is
  meaningless against another device's ledger. A mark is a `ReadObservation` (the stories parsed from the
  displayed brief block); `buildReadCredit` credits a ledger story only when a displayed story matches it
  (key equality, then the merge's similarity matcher, used only to locate) **and the gist fingerprint is equal**.
  Stored as `[hash(key), hash(gist)]` pairs: no timestamps, titles or text. Two projections per bucket date
  (`keys` = background known, `texts` = exact text seen) feed recall, so a changed gist is `continuing`, never `unheard`.
- `newsletterRecall.ts` — `selectRecall(..., read?)` ORs the read predicates with the heard ones;
  `selectGenerationRecalls` returns `briefRecall` (sees reads) and `audioRecall` (heard-only).
- `newsletterReadSession.ts` — the pure attentive-dwell machine (fake-clock testable).
- `ui/components/briefReadObserver.ts` — the DOM glue (one gated call in the existing markdown post-processor in `main.ts`).

### The two decisions behind one seam each

1. **Scope of effect = prior days.** `READ_CREDITS_CURRENT_BUCKET` / `readAppliesToBucket` in
   `newsletterReadSignal.ts`. A same-day read compressing the afternoon regeneration would leave the reader's own
   note without the stories they read that morning (the digest note is also the day's archive).
2. **Catch-up and podcast audio are read-blind.** `READ_AFFECTS_AUDIO_RECALL` in `newsletterRecall.ts`; the catch-up
   runtime never receives a read state. `tests/newsletterReadCatchUpParity.test.ts` drives the real catch-up path.

### What counts as a read-through (Reading view only)

A session is bound to one **rendered instance** (the view's container): attentive time of
`clamp(2.5 s × stories, 20 s, 120 s)` that accrues only while the page is visible, the window focused, the view is the
**active leaf**, and that container produced activity within 30 s; at least 3 distinct activity bursts; and the last
story of the brief has been on screen. The snapshot comes from `getSectionInfo(el).text` (the whole note the render
came from), never stitched from section callbacks. Dwell is in memory only. The session is a render-scoped
`MarkdownRenderChild`; every commit re-checks eligibility and the **collection generation** (bumped on any mode
change, "Forget what I have read", story memory off and unload) inside the serialized plugin-data write, so a
session that qualified earlier cannot commit after a purge or mode switch. Live Preview and Source never run a
session (the explicit command still works). Leaning toward false negatives is deliberate: a wrongly-read story is
suppressed and the reader never learns they missed it; a wrongly-unread one is merely retold.

### Failure behaviour

`commitReadObservation` / `clearReadState` / `NewsletterService.markBriefRead` return `Result`; a rejected save means
nothing was recorded (a false negative). Multi-device: credit only accumulates and is by hash, so a divergent ledger
cannot credit unseen stories. Backfill: none (use `newsletter-mark-caught-up`).

### Not built

Per-story link tracking, persisted dwell/scroll, reading statistics, a per-story read log with timing, inference from
file history, a checkbox in the note, read-aware catch-up audio, "since you last read" prompt framing, cross-device merge.

### Tests

`tests/{newsletterReadOffParity,newsletterReadSignal,newsletterReadSession,newsletterReadService,newsletterReadCatchUpParity,briefReadObserver}.test.ts`.

## Newsletter Story Memory (consumption-aware) + local-news fairness

**Status**: ✅ Implemented (September 2026)

Three defects in the daily brief, one root cause — what `generateAndInjectBrief` was allowed
to know. It saw only that bucket's newsletters, so a recurring story was retold every day.

### The model: two independent facts, joined purely

"Already told" is a JOIN of what was **published** (ledger) and what was **consumed**
(watermark). Keeping them apart is what makes catch-up expressible at all.

- `newsletterMemoryTypes.ts` — neutral types; everything else imports downward into it.
- `newsletterStoryLedger.ts` (key `newsletter-story-ledger`) — the ledger is derived by
  **parsing the brief we already generated**, so it costs no extra LLM call. `storyKey` is a
  normalised, stemmed token SET (not a slug) so a retitled continuing story still matches.
- `newsletterConsumption.ts` (key `newsletter-consumed-briefs`) — **revision-scoped, never a
  per-bucket boolean.** A live bucket regenerates on every fetch, so a boolean would mark
  stories that arrived *after* the reader listened as heard.
- `newsletterRecall.ts` — `selectRecall`, pure, no I/O. Spans buckets **up to and including**
  the one being regenerated, using its pre-generation snapshot.

### Seven invariants that are each load-bearing

Every one of these was a real defect — four caught in review, three caught only by
BENCHMARKING AGAINST A REAL VAULT (219 stories over 7 days). Changing any of them silently
breaks the feature while tests and lint still pass.

1. **Two revisions per story, not one.** `firstRevision` answers "did it exist when they
   listened" (background); `contentRevision` answers "has it changed since" (update). Within a
   live bucket the merge overwrites the entry, so a single revision makes a *changed* story
   look brand-new and the reader gets it re-explained instead of just the delta.
2. **The merge is a UNION.** A key absent from the new brief is RETAINED. The afternoon brief
   correctly *omits* an already-heard story, and dropping it here would erase the record that
   it was ever told, so tomorrow it would be retold from scratch.
3. **Re-stamp `contentRevision` on a changed gist.** Without it, a new development on an
   already-heard story is born already-consumed and can never be surfaced.
4. **Three-way classification** (`heard` / `continuing` / `unheard`). Two states cannot express
   "knows the background, has an unheard update", so a continuing story either loses its
   update or gets fully re-explained.
5. **Story identity is SIMILARITY, not equality** (`newsletterStoryIdentity.ts`). Exact
   token-set equality caught 2 continuations in 219 real stories; similarity at 0.42 catches 11.
   A continuing story is precisely the case where the headline gains or loses a qualifier
   ("…86 tonnes of gold from the US" vs "…78 tonnes of gold from US and Canada"), so equality
   misses the cases the feature exists for. The threshold sits in a NARROW measured gap —
   weakest true pair 0.444, strongest false pair 0.375 — and `newsletterStoryIdentity.test.ts`
   pins both ends with the real headlines.
6. **`heard` renders TITLE-ONLY, and `cap()` is charged for what is RENDERED.** Charging every
   list for its gists truncated a week of memory to 12 of ~150 entries — the model saw 8% of
   what the reader had heard, so a story running all week never entered the window and the
   feature looked inert. If the render ever adds the gist back, the budget becomes fiction.
7. **Memory entries carry their DATE, and length scales with how many dates a story spans.**
   This is the only mechanism that compresses a big running story, because nothing else can:
   the Iran conflict ran 7 days as bank sanctions → munitions → strikes → Hormuz → bases in
   Jordan, headlines sharing almost no words. Entity threading was tested and REJECTED — it
   groups Iran correctly but merges 17 unrelated Anthropic stories, and a false merge silently
   suppresses real news the reader can never know they missed.

Ordering is fixed: **read recall → build prompt → synthesise → post-process → record the new
revision.**

### The prompt is not trusted for global properties

Two defects appeared in real generated output. **Measured** (simulation reports raw model
output alongside the post-processed brief, so the two layers can be told apart):

| Defect | Prompt rule alone | Needs the code guard |
|---|---|---|
| Memory label as a source, `(Sources: continuing)` | **fixed** — 0 in raw output both days | no |
| Same story under a topical heading AND "Closer to home" | **not fixed** — 2 duplicates in raw output | **yes** |

The label leak was cured by RENAMING the sections (`THEY_MISSED_THESE_ENTIRELY` etc.) so they
cannot read as a newsletter name — a catch-up story comes from the ledger, not from today's
newsletters, so it has no source and the model was filling the slot with the nearest label it
could see. Do not rename them back to something source-shaped.

De-duplication is still doing real work every run, and **prefers the home-region copy**: that
section renders last, so a keep-the-first rule would always discard the local placement and
undo the section's purpose.

General lesson, now with evidence on both sides: a rule about LOCAL wording (what may appear in
one field) is followed; a rule about a GLOBAL property of a long document ("never repeat a story
anywhere") is not. Guard the second kind in code.

### Benchmarks read the live vault

`tests/bench/newsletter*.bench.test.ts` measure against real vault content rather than
fixtures, which is how invariants 5-7 were found. `newsletterSimulation.bench.test.ts` replays
chosen days through the real prompt and the user's own model (`NL_SIM=1`, costs LLM calls);
the others are free and deterministic. Re-run them rather than trusting the numbers quoted here.

### Consumption signals

- **Audio**: `audioPlayerEnhancer` measures coverage from the media element's `played`
  TimeRanges. A scrub to the end plays nothing and extends no range, so it does not count.
  The signal consumes **the revision that recording was rendered from** (`bucket.audio[name]`,
  stamped from a revision captured BEFORE the podcast/TTS pipeline starts) — never the current
  one, which could mark unheard afternoon stories as heard.
- **Manual**: `newsletter-mark-caught-up`, single-flight, shares
  `resolveCatchUpTargetDate` + the notice formatter with the settings button.
- An **unparseable brief** sets `parseFailedAt`: stories are preserved (no data loss) but the
  bucket is EXCLUDED from recall until a successful parse, so drift degrades to today's
  behaviour rather than asserting stale memory.

### Local-news fairness

`newsletterHomeRegion` (default `''`, so unconfigured installs are byte-identical) adds a
"Closer to home" heading, exempts local stories from the multi-source priority rule, and
orders the trimmer's drop pass `(local ASC, length ASC)` — every non-local source is exhausted
before the first local one, because length-only ordering dropped the shortest first, which is
exactly the shape of a local paper.

**Aliases are matched as complete phrases; there is NO automatic word splitting.** Splitting
"New York" yields the token "new", which whole-word-matches nearly every newsletter — every
source would be flagged local and the protection would degenerate into none.

### Persistence (fixes a latent lost-update)

`src/core/pluginDataStore.ts` is the ONLY module that calls `plugin.saveData`. Obsidian's
`saveData` writes the WHOLE object, so separate keys give no isolation — six unserialised
writers shared it, and `this.settings` carried a load-time snapshot of the newsletter data
keys, so a settings save after a fetch rolled back seen-ids.
- `saveSettingsData` is **replacement-based**, preserving only `DATA_ONLY_KEYS`. An overlay
  would resurrect every legacy key a migration deletes, silently disabling migrations.
- `updatePluginData`'s mutator returns `{changed}`, so a no-op decided inside the lock skips
  the write.
- Two ESLint guards enforce it. **They are COMPOSED from named fragments, and the broad block
  is declared FIRST**: flat config *replaces* a rule value rather than merging it, and adding
  the plugin-data guard silently disabled all four note-edit write-seam selectors for the
  command layer. `tests/eslintGuards.test.ts` asserts the EFFECTIVE rule per file, which is
  the only way to observe that.

### Tests
`tests/{pluginDataStore,newsletterStoryLedger,newsletterStoryIdentity,newsletterConsumption,newsletterRecall,newsletterPrompts,briefPostProcess,briefAudioResolver,audioPlayerEnhancer,eslintGuards}.test.ts`.
The catch-up matrix in `newsletterRecall.test.ts` is the one to read first;
`newsletterStoryIdentity.test.ts` is the one that will fail if the threshold is nudged.

**Plan**: [docs/plans/newsletter-story-memory-local-news.md](../plans/newsletter-story-memory-local-news.md)

### Tests
- `tests/newsletterServiceIntegration.test.ts` (27 tests): fetch pipeline, seen-ID dedup, two-phase confirmation, HTML detection, key links extraction, hit-limit flag

**Plan**: [docs/completed/newsletter-digest-plan.md](../completed/newsletter-digest-plan.md)


### Claude web search: date range (llm-option-fidelity D7)

The `web_search` tool takes no date window, so a requested `dateRange` (`recent` = 7 days, `year` = 365, the same windows Tavily and Bright Data use) is applied by `ClaudeWebSearchAdapter` to the **returned result list** from `page_age` (`src/services/research/dateRangeFilter.ts`: ISO-8601 and "Month D, YYYY" only; anything else is *undated*). The boundary is inclusive at UTC-day granularity. **Undated results are kept and counted, never dropped.** The adapter returns a typed `SearchConstraintReport` (`applied` | `partial` | `unsupported`, `undatedCount`, `filteredCount`); it is merged across continuations (orchestrator) and across queries and providers (`ResearchSearchService.takeConstraintReports()`), and `ResearchModeHandler` shows one line. **The written synthesis is generated by the model and is not date-limited**, and the line says so. `maxResults` is already enforced downstream in `researchSearchService`; there is no second cap.
