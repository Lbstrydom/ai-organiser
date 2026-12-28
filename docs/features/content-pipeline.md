# Content Pipeline & Note Writes

> Subsystem detail moved out of [AGENTS.md](../../AGENTS.md) so the canonical
> context file stays invariant-sized. AGENTS.md keeps the one-line stub and the
> load-bearing rules; the operational depth lives here.

How external content becomes note content, and the single seam every command write goes through: extraction, chunking, translation, integration, digitisation, export, and the reviewed-edit write path.

---

## Document Extraction System

**Status**: ✅ Implemented (January 2026)

### Overview

Centralized document detection and extraction supporting Office documents (docx, xlsx, pptx), text formats (txt, rtf), and PDFs across Minutes, Multi-Source Summarization, and NotebookLM features.

### Core Components

**Constants** (`src/core/constants.ts`):
- `EXTRACTABLE_DOCUMENT_EXTENSIONS`: ['docx', 'xlsx', 'pptx', 'txt', 'rtf']
- `ALL_DOCUMENT_EXTENSIONS`: ['pdf', ...EXTRACTABLE_DOCUMENT_EXTENSIONS]
- `DOCUMENT_EXTENSIONS_WITH_DOTS`: For file detection with dots

**Document Extraction Service** (`src/services/documentExtractionService.ts`):
- `extractText(file)`: Extract from vault files (Office formats through officeparser via `officeParsing.ts`; PDFs through Obsidian's pdf.js)
- `extractFromUrl(url, onProgress?)`: Download and extract from external URLs (HTTPS only)
- `canExtract(file)`: Check if file type is supported
- RTF parsing with hex/unicode decode and readability validation
- TXT direct read support

**Content Extraction Service** (`src/services/contentExtractionService.ts`):
- `extractDocumentContent(item)`: Unified extraction for vault and external documents
- Handles `isExternal` flag for URL-based documents
- Returns `ExtractedContent` with success/error status

**Embedded Content Detector** (`src/utils/embeddedContentDetector.ts`):
- `detectEmbeddedContent()`: Detect documents in note content
- `classifyUrl()`: Classify external URLs including document URLs
- `getExtractableContent()`: Filter for extractable items including documents

### Feature Integration

**Minutes** (`src/ui/modals/MinutesCreationModal.ts`):
- Context Documents section with inline truncation controls
- Settings: `oversizedDocumentBehavior`; the limit is `documentChars(maxDocumentChars)`: at least 100000 characters, more for somebody who had set more (no row)
- Bulk "Apply to all" for multiple oversized documents

**Multi-Source** (`src/ui/modals/MultiSourceModal.ts`):
- Documents section between PDFs and Audio
- Detection from note content and manual input
- Settings: `multiSourceOversizedBehavior`; the limit works as for minutes (`multiSourceMaxDocumentChars`)

**NotebookLM** (`src/services/notebooklm/sourcePackService.ts`):
- `detectLinkedDocuments()`: Find linked documents in selected notes
- Display in export preview modal

**Kept for later**: "Work in what I kept" reads linked documents the same way -> [Kept for later](#kept-for-later).

### SOLID/DRY Patterns

**Centralized Constants** (`src/core/constants.ts`):
- `DOCUMENT_CHARS = 100_000` in `src/core/fixedValues.ts`: the limit of one document, for minutes and for several sources
- `TruncationChoice`: Type alias for 'truncate' | 'full' | 'skip'
- `OversizedBehavior`: Type alias for 'ask' | 'truncate' | 'full'

**Unified UI Text** (`src/ui/modals/MinutesCreationModal.ts`):
- `getTruncationOptions(t)`: Single source for truncation labels/tooltips
- Returns `Record<TruncationChoice, {label, tooltip}>` for DRY dropdown rendering

**Dependency Injection** (`src/ui/modals/MinutesCreationModal.ts`):
- `MinutesModalDependencies` interface for optional service injection
- Services: `minutesService`, `dictionaryService`, `documentService`
- Supports testability without modifying production code

**Key Patterns**:
- **DRY Extensions**: All extension checks use constants from `constants.ts`
- **DRY Limits**: Use `documentChars(own)` from `src/core/fixedValues.ts`
- **DRY UI Text**: Truncation labels/tooltips via `getTruncationOptions()` helper
- **DIP**: Modal services injectable via `MinutesModalDependencies` interface
- **HTTPS Only**: External URLs must use HTTPS (security requirement)
- **Inline Truncation**: Gestalt proximity - controls next to affected documents
- **Graceful Errors**: RTF validation catches complex formatting, shows user-friendly message

## Summarising a PDF

`summarizePdfWithFullWorkflow` (`commands/summarizeCommands.ts`) is the one path for Summarise: window, right-click, several sources and web links.

- **Where it is** (`utils/pdfSource.ts`): vault, a file on this computer (read with `fs`, never written or copied; desktop only) or an address (read in memory, nothing saved). A Google Drive file link is asked for the file itself; a reply that is not a PDF has its own guidance code.
- **Whole or in parts** (`services/pdf/pdfSummaryReader.ts`): up to 20 MB and 30 pages goes whole, as one document request. Otherwise Obsidian's pdf.js draws each page and takes its text, and parts of at most 20 pages go to the same company. Every page is in exactly one part or is named as missing, in a callout built in code that no model sees.
- **Limits behind the numbers** (vendor documentation, 27 Dec 2026): Claude API 128 MB and 600 pages per request (100 under a 1M context), Microsoft Foundry 32 MB, Gemini 50 MB and 1,000 pages per PDF.
- **Short summary on top, details folded** (`utils/pdfSectionFolds.ts`): when a PDF was read in parts and the short summary came back whole, code folds each `##` section under its title in a `[!aio-section]-` block. `toModelText` and `preprocessMarkdown` open them again (`unfoldSections`), so search, models, read aloud and export see plain headings. No summary, or a cut-off one: the sections stand open.
- **Cancel** ends the run at once; a request already sent cannot be recalled and may be charged.
- Translate, chat and minutes still read a PDF whole, up to 20 MB.

## Large-Content Ingestion — Quality-Aware Chunking

**Status**: ✅ Implemented (April 2026)

**Plan**: [docs/completed/large-content-ingestion.md](../completed/large-content-ingestion.md)

Replaces scattered `isContentTooLarge` checks + flat map-reduce summarization with a quality-aware chunking pipeline. Fixes the "2-hour meeting crashes" user report by bumping `CHUNK_TOKEN_LIMIT` from 6000 → 12000 (halves call count for long meetings) and introducing hierarchical map-reduce for non-minutes content.

### Key components

| File | Purpose |
|---|---|
| [src/services/contentSizePolicy.ts](../../src/services/contentSizePolicy.ts) | Single source of truth for quality thresholds (40K/48K/192K chars per content type) + fast-model capability check + `estimateCharsPerToken()` heuristic (Latin/CJK/code) |
| [src/services/chunkingOrchestrator.ts](../../src/services/chunkingOrchestrator.ts) | Generalised hierarchical map-reduce with rolling `continuationContext` between chunks + per-chunk error isolation (no `[Error summarizing section N]` markers in output) |
| [src/core/constants.ts:64](../../src/core/constants.ts#L64) | `CHUNK_TOKEN_LIMIT = 12_000` (bumped from 6000) |
| [src/services/minutesService.ts:111-125](../../src/services/minutesService.ts) | `EXTRACTION_OPTIONS.maxTokens = 8192` (up from 4096); `MERGE_OPTIONS.maxTokens = 12288` (up from 4096); `overlapChars = 1000` (up from 500) |
| [src/commands/summarizeCommands.ts:1615,1676,2094](../../src/commands/summarizeCommands.ts) | Quality-threshold auto-chunking: URL / text / audio transcripts above ~40K chars auto-route to `summarizeInChunks` instead of one-shot |

### Chunking strategy by content type

| ContentType | Auto-chunk above | Hierarchical reduce above |
|-------------|-----------------|--------------------------|
| `summarization` | 40 000 chars | 120 000 chars (4+ chunks) |
| `minutes` | 48 000 chars | 192 000 chars (4+ chunks) |
| `document` | 40 000 chars | 120 000 chars |

### Fast-model routing

When `useHaikuForFastTasks = true` AND provider is `claude`, map-phase calls use `latest-haiku` (cheap + fast); reduce-phase uses the main model. Non-Claude providers fall back to main model for both phases (graceful degradation).

### Tests

- `tests/contentSizePolicy.test.ts` — 21 tests (assessment, threshold resolution, fast-model gating, char-per-token heuristics)
- `tests/chunkingOrchestrator.test.ts` — 10 tests (map/reduce flow, continuation context, per-chunk error isolation, hierarchical batching, single-chunk short-circuit)

## Smart Digitisation & Multimodal Architecture

**Status**: ✅ Implemented (February 2026)

### Overview

Unified multimodal pipeline, image processing, smart digitisation of handwritten notes/whiteboards/diagrams, built-in sketch pad, and media compression with vault replacement. Five phases delivered on branch `claude/smart-digit-plan-O4GpF`.

**Full plan**: [docs/completed/smart-digitisation-plan.md](../completed/smart-digitisation-plan.md)

### Multimodal Architecture (Phase 1)

**Adapter pipeline** (`src/services/adapters/`):
- `ContentPart` type: `text | image | document` content parts
- `MultimodalCapability`: `'text-only' | 'image' | 'document' | 'image+document'`
- `formatMultimodalRequest()` on adapters: Claude, Gemini, OpenAI override; others inherit text-only default
- `sendMultimodal()` on `CloudLLMService`: Unified method replacing `analyzeImage`, `summarizePdf`, `analyzeMultipleContent`
- Strict capability validation: Returns error for unsupported media types (no silent drops)
- `extractTextFromParts()` in `src/utils/adapterUtils.ts`: Safe text extraction from `ContentPart[]`

### Image Processing (Phase 2)

**ImageProcessorService** (`src/services/imageProcessorService.ts`):
- Canvas 2D pipeline: load → detect format → convert → resize → compress → base64
- Format conversion: BMP/TIFF/AVIF → JPEG, SVG → PNG (via canvas rasterisation)
- HEIC: Not supported in-plugin (throws with guidance to set iPhone to "Most Compatible")
- MIME validation with `VLM_NATIVE_IMAGE_FORMATS` whitelist
- `processImage(file, options)` → `ProcessedImage` with dimensions, sizes, conversion flags
- `replaceOriginal(file, processedImage)` → backlink-safe vault replacement via `fileManager.renameFile()`

### Smart Digitisation (Phase 3)

**VisionService** (`src/services/visionService.ts`):
- `digitise(file)` / `digitiseWithImage(file)`: Image → VLM → structured markdown + Mermaid
- `canDigitise()`: Provider capability check (returns false for local/text-only providers)
- `findNearestImage()`: Cursor-aware image embed detection (±3 lines)
- `resolveImageEmbed()`: Wiki-link image resolution via vault API

**Digitise Prompts** (`src/services/prompts/digitisePrompts.ts`):
- 5 modes: `auto | handwriting | diagram | whiteboard | mixed`
- XML-structured prompts with `<task>`, `<requirements>`, `<output_format>` sections
- Outputs: `## Extracted Text` (markdown), `## Diagram` (mermaid), `## Uncertainties`

**VisionPreviewModal** (`src/ui/modals/VisionPreviewModal.ts`):
- Split layout: source image | rendered markdown+mermaid output
- Actions: Discard (mod-warning) | Copy to Clipboard | Insert Below (mod-cta)
- Component lifecycle with `component.unload()` cleanup

**Commands** (`src/commands/digitisationCommands.ts`):
- `digitise-image`: Cursor-aware image detection, single/multi image picker
- Context menu entry for image embeds (cursor-position-based, not selection-based)

### Built-in Sketch Pad (Phase 4)

**SketchPadModal** (`src/ui/modals/SketchPadModal.ts`):
- Canvas 2D drawing surface with `perfect-freehand` (1.2 KB, pressure-sensitive strokes)
- For a whole call: **Next page** saves and starts a fresh one; closing or hiding the window saves. Every stroke goes to a draft in this device's
  storage within 400 ms (`sketchDraft.ts`, one per page), and a page left unfinished by a crash is finished at the next start
- After a pen touched the page, fingers pan and a resting palm draws nothing
- Pointer Events API: pressure, tilt, `pointerType` discrimination
- `touch-action: none` prevents iPadOS Scribble interference
- Toolbar: colour picker (black/blue/red), pen width (thin/med/thick), undo/redo/eraser/clear

**StrokeManager** (`src/services/sketch/strokeManager.ts`):
- Stroke-level undo/redo stack
- Eraser: distance-based hit test against stroke bounding boxes
- `getStrokes()` returns shallow copies (immutable external interface)
- Undo covers Clear and the eraser

**Sketch page** (`src/services/sketch/sketchPage.ts`): the strokes travel inside the PNG (chunk `aiSK`, gzip, bounded on reading), so a saved page can be
opened and written on again on any device. `sketchStart(path)` gives the time a page was begun, from its name; the meeting pipeline relies on it.

**Writing on any picture**: PNG, JPEG, WebP or BMP. The original is never changed: a copy `<its full name> written-<ms>.png` is made beside it, with the
strokes inside, and takes the original's place in the note. `writtenOn(path)` gives the original and the time. Only a file with strokes in it is ever
written over. A large picture is fitted to the window; over 100 million pixels is refused (`sketch-picture-too-large`).

**One page on two devices** (`sketchMerge.ts`, `pageWatch.ts`): every stroke has a random key, and a page also keeps the keys of erased strokes, so two
versions join as all strokes of both without what either erased. Read again before each save, when the file changes under an open pad, and 3 s
after a sync changes a page this device wrote, or puts a conflict copy beside it. Strokes this device saved stay in its local storage for 14 days
(at most 2 MB), so a sync that keeps only the other version loses none; that device has to be opened again within that time.

**SketchExport** (`src/services/sketch/sketchExport.ts`):
- One queue saves pages in turn: the picture first (`assertWritable`), then its embed
- `canvas.toBlob()` → `vault.createBinary()` → embed `![[sketch-*.png]]` in note
- "Done & Digitise" button: saves + digitises in one step

**Commands** (`src/commands/sketchCommands.ts`):
- `new-sketch`: Opens SketchPadModal, saves PNG, embeds in current note; on a phone or tablet also a pen in the note's header
- A pen in the top left corner of every picture (always on touch, on hover with a mouse), also **Write on this picture** / **Write on this page** in the
  right-click and long-press menu. A tap elsewhere on a picture does what it did; a page of the pad opens by a finger or pen anywhere

**Settings**: `sketchOutputFolder`, `sketchAutoDigitise`, `sketchDefaultPenColour`, `sketchDefaultPenWidth`

### Media Compression (Phase 5)

**CompressionConfirmModal** (`src/ui/modals/CompressionConfirmModal.ts`):
- 3-action modal: keep original / replace with compressed / delete file
- `CompressionChoice`: `{ action: CompressionAction }` where `CompressionAction = 'keep-original' | 'keep-compressed' | 'delete'`
- `compressedSizeBytes` optional — modal adapts title and hides compress button when no compression available
- Used after digitisation (images) and after transcription (audio via `audioCleanupService`)

**Image compression** (`src/services/imageProcessorService.ts`):
- `replaceOriginal()`: `vault.modifyBinary()` + `fileManager.renameFile()` for backlink safety
- `getEstimate()`: Pre-processing size estimation for UI

**Audio cleanup** (`src/services/audioCleanupService.ts`):
- `offerPostTranscriptionCleanup()`: Shared post-transcription cleanup for all audio paths
- Respects `postRecordingStorage` policy setting
- Auto-actions for `keep-compressed` and `delete` policies; modal shown for `ask`

**Audio compression** (`src/services/audioCompressionService.ts`):
- `replaceAudioFile()`: Backlink-safe audio vault replacement

**Settings**: `offerMediaCompression` (`'always' | 'large-files' | 'never'`), `mediaCompressionThreshold` (image-scoped); `postRecordingStorage` (`'ask' | 'keep-original' | 'keep-compressed' | 'delete'`) for audio cleanup

### Digitisation Settings

**DigitisationSettingsSection** (`src/ui/settings/DigitisationSettingsSection.ts`):
- `digitiseDefaultMode`; pictures are sent at 1536 px and quality 0.85 (`FIXED`)

**SketchSettingsSection** (`src/ui/settings/SketchSettingsSection.ts`):
- `sketchOutputFolder`, `sketchAutoDigitise`, `sketchDefaultPenColour`, `sketchDefaultPenWidth`

## Multi-Source Translation

**Status**: ✅ Implemented (January 2026)

Translate note content and external sources (URLs, YouTube, PDFs, documents, audio) into 20+ languages.

**Smart Dispatch**: Selection → translate selection; no selection + sources → multi-source modal; no selection + no sources → translate note.

**Key Files**:
- `src/commands/translateCommands.ts`: Smart dispatch + multi-source orchestrator
- `src/services/apiKeyHelpers.ts`: Shared YouTube/audio API key resolution (DRY extraction)
- `src/services/pdfTranslationService.ts`: Shared PDF provider config (DRY extraction)
- `src/ui/modals/MultiSourceModal.ts`: Parameterized for both summarize and translate modes

**Patterns**: Modal reuse via config, sequential processing with error isolation, content chunking, privacy consent gating, wikilink + URL source cleanup after processing.

**Cut-off replies** (a `max_tokens` / `length` stop reason, `services/adapters/truncation.ts`; both services report `truncated`): a partial translation is never written. A text chunk is halved and retried (up to 3 levels). A multimodal PDF is asked for again with the model's full output limit (`getModelOutputLimit`, 10-minute timeout); if that does not finish, the extracted text is translated in parts, and with no text the source fails with `translation-truncated`.

## Kept for later

A note keeps research beside the person's own thinking: links, files and texts stand under `## Kept for later` at its end until the person works them in. Both actions belong to the feature `smart-note`.

**The section** (`src/utils/keptSection.ts`, the only reader of these headings):
- `## Kept for later` is written; `## Pending Integration`, the former name, is still read, and a note that has it goes on using it.
- One scanner reads headings (`#` and underlined), code blocks, dividers and line ends, so a heading in a code block is text and CRLF stays CRLF. No heading is written without something under it, and the last kept thing takes its heading along.
- **What is kept is not the person's own view.** `withoutKept` cuts it out of what an AI or an index is given; it is the last step of `toModelText`. A new reader of note text goes through that function (`tests/noteTextSeams.test.ts`).
- `## References` written by the person is kept; sources go below its heading, each once.

**Keep for later** (`add-to-pending-integration`, `KeepForLaterModal`): one window for a text, an address, a file or the marked words, for this note or another one. "This is my next step" writes one `Next: ...` line at the top instead, and replaces the old one only when it is still the one that was shown. The former command ids (`REPLACED_IDS` in `actionRegistry.ts`) still work for a hotkey and are not offered in the palette.

**Add to a note**, in the filing window and the capture review, puts a short capture here too, or a link to a longer one -> [inbox-sweep](inbox-sweep.md).

**Work in what I kept** (`integrate-pending-content`, `src/commands/integrationCommands.ts`):
1. `WorkInModal`: a tick per kept thing before anything is read or sent, to whom it goes, and the other places, form, length and style folded away.
2. `readKept` (`services/keptForLater/workInReading.ts`): consent per company, then each link by itself, with a reason for each that could not be read. A note that is only named in a text is not sent.
3. `buildWorkInPrompt`: the AI answers with separate additions, each with the words of the note it belongs to. **It never returns the note**, so the person's sentences cannot change. The standard length is the key points, in proportion to the note (`detailOf`); the other places keep "everything".
4. `WorkInReviewModal`: nothing is in the note before "Add to my note". Each addition has a tick and its place; a contradiction is written as a box below the sentence it speaks against, which stays. The texts are drawn by `drawDraft` (`ui/components/draftPreview.ts`): they may come from a web page, so nothing in them is fetched, run or hidden while they are only a preview; Copy gives the Markdown.
5. `addBelow` puts the texts between whole blocks (never inside a paragraph, list, table, quote or code block). When a place is gone it refuses, and the window shows the new places.
6. `settle` decides what leaves the section: only a thing that was read and sent whole and whose addition was accepted, or one the person takes out. A question stays as an entry of its own.

An answer that is not in the agreed form is offered as one text for the end, and takes nothing out. The places "at the end", "at the cursor", "in boxes" and "written anew" work as before on the ticked things only; the last two still go through the reviewed edits.

## Summary Result Preview Modal

**Status**: ✅ Implemented (January 2026)

Preview modal for all summary insert functions with insert/copy/discard actions.

**Key Files**:
- `src/ui/modals/SummaryResultModal.ts`: Modal with MarkdownRenderer preview
- `src/ui/resultWindow.ts`: `showResultOrInsert()`, the one loop behind the window

**Patterns**: Action-based return type, ESC-safe `onClose()` fires discard, metadata gated on cursor action only, scrollable `.ai-organiser-summary-preview` CSS.

## Document Export & Theme

**Status**: ✅ Implemented (March 2026)

### Overview

Export notes as PDF, Word (.docx), or PowerPoint (.pptx) with configurable theme. Users set a default colour scheme, font family, and body font size in settings; the theme applies uniformly across all PPTX and DOCX exports.

### Core Components

**Export Service** (`src/services/export/exportService.ts`):
- `ExportService.exportNotes(config)`: Orchestrates single/multi-note export to PDF, DOCX, PPTX
- `ExportConfig.theme?: ExportTheme`: Forwarded to both generators

**PPTX Generator** (`src/services/export/markdownPptxGenerator.ts`):
- `ExportTheme` interface: `primaryColor`, `accentColor`, `sectionBg`, `bodyColor`, `fontFace`, `fontSize`
- `COLOR_SCHEMES`: 5 preset palettes (navy-gold, forest-amber, slate-coral, burgundy-champagne, charcoal-sky)
- `resolveTheme()`: Pure function mapping scheme name + custom overrides to full `ExportTheme`
- `generatePptx()`: Markdown → slides (H1/H2 splits), themed headings/body/tables
- `generatePptxFromDeck()`: Structured `DeckModel` → themed slides with types (title/section/content/closing)
- Colour math helpers: `darkenHex()`, `lightenHex()` for custom scheme derivation

**DOCX Generator** (`src/services/export/markdownDocxGenerator.ts`):
- `DocxOptions.fontFace` / `DocxOptions.fontSize`: Override defaults (Calibri/11pt)
- Body text uses half-points (`pt × 2`); headings retain proportional constants

**Export Modal** (`src/ui/modals/ExportModal.ts`):
- Builds theme from settings via `resolveTheme()` and passes to `exportNotes()`

### Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `exportColorScheme` | `'navy-gold'` | Preset palette or `'custom'` |
| `exportPrimaryColor` | `'1A3A5C'` | Custom primary hex (headings, title bg) |
| `exportAccentColor` | `'F5C842'` | Custom accent hex (bars, table headers) |
| `exportFontFace` | `'Noto Sans'` | Font family for exports |
| `exportFontSize` | `14` | Body font size in points (10–18) |

Settings UI: `src/ui/settings/ExportSettingsSection.ts` — colour scheme dropdown with inline colour swatch preview, native colour pickers for custom mode, font dropdown, font size slider with `setDynamicTooltip()`.

## Note-Edit Write Seam (command-layer-hardening, Clusters A+B+C)

**Status**: ✅ Complete (June 2026) — Clusters A (write seam) + B (hygiene) + D2 (additive summary) + **C (multi-source decomposition)**.

The command layer mutates notes through **one write seam** instead of scattered
`editor.setValue`/`replaceSelection`/`replaceRange`/`insertAtCursor` calls — closing a
silent-data-loss class (a long async pipeline writing to a stale/changed editor buffer).

### Core components (`src/services/noteEdit/`)
- `applyNoteEdit.ts` — `applyNoteEdit(plugin, target, opts): Promise<Result<void>>`, the ONLY way the command layer mutates a note. **Compare-and-commit**: re-resolves the file captured at command start, optionally shows the Reviewed Edits modal, then commits via `NoteWritePort`. `captureSnapshot(view)` / `captureSnapshotFromEditor(app, editor)` snapshot `{filePath, baseline, cursorAnchor, selection}` at command start. A command that waits and then writes more than once holds the note with `holdNote(app, view)`: a tab keeps its `Editor` when another note is opened in it, so an editor asked after a wait can answer for another note (`tests/lateWrites.test.ts`). A result that comes after a wait or from a window is written with `writeResult(plugin, into, text, steps, said)` (`src/ui/resultWindow.ts`): it changes the held note wherever the person is by then, and a text that cannot be written is copied, or stays in a window when the clipboard refuses it. A rewrite (`replaceBody`, `replaceMain`) also refuses when the text it was asked about has changed. `tests/lateWriteSites.test.ts` lists every place that still writes straight into an open editor, each with the reason why it is safe, and fails on a new one. `EditTarget` is a discriminated union — `full-replace` (rewrite, **strict baseline gate**: aborts + copies result to clipboard on concurrent edit), `range-replace`/`cursor-insert` (content-anchor relocation, **degrade-to-append** when absent OR ambiguous), `append`, `composite` (additive recompute against live content — **no baseline gate**, so a concurrent keystroke can't discard the result, G2). §5 failure-matrix Notices are i18n'd (`t.messages.note*`).
- `noteWritePort.ts` — the ONLY module that calls `editor.replaceRange`/`vault.process`/`vault.modify` for command writes. Turns a full candidate into a **minimal common-prefix/suffix diff** (`minimalEdit`) applied as one undo/cursor-safe editor transaction when the note is open for editing in **any** visible leaf (split-pane safe), else `vault.process`. A leaf in Reading view does not count: Obsidian never saves its hidden editor, so a write there reports success and is lost (2026-12-15, a meeting summary). Text typed just before the switch is kept: Obsidian saves it while switching, before `getMode()` reports `preview` (checked in the real app, writes from 5 ms to 2.5 s after the switch). Known limit: a write in the same tick as the switch still goes to the editor and is lost. The vault write aborts by **throw** so a rejected write leaves mtime intact (`vault.modify` fallback pre-1.4). Never throws — typed `Result.err` on any failure (incl. a CodeMirror throw). **The editor write checks its own result** (2026-12-19): in Live Preview with properties shown, a `replaceRange`, `editor.transaction` or plain `cm.dispatch` that deletes inside the frontmatter is dropped silently (no error, text unchanged; measured in the real app), so after the edit `getValue()` is compared with the intended text, the same minimal edit is dispatched again on the editor's `cm` with `filter: false` (undo, cursor and folds kept), then `setValue`, and a write that still did not land is `write-failed`, never ok.
- `noteMutation.ts` — pure-string composition (`NoteMutation` fluent builder + `cleanupSourcesText`/`addReferenceText`/`ensureStructureText`/`replaceMainContentText`/`insertBeforeTrailingSectionsText`/`insertAtAnchorText`/`replaceAnchoredSelectionText`). Reuses existing **pure** exports from `noteStructure.ts` (`formatSourceReference`, `findSectionInText`, header constants) + `sourceDetection.removeProcessedSources`. **Body-only** — frontmatter stays on the existing `fileManager.processFrontMatter` path (no hand-rolled YAML).

### Key patterns
- **An inserted block stands alone** (`src/utils/blockInsert.ts`, `standaloneBlock`): a block inserted at a cursor gets one blank line against text on either side (existing blank lines count, none are added to them) and a trailing newline at end of file; indentation before the cursor never indents the block (the insert moves to the line start); a block opening with `---` is kept off line 1. The write seam applies it through `insertBlockAtAnchor` / `cursor-insert` with `block: true`, including the degrade-to-append path; editor callers that write in the turn of the click use `insertAtCursor` / `replaceSelectionWithBlock` (`editorUtils.ts`). Callers pass the bare block, never their own padding. Without `block`, `cursor-insert` is verbatim (inline links).
- **ESLint guard** (`eslint.config.mjs`, `no-restricted-syntax`): direct `editor.setValue/replaceSelection/replaceRange`/`insertAtCursor`/`vault.modify` are forbidden in `src/commands/{chat,digitisation,integration,smartNote,summarize,translate}Commands.ts` + `src/services/multiSource/**` — they must route through `applyNoteEdit`. `src/services/noteEdit/**` owns the commit and is exempt.
- **Additive multi-source summary (D2)**: the multi-source summary **appends** + cleans up processed source links (preserving the user's body) rather than replacing the body. Single-source inserts are `cursor-insert`; full-note/multi-source translate rewrites are `full-replace` (baseline-gated).
- **Cluster B hygiene**: temp `CloudLLMService` (PDF provider override) disposed in `finally` (`pdfTranslationService`, `contentExtractionService`, `summarizeCommands`); chunked map-reduce egress wrapped in `withForeground`; RAG failure logs via `logger`.

### Cluster C — multi-source decomposition (`src/services/multiSource/`)
`handleMultiSourceResult` decomposed into three collaborators; `summarizeCommands` is now a thin adapter (snapshot → flatten sources → orchestrate → format → `applyNoteEdit`):
- `multiSourceOrchestrator.ts` — `MultiSourceOrchestrator.run(sources, opts)` runs the per-source `detect→extract→transcribe→summarize` pipeline, **error-isolated per source**, returns `Result<BatchResult<SourceOutcome>>` (`BatchResult`/`BatchError` live in `core/result.ts`, D5). Editor-free. Constructed with **narrow function seams** (`summarizeContent`/`summarizePdf`/`extractDocument`) + `plugin` + `notify` + `onAudioCleanup` — a documented deviation from the plan's literal `{facade,pdfService,documentService}` DI that breaks the orchestrator↔command import cycle AND avoids relocating large dependency tails (M2). LLM-summarize egress is gated via the injected seams; `opts.signal` threads into the direct `summarizeText` calls (G1). Cancelled run → `err('aborted')` (no partial write); credential fetch wrapped in `safeFetch` (degrade to null, G3); lazy `initVision()` runs inside `processImage`'s try/catch (G2).
- `summaryInsertion.ts` — formats the `## Summary` body (single / LLM-synthesis / headers-fallback) + the "Sources Processed" checklist (+ `buildFailureChecklist`); owns `buildSynthesisPrompt`. Pure except the injected synthesize seam; newline-sanitises checklist titles (G3); skips synthesis when 0 summaries (G2).
- `sourceMetadataWriter.ts` — `deriveCleanupTargets` (which processed links/embeds to strip) + `addSourceReferences` (References contributions). Pure.
- `summarizeTypes.ts` — `PdfSummarization{Result,Options}` extracted here to break the import cycle.

### Tests
`tests/{applyNoteEdit,noteWritePort,noteMutation}.test.ts` (39) + `tests/multiSourceOrchestrator.test.ts` (16: per-source isolation, BatchResult shapes, progress, abort/G1, credential-isolation/G3, vision-isolation/G2, signal-threading) + `tests/summaryParity.test.ts` (golden byte-parity + SummaryInsertion defensive guard) + `tests/fixtures/multiSource/golden-note.md`.

**Plan** (completed): [docs/completed/command-layer-hardening.md](../completed/command-layer-hardening.md) · **Audit summary** (gitignored): `docs/completed/command-layer-hardening-audit-summary.md`. Cluster C audited GPT-5.4 R1 (only M2 in-scope, documented deviation) + consolidated Gemini gate **R1→R2→R3 APPROVE**.

## Reviewed Edits Modal

**Status**: ✅ Implemented (March 2026)

### Overview

Inline diff review shown before any write command (Improve Note, Translate, Integrate Pending) modifies the active note. User sees a GitHub-style diff and chooses Accept, Copy to Clipboard, or Reject.

### Core Components

- `src/ui/modals/ReviewEditsModal.ts`: `ReviewEditsModal` extends `Modal`; takes `DiffLine[]`, `DiffStats`, `newContent`, and `onAction` callback; `simulateAction()` for testing; ESC-safe `onClose()` fires reject if no action taken
- `src/utils/reviewEditsHelper.ts`: `showReviewEditsModal()` helper that wraps `computeLineDiff()` + modal open into a single awaitable call
- `src/commands/smartNoteCommands.ts`, `translateCommands.ts`, `integrationCommands.ts`: call `showReviewEditsModal()` before applying writes when `settings.reviewEditsEnabled`

### Key Patterns
- **Action types**: `'accept' | 'copy' | 'reject'` — copy writes to clipboard without modifying note
- **Double-fire guard**: `actionFired` boolean prevents `onClose()` from re-firing after button click
- **Diff rendering**: prefix gutter (`+`/`−`) in separate `<span>`, content in separate `<span>` — allows independent CSS targeting
- **Stats chips**: color-coded pills using `color-mix(in srgb, var(--color-green/red) 15%, transparent)` — adapts to light/dark mode
- **Diff tints**: `color-mix(in srgb, var(--color-green/red) 10%, transparent)` for line backgrounds — no hardcoded RGB, fully theme-adaptive

### Settings
| Setting | Default | Description |
|---------|---------|-------------|
| `reviewEditsEnabled` | `true` | Show diff review before applying writes |

### Tests
- `tests/reviewEditsHelper.test.ts`: helper wiring, action dispatch
- `tests/reviewEditsModal.test.ts`: action dispatch, ESC safety, double-fire guard

**Plan**: [docs/completed/reviewed-edits-plan.md](../completed/reviewed-edits-plan.md)
