import { Notice } from 'obsidian';
import { DeclinedError } from './adapters/declined';
import type AIOrganiserPlugin from '../main';
import { logger } from '../utils/logger';
import { getLanguageNameForPrompt } from './languages';
import { err, ok, type Result } from '../core/result';
import { assertWritable } from '../core/protectedPaths';
import type { MultiSegmentInput } from './minutes/minutesTypes';
import { runMultiSegmentExtraction } from './minutes/multiSegmentMinutes';
import { decodeMinutes, decodeWholeJson, modelRoom, partsRoom, readWhole } from './minutes/wholeReading';
import { applyCheck, decodeCheck, firstReadingRows } from './minutes/secondCheck';
import { buildCheckPrompt, knownTermsBlock, KNOWN_TERMS_RULE } from './prompts/meetingCheckPrompts';
import { stampsFor } from './meetingPipeline/transcriptFile';
import { rejoinEvidence, settleEvidence, withDecisionTimes, type NoteSource, type SettledMinutes } from './minutes/minutesEvidence';
import { presentOwners } from './minutes/presentOwners';
import { fullNameMap, wholeSettled } from './meetingPipeline/fullNames';
import type { TranscriptLine } from './meetingPipeline/transcriptFile';
import {
    Action,
    Decision,
    Risk,
    NotablePoint,
    OpenQuestion,
    DeferredItem,
    IntermediateMergeContext,
    MeetingMetadata,
    MinutesJSON,
    ParsedMinutes,
    TranscriptSegment,
    buildChunkExtractionPrompt,
    buildContextExtractionPrompt,
    buildIntermediateMergePrompt,
    buildMinutesUserPrompt,
    meetingCalendar,
    buildStyleExtractionPrompt,
    getStyleSystemPrompt,
    buildStyleConsolidationPrompt,
    parseMinutesResponse,
    CONTEXT_SUMMARY_MAX_CHARS,
    STYLE_GUIDE_MAX_CHARS
} from './prompts/minutesPrompts';
import { chunkPlainTextAsync, chunkSegmentsAsync } from '../utils/textChunker';
import { CHUNK_TOKEN_LIMIT, MinutesStyle } from '../core/constants';
// F5 — speaker attribution post-pass
import { applyDeterministicAttribution } from './speakerAttribution';
import { preprocessTranscript } from './transcriptPreprocessor';
import {
    buildMinutesFrontmatter,
    buildMinutesJsonComment,
    buildMinutesMarkdown,
    ensureFolderExists,
    getAvailableFilePath,
    renderMinutesFromJson,
    sanitizeFileName,
    stripConfidenceAnnotations,
    stripInnerNotes,
    withoutInnerNotes
} from '../utils/minutesUtils';
import { summarizeText, pluginContext } from './llmFacade';
import { LongRunningOpController } from './longRunningOp/progressController';
import { computeMinutesBudget } from './minutesBudgets';
import { SummarizeOptions } from './types';
import { withBusyIndicator } from '../utils/busyIndicator';
import { tryExtractJson } from '../utils/responseParser';
import { inTalkTime } from './meetingPipeline/replyTimes';
import { validateMinutesJSON } from './validators/minutesValidator';
import { auditMinutesWithLLM } from './validators/minutesAuditor';
import { getAuditProviderConfig } from './apiKeyHelpers';
import { labelSpeakers } from './speakerLabellingService';

/** The guidance code when the minutes would land in a protected folder; `generateMinutes` throws it, before anything is written or sent. */
export const MINUTES_FOLDER_PROTECTED = 'minutes-folder-protected';

export interface MinutesGenerationInput {
    metadata: MeetingMetadata;
    participantsRaw: string;
    transcript: TranscriptSegment[] | string;
    /** Minutes output style (Phase 2 TRA) */
    minutesStyle?: MinutesStyle;
    outputFolder: string;
    customInstructions?: string;
    languageOverride?: string;
    /**
     * F2c/F5 — Labelled timed transcript produced by speakerLabellingService.
     * Required for deterministic action attribution; when absent the
     * post-pass is a no-op + emits a `missing-labelled-transcript` warning.
     */
    labelledTranscript?: import('./transcriptTypes').LabelledTimedTranscript;
    /**
     * F2c/F5 — BCP-47 language code for attribution strategy dispatch.
     * Falls back to 'und' (→ NoOp strategy + once-per-run unsupported flag).
     */
    transcriptLanguageCode?: string;
    /**
     * F2c — Speaker label → resolved name mapping confirmed by the user via
     * SpeakerReviewPanel. Empty/missing → attribution can't rewrite first-
     * person owners (lexical rules still apply to third-person).
     */
    speakerMapping?: import('../ui/components/speakerReviewState').SpeakerMapping;
    /**
     * F2c — User confirmed speaker labels OR explicitly skipped. Propagated
     * to MinutesJSON.metadata.speakers_verified (single-source rule per
     * R3 M3 — transcript-note is canonical, minutes inherit).
     */
    speakersVerified?: boolean;
    /** F2c — machine-readable detection status; mirrors transcript note frontmatter */
    speakerDetectionStatus?: 'detected' | 'failed' | 'skipped' | 'unavailable' | 'not-required';
    /** Optional context from attached documents (agendas, presentations, etc.) */
    contextDocuments?: string;
    /** Optional terminology dictionary content for transcription accuracy */
    dictionaryContent?: string;
    /** Optional previous minutes to mimic style/format */
    styleReference?: string;
    /** GTD action classification overlay */
    useGTD?: boolean;
    /** Path where transcript was already saved (by modal's early-save) — skips duplicate creation */
    savedTranscriptPath?: string;
    /** Phase 4: per-chunk progress callback. Fires after each chunk's LLM
     *  call resolves with `(current, total, elapsedMs)`. UI uses this to
     *  render a live "Chunk N of M · Ts" indicator. */
    onProgress?: (current: number, total: number, elapsedMs: number) => void;
    /** Phase 4: AbortController.signal — passed through to each chunk LLM
     *  call. When the caller fires abort, the in-flight chunk aborts and
     *  the outer loop exits with a "cancelled" error. */
    abortSignal?: AbortSignal;
    /** Phase 4: soft-budget notification hook. Fires once when the total
     *  elapsed time exceeds the per-run soft budget (scaled by chunk
     *  count). Consumer typically shows a non-interrupting Notice; the
     *  hard cap at `hardBudgetMs` enforces the actual timeout. */
    onSoftBudget?: (elapsedMs: number, hardBudgetMs: number) => void;
}

export interface MinutesGenerationResult {
    filePath: string;
    markdown: string;
    json: MinutesJSON;
}

interface ChunkExtract {
    chunkIndex: number;
    actions: Action[];
    decisions: Decision[];
    risks: Risk[];
    notable_points: NotablePoint[];
    open_questions: OpenQuestion[];
    deferred_items: DeferredItem[];
}

// Use shared CHUNK_TOKEN_LIMIT from constants + HIERARCHICAL_CHUNK_THRESHOLD
// from contentSizePolicy (canonical source — audit finding M1 2026-04-23).
// Legacy local name `HIERARCHICAL_THRESHOLD` is an alias so the surrounding
// code needn't change; remove once all call sites import directly.
import { HIERARCHICAL_CHUNK_THRESHOLD } from './contentSizePolicy';
const HIERARCHICAL_THRESHOLD = HIERARCHICAL_CHUNK_THRESHOLD;
const MAX_REDUCTION_DEPTH = 5;
const MAX_CONSOLIDATION_CHARS = 120_000; // ~30K tokens — guard against oversized final payloads
const MAX_TRUNCATION_RETRIES = 3; // escalating retry attempts for truncated JSON

/** Extraction: structured JSON extraction from a single 6000-token input
 *  chunk. 8192 output budget = plenty for typical chunks, retry machinery
 *  escalates up to 64000 for pathologically dense ones. Was 4096 — too
 *  narrow, dense chunks truncated on first try and forced retries for
 *  nearly every 2+ hour meeting (user report 2026-04-23: three separate
 *  Retry 1/3 cycles visible in console for a 2-hour meeting). 120s
 *  timeout is generous for a single chunk with thinking disabled. */
const EXTRACTION_OPTIONS: SummarizeOptions = {
    maxTokens: 8192,
    disableThinking: true,
    timeoutMs: 120_000,
};

/** Intermediate merge: combines multiple chunk outputs, so its budget
 *  should scale with merge breadth. 12288 = 3x chunk extraction, covers
 *  merges of up to ~4 chunks without truncation. */
const MERGE_OPTIONS: SummarizeOptions = {
    maxTokens: 12288,
    disableThinking: true,
    timeoutMs: 180_000,
};

/** Consolidation: synthesis task (dedup, cross-reference, renumber).
 *  Thinking disabled — structured JSON extraction doesn't benefit from it,
 *  and adaptive thinking can exhaust the entire token budget on reasoning.
 *  16K base for final MinutesJSON; retryIfTruncated escalates further.
 *  600s timeout for long meetings (up to 6 hours). */
const CONSOLIDATION_OPTIONS: SummarizeOptions = {
    maxTokens: 16384,
    disableThinking: true,
    timeoutMs: 600_000,
};

/** Single-call path (non-chunked): full generation in one shot.
 *  Same budget and timeout as consolidation. */
const SINGLE_CALL_OPTIONS: SummarizeOptions = {
    maxTokens: 16384,
    disableThinking: true,
    timeoutMs: 600_000,
};

/** Style extraction: distill a reference document into a concise style guide.
 *  Low token budget — output should be <800 words (~1K tokens). Thinking disabled
 *  because it's a straightforward extraction task. 60s timeout is generous. */
const STYLE_EXTRACTION_OPTIONS: SummarizeOptions = {
    maxTokens: 2048,
    disableThinking: true,
    timeoutMs: 60_000,
};

/** Context extraction: distill raw documents into a concise reference of meeting-relevant facts.
 *  Slightly higher token budget than style (facts are denser). Thinking disabled. */
const CONTEXT_EXTRACTION_OPTIONS: SummarizeOptions = {
    maxTokens: 4096,
    disableThinking: true,
    timeoutMs: 90_000,
};

/** The pipeline has no reference document, and `guided` shows text of the model's own that no check can reach. */
const wholeStyle = (style: MinutesStyle): MinutesStyle => (style === 'guided' ? 'standard' : style);

/** Both tries of reading a meeting in one call: what one such call may take today (`SINGLE_CALL_OPTIONS`). */
const WHOLE_READING_MS = 600_000;
/** The whole of the minutes when a meeting is read in one call, the way back included */
const WHOLE_MINUTES_MS = 1_200_000;
/** The second check of a transcript: its bound, what it leaves of the meeting's time, and the least worth starting */
const CHECK_MS = 300_000;
const CHECK_SPARE_MS = 30_000;
const CHECK_LEAST_MS = 60_000;
const CHECK_ROOM = 12_000;

/** Read the whole meeting in one call and look up the words behind every action. When that fails or does not fit, today's way runs. */
/**
 * The words of the meeting's documents, for spelling only. Never a source: a name or figure that was not said stays out of the minutes.
 * Empty without words, so a reading without documents is unchanged.
 */
export function documentWords(words: readonly string[] | undefined): string {
    const list = (words ?? []).map((w) => w.replace(/[\r\n<>]+/g, ' ').replace(/\s+/g, ' ').trim()).filter((w) => w !== '');
    if (list.length === 0) return '';
    return `\n\n<document_words>\nNames, terms and figures from documents that belong to this meeting. Use them only to spell correctly what was said. Never add a name, term or figure from this list that was not said in the meeting.\n${list.map((w) => `- ${w}`).join('\n')}\n</document_words>`;
}

/**
 * The person's notes after the meeting, for the whole reading: after the cached part of the prompt, and only when there are some. They are
 * not the meeting, so the model is told to make no action of them and to change no item the meeting gave; settling checks both in code.
 */
export function myNotesSection(notes: readonly NoteSource[] | undefined): string {
    if (!notes || notes.length === 0) return '';
    // A note cannot close the block or open a tag of its own: angle brackets become look-alikes
    const line = (n: NoteSource): string => `- ${n.day === '' ? '' : `${n.day}: `}${n.text.replace(/\s+/g, ' ').replace(/</g, '‹').replace(/>/g, '›').trim()}`;
    return `\n\n<my_notes>
The person's own notes, written after the meeting. They are not what was said in it.
- Never make an action from a note: actions come only from the meeting.
- Never change an item the meeting gave because of a note. A decision keeps the words the meeting used.
- When a note adds something the meeting did not say, or a changed view, add it to an "added" list in the answer: [{ "text": "...", "quote": "the note's own words, copied exactly", "about": "the id you gave the item it is about" }].
- "about": the id of the decision, open question, risk or proposed item in your answer that the note is about. A note that answers an open question or settles a risk names that item. Leave it out only when the note is about none of them.
- "text": the matter itself, short, in the person's terms ("Keep only admin and regional admin roles."). Never say where it comes from or compare it with the meeting: no "a later note records", "the note says", "the meeting itself".
${notes.map(line).join('\n')}
</my_notes>`;
}

export interface WholeMinutesRequest {
    /** The lines the transcript text was made from: quotes are looked up in these */
    lines: readonly TranscriptLine[];
    /** Labels whose name a person confirmed or a meeting platform supplied */
    confirmedSpeakers?: ReadonlySet<string>;
    /** The names of the person whose notes these are: their own tasks are never set apart as small */
    myNames?: readonly string[];
    /** Who the person said was at the meeting: only they take on an action in it (see presentOwners); absent: not asked */
    present?: readonly string[];
    /** The reader's own spellings of names and terms (layouts in levels) */
    knownTerms?: readonly string[];
    /** Ask what the meeting was about and keep small follow-ups apart */
    meaning: boolean;
    /** Ask what the meeting did with each matter (see FUNCTIONS_SECTION) */
    functions?: true;
    /** Ask for the parts of the meeting and the part of every item (see PARTS_SECTION); absent: the reading is exactly as without it */
    parts?: true;
    /** For a note in levels: an absent person's action stays theirs, marked, a time that is no day is noted, and the transcript is
     * checked a second time (`secondCheck.ts`) */
    levels?: true;
    /** The second check could not be done: the first reading stands */
    onCheckFailed?: () => void;
    /**
     * With `functions`: how many agenda points the meeting has (the Agenda check), to ask of each whether it was talked about and when; only
     * a point of that number is kept, whatever the reply numbers. Absent or 0: the reading is exactly as without it.
     */
    agendaPoints?: number;
    /** Names, terms and figures from the meeting's documents, only to spell what was said; after the cached part of the prompt */
    words?: readonly string[];
    /** The person's notes after the meeting (`myNotesSection`); absent or empty: the reading is made exactly as without them */
    notes?: readonly NoteSource[];
    thinking: 'low' | 'adaptive';
    signal?: AbortSignal;
    /** Where the answer is kept once it is checked, so a new try with the same input does not ask again. Neither call throws. */
    record?: WholeRecord;
}

/** `input`: everything the model was given and what the check was told. */
export interface WholeRecord {
    take(input: string): Promise<SettledMinutes | null>;
    keep(input: string, settled: SettledMinutes): Promise<void>;
}

/** What the generation core needs from its caller: where progress messages go. The foreground path shows them; a background one logs. */
export interface MinutesContentHooks {
    notify: (message: string, durationMs?: number) => void;
    /** Asked before every send of the meeting's words: a consent that no longer holds stops the generation, nothing more is sent. */
    allowed?: () => Promise<Result<void>>;
    /** The caller already pre-processed (and saved) the transcript: this is the clean text, so it is not pre-processed again. */
    preprocessedTranscript?: string;
    /** Absent: the minutes are made as they always were */
    whole?: WholeMinutesRequest;
}

/** The generated minutes, before anything is written. */
export interface MinutesContent {
    json: MinutesJSON;
    /** The rendered minutes markdown */
    markdown: string;
    /** The transcript text the minutes were generated from (pre-processed, and speaker-labelled when that ran) */
    transcriptText: string;
    /** Only when the meeting was read in one call: the words behind each action, and what was set apart. `settled.json` is `json`. */
    settled?: SettledMinutes;
}

/** The minutes in an answer; one that cannot be read gives the code that has guidance, never the parser's own words. */
export function readMinutesAnswer(answer: string): ParsedMinutes {
    try {
        return parseMinutesResponse(answer);
    } catch (error) {
        logger.warn('Minutes', 'The answer could not be read as minutes', error);
        throw new Error('minutes-answer-unreadable');
    }
}

export class MinutesService {
    private plugin: AIOrganiserPlugin;
    /** Where progress messages go while a generation runs (set per call; one service instance runs one generation at a time) */
    private notify: (message: string, durationMs?: number) => void = (m, ms) => { new Notice(m, ms); };
    /**
     * Set only on the view that makes one meeting: no call runs past a cancel or, when the meeting asked to be read whole, past `end`.
     * Never on the service itself.
     */
    private bounds: { end?: number; signal?: AbortSignal; allowed?: () => Promise<Result<void>> } | null = null;

    constructor(plugin: AIOrganiserPlugin) {
        this.plugin = plugin;
    }

    async generateMinutes(input: MinutesGenerationInput): Promise<MinutesGenerationResult> {
        const datePart = input.metadata.date || new Date().toISOString().slice(0, 10);
        const safeTitle = sanitizeFileName(input.metadata.title || 'Meeting Minutes');

        // Create per-meeting subfolder and save transcript FIRST (before LLM calls)
        // so the transcript is never lost even if generation fails
        const meetingFolder = `${input.outputFolder}/${datePart} ${safeTitle}`;
        if (!assertWritable(this.plugin.settings, 'create', meetingFolder).ok) throw new Error(MINUTES_FOLDER_PROTECTED);
        await ensureFolderExists(this.plugin.app.vault, meetingFolder);

        let transcriptText = typeof input.transcript === 'string'
            ? input.transcript
            : input.transcript.map(s => s.text).join('\n');

        // Phase 2 TRA: Pre-process transcript (normalize, strip corruption, validate completeness)
        const preprocessed = preprocessTranscript(transcriptText);
        transcriptText = preprocessed.cleanTranscript;
        if (preprocessed.warnings.length > 0) {
            for (const warning of preprocessed.warnings) {
                new Notice(warning, 5000);
                logger.debug('Minutes', `Preprocessor warning: ${warning}`);
            }
        }

        // Determine the transcript path: use the already-saved path from modal,
        // or save now (with safety net for "file already exists" race condition)
        let transcriptPath = input.savedTranscriptPath || '';
        if (transcriptText.trim() && !transcriptPath) {
            const transcriptFileName = `${datePart} ${safeTitle} \u2014 Transcript.md`;
            const basePath = `${meetingFolder}/${transcriptFileName}`;
            if (!this.plugin.app.vault.getAbstractFileByPath(basePath)) {
                try {
                    const newPath = await getAvailableFilePath(
                        this.plugin.app.vault, meetingFolder, transcriptFileName
                    );
                    await this.plugin.app.vault.create(newPath, transcriptText);
                    transcriptPath = newPath;
                } catch (e) {
                    // Safety net: file may already exist due to metadata cache lag
                    // from the modal's earlier saveTranscriptToDisk call
                    if (e instanceof Error && e.message.includes('already exists')) {
                        transcriptPath = basePath;
                    } else {
                        throw e;
                    }
                }
            } else {
                // File already exists (early-save worked) — use it
                transcriptPath = basePath;
            }
        }

        const content = await this.generateMinutesContent(input, { notify: (m, ms) => { new Notice(m, ms); }, preprocessedTranscript: transcriptText });
        // Stopped during the last step: nothing is stored.
        if (input.abortSignal?.aborted) throw this.cancelled();
        const parsed = { json: content.json };
        const markdown = content.markdown;

        const frontmatter = buildMinutesFrontmatter({
            json: parsed.json,
            fallbackTitle: input.metadata.title,
            fallbackDate: input.metadata.date,
            transcriptPath: transcriptPath || undefined
        });

        const jsonComment = buildMinutesJsonComment(parsed.json);
        const fullContent = `---\n${frontmatter}---\n\n${markdown}\n\n${jsonComment}`;

        logger.debug('Minutes', `Minutes saving to: ${meetingFolder}`);

        // Save minutes (transcript already saved at top of function)
        const minutesFileName = `${datePart} ${safeTitle} — Minutes.md`;
        const targetPath = await getAvailableFilePath(this.plugin.app.vault, meetingFolder, minutesFileName);
        await this.plugin.app.vault.create(targetPath, fullContent);

        return {
            filePath: targetPath,
            markdown,
            json: parsed.json
        };
    }

    /**
     * Generate minutes content without writing anything: pre-process, optional speaker labelling, single or chunked generation,
     * validation, attribution, optional audit and rendering. `generateMinutes` is this plus the files; a background caller passes a
     * `notify` that logs, so no notice appears for work the person did not start.
     */
    async generateMinutesContent(input: MinutesGenerationInput, hooks: MinutesContentHooks): Promise<MinutesContent> {
        if (!hooks.whole && !input.abortSignal && !hooks.allowed) {
            this.notify = hooks.notify;
            return this.makeMinutesContent(input, hooks);
        }
        // A view of this service with a cancel (and, read whole, an end time) of its own, so two meetings made at once never share them.
        const own = Object.create(this) as MinutesService;
        own.notify = hooks.notify;
        const signal = hooks.whole?.signal ?? input.abortSignal;
        own.bounds = { ...(hooks.whole ? { end: Date.now() + WHOLE_MINUTES_MS } : {}), ...(signal ? { signal } : {}), ...(hooks.allowed ? { allowed: hooks.allowed } : {}) };
        return own.makeMinutesContent(input, hooks);
    }

    private async makeMinutesContent(input: MinutesGenerationInput, hooks: MinutesContentHooks): Promise<MinutesContent> {
        let transcriptText = hooks.preprocessedTranscript ?? this.preprocessTranscriptText(input, hooks.notify);
        let parsed: ParsedMinutes;
        // Phase 4 TRA: LLM speaker-labelling pre-pass (before chunking/generation)
        // Overwrites both transcriptText and input.transcript so all downstream paths
        // (single-call, chunked) use the labelled version.
        if (this.plugin.settings.enableSpeakerLabelling && transcriptText.trim().length > 0) {
            await this.stopIfNotAllowed();
            try {
                this.notify(this.plugin.t.settings.minutes?.speakerLabelling || 'Labelling speakers...', 2000);
                const participants = this.parseParticipants(input.participantsRaw).map(p => p.name);
                const labellingResult = await labelSpeakers(
                    this.plugin,
                    transcriptText,
                    participants,
                    input.metadata.meetingContext,
                    this.bounds?.signal
                );
                transcriptText = labellingResult.labelledTranscript;
                // Overwrite input.transcript so downstream chunking/prompts use labelled text
                input.transcript = transcriptText;
                logger.debug('Minutes', `Speaker labelling: ${labellingResult.speakersFound.length} speakers found, ${labellingResult.unknownSpeakerCount} unknown`);
            } catch (e) {
                // Fail open — if labelling fails, proceed with unlabelled transcript
                logger.warn('Minutes', 'Speaker labelling failed, proceeding with unlabelled transcript', e);
            }
        }

        this.stopIfCancelled();

        const outputLanguage = this.getOutputLanguage(input.languageOverride);
        let minutesStyle: MinutesStyle = input.minutesStyle || this.plugin.settings.minutesStyle || 'standard';
        const useGTD = input.useGTD ?? false;

        // If a raw style reference is provided, distill it into a concise style guide
        // via a cheap LLM call. This saves thousands of tokens in the main prompt and
        // prevents the LLM from copying content verbatim from the reference.
        let styleGuide: string | undefined;
        if (input.styleReference && input.styleReference.trim().length > 0) {
            styleGuide = await this.extractStyleGuide(input.styleReference);
            this.stopIfCancelled();
        }

        // If raw context documents are provided, distill them into a concise reference
        // of meeting-relevant facts (names, dates, figures, terms). This can reduce
        // 50,000+ chars to ~3,000 chars of verifiable facts.
        let contextSummary: string | undefined;
        if (input.contextDocuments && input.contextDocuments.trim().length > 0) {
            contextSummary = await this.extractContextSummary(input.contextDocuments);
            this.stopIfCancelled();
        }

        let settled = hooks.whole ? await this.readWholeMeeting(input, hooks.whole, outputLanguage, minutesStyle, useGTD, styleGuide, contextSummary) : null;
        if (settled && hooks.whole?.present && hooks.whole.present.length > 0) settled = presentOwners(settled, hooks.whole.present, hooks.whole.myNames ?? [], hooks.whole.levels);
        if (settled && hooks.whole) settled = wholeSettled(settled, fullNameMap([...this.parseParticipants(input.participantsRaw).map((p) => p.name), ...(hooks.whole.myNames ?? [])]));
        if (settled) {
            parsed = { json: settled.json, markdown: '', markdownExternal: null };
            minutesStyle = wholeStyle(minutesStyle);
        } else if (this.needsChunking(input.transcript)) {
            parsed = await this.generateMinutesChunked(input, outputLanguage, minutesStyle, useGTD, styleGuide, contextSummary);
        } else {
            // Split into cacheable stable header (style/format/dictionary/context
            // instructions — byte-identical for repeat generations of the same
            // meeting) and volatile payload (transcript + metadata JSON).
            // Caching pays off on truncation retries (retryIfTruncated re-fires
            // with the same prefix + larger maxTokens) AND when the user
            // regenerates minutes for the same meeting (e.g. tweaking persona,
            // re-running after "Low transcript coverage" warning).
            const stableMinutesHeader = getStyleSystemPrompt({
                minutesStyle,
                outputLanguage,
                useGTD,
                styleReference: styleGuide,
                dualOutput: input.metadata.dualOutput,
                meetingContext: input.metadata.meetingContext,
                outputAudience: input.metadata.outputAudience,
                dictionaryContent: input.dictionaryContent,
                contextSummary,
                customInstructions: input.customInstructions,
            });
            const volatileMinutesPayload = buildMinutesUserPrompt(
                input.metadata,
                this.parseParticipants(input.participantsRaw),
                input.participantsRaw,
                input.transcript,
                contextSummary,
                input.dictionaryContent
            );

            const responseText = await this.callLLM(volatileMinutesPayload, {
                ...SINGLE_CALL_OPTIONS,
                stablePrefix: stableMinutesHeader,
            });
            parsed = readMinutesAnswer(responseText);
        }

        logger.debug('Minutes', 'Minutes input', { contextDocuments: input.contextDocuments ? `${input.contextDocuments.length} chars` : 'none', dictionary: input.dictionaryContent ? `${input.dictionaryContent.length} chars` : 'none' });
        logger.debug('Minutes', 'Minutes parsed', { jsonKeys: Object.keys(parsed.json), markdownLength: parsed.markdown.length });

        // An answer can leave the meeting's details out; they are what the person gave in the window.
        const given = input.metadata;
        parsed.json.metadata ??= {
            title: given.title, date: given.date, start_time: given.startTime, end_time: given.endTime, timezone: given.timezone,
            meeting_context: given.meetingContext, output_audience: given.outputAudience, confidentiality_level: given.confidentialityLevel,
            chair: given.chair, minute_taker: given.minuteTaker ?? '', location: given.location, quorum_present: null,
        };

        // Deterministic validation (Phase 1) — zero API cost, near-zero latency
        const validation = validateMinutesJSON(parsed.json, {
            useGTD: input.useGTD,
            participants: this.parseParticipants(input.participantsRaw).map(p => p.name)
        });

        if (validation.issues.length > 0) {
            logger.debug('Minutes', 'Minutes validation:', validation.issues);
        }

        // Use validated (possibly auto-fixed) JSON
        parsed.json = validation.data;

        const warnings = validation.issues.filter(i => i.severity === 'warning');
        if (warnings.length > 0) {
            this.notify(this.plugin.t.messages.minutesValidationWarnings.replace('{count}', String(warnings.length)), 5000);
        }

        // F2c/F5 — Deterministic speaker-based attribution post-pass.
        // Rewrites action owners using language-specific rules + provenance
        // when both `labelledTranscript` and `speakerMapping` are available.
        // Without them, the post-pass is a structured no-op + warning rather
        // than a silent skip (R1 H3).
        // A meeting read whole has its owners weighed against the words already; this step would put back times that were not found.
        const attributionWarnings = settled ? [] : this.applySpeakerAttribution(parsed.json, input);
        // Propagate the confirmation status into MinutesJSON.metadata so the
        // renderer can surface speakers_verified + speaker_detection_status
        // in the output frontmatter (Gemini G4; R3 M3 single-source rule).
        if (input.speakersVerified !== undefined) {
            parsed.json.metadata.speakers_verified = input.speakersVerified;
        }
        if (input.speakerDetectionStatus !== undefined) {
            parsed.json.metadata.speaker_detection_status = input.speakerDetectionStatus;
        }
        for (const w of attributionWarnings) {
            warnings.push({ severity: 'warning', field: 'speaker-attribution', message: w });
        }

        // Phase 5: Optional LLM audit (DD-5: fail-open, never blocking)
        if (this.plugin.settings.enableLLMAudit && this.plugin.llmService) {
            await this.stopIfNotAllowed(); // the check sends the meeting's words too
            try {
                const providerConfig = await getAuditProviderConfig(this.plugin);
                const validationOptions = {
                    useGTD: input.useGTD,
                    participants: this.parseParticipants(input.participantsRaw).map(p => p.name)
                };
                this.stopIfCancelled();
                const auditResult = await auditMinutesWithLLM(
                    parsed.json,
                    transcriptText,
                    validation.issues,
                    this.plugin.llmService,
                    providerConfig,
                    { validationOptions, app: this.plugin.app }
                );
                parsed.json = auditResult.data;
                if (auditResult.issues.length > 0) {
                    logger.debug('Minutes', 'Minutes audit:', auditResult.issues);
                }
            } catch {
                logger.debug('Minutes', 'Minutes audit skipped (error)');
            }
        }

        // Stamp the style onto JSON metadata so DOCX and other consumers can read it
        if (parsed.json.metadata) {
            parsed.json.metadata.style = minutesStyle;
        }

        if (settled) {
            settled = rejoinEvidence(parsed.json, settled);
            parsed.json = settled.json;
        }

        parsed.json = withoutInnerNotes(parsed.json);
        if (settled) settled = { ...withoutInnerNotes(settled), json: parsed.json };
        if (parsed.markdownExternal) parsed.markdownExternal = stripInnerNotes(parsed.markdownExternal);

        // Always render from our deterministic renderer for consistent, concise output.
        // LLM markdown is unreliable (verbose, unstructured) — only used for the external
        // (sanitized) version in dual output mode, never for the primary minutes.
        // Strip confidence annotations before validation — Phase 3 TRA.
        const llmMarkdown = stripInnerNotes(stripConfidenceAnnotations(parsed.markdown.trim()));
        this.stopIfCancelled();
        const shown = settled ? withDecisionTimes(parsed.json, settled.decisionTimes) : parsed.json;
        const renderedMarkdown = renderMinutesFromJson(shown, minutesStyle, input.metadata.obsidianTasksFormat, llmMarkdown);
        const baseMarkdown = renderedMarkdown;

        const markdown = buildMinutesMarkdown(baseMarkdown, parsed.markdownExternal, {
            includeTasks: input.metadata.obsidianTasksFormat,
            actions: parsed.json.actions || []
        });

        logger.debug('Minutes', `Minutes markdown built: ${markdown.length} chars, source: rendered`);

        return { json: parsed.json, markdown, transcriptText, ...(settled ? { settled } : {}) };
    }

    /** The whole meeting in one call, checked against its words. Null: today's way runs. Throws only when the person cancelled. */
    private async readWholeMeeting(
        input: MinutesGenerationInput,
        whole: WholeMinutesRequest,
        outputLanguage: string,
        minutesStyle: MinutesStyle,
        useGTD: boolean,
        styleGuide?: string,
        contextSummary?: string
    ): Promise<SettledMinutes | null> {
        const { serviceType, cloudServiceType, cloudModel } = this.plugin.settings;
        const people = this.parseParticipants(input.participantsRaw);
        const transcriptChars = typeof input.transcript === 'string' ? input.transcript.length : input.transcript.reduce((n, s) => n + s.text.length, 0);
        const system = getStyleSystemPrompt({
            minutesStyle: wholeStyle(minutesStyle),
            outputLanguage,
            useGTD,
            styleReference: styleGuide,
            meetingContext: input.metadata.meetingContext,
            outputAudience: input.metadata.outputAudience,
            dictionaryContent: input.dictionaryContent,
            contextSummary,
            customInstructions: input.customInstructions,
            evidence: true,
            ...(whole.meaning ? { meaning: true as const } : {}),
            ...(whole.functions ? { functions: true as const } : {}),
            ...(whole.levels ? { levels: true as const } : {}),
            ...(whole.parts ? { parts: true as const } : {}),
            ...(whole.functions && whole.agendaPoints ? { agendaPoints: true as const } : {}),
        });
        const transcript = typeof input.transcript === 'string' ? stampsFor(input.transcript).text : input.transcript;
        const user = buildMinutesUserPrompt(input.metadata, people, input.participantsRaw, transcript, contextSummary, input.dictionaryContent) + meetingCalendar(input.metadata.date) + documentWords(whole.words) + myNotesSection(whole.notes)
            + (whole.levels && whole.knownTerms && whole.knownTerms.length > 0 ? `\n\n${KNOWN_TERMS_RULE}\n${knownTermsBlock(whole.knownTerms)}` : '');
        const notes = whole.notes && whole.notes.length > 0 ? whole.notes : null;
        // The notes are part of what was given: a changed note reads anew. None: the input is what it always was.
        const recordInput = JSON.stringify([system, user, serviceType, cloudServiceType, cloudModel, whole.thinking, [...(whole.confirmedSpeakers ?? [])].sort(), whole.myNames ?? [], whole.lines, ...(notes ? [notes] : []), ...(whole.functions && whole.agendaPoints ? [{ agendaPoints: whole.agendaPoints }] : []), ...(whole.levels ? [{ levels: true }] : [])]);
        const kept = whole.record ? await whole.record.take(recordInput) : null;
        this.stopIfCancelled();
        if (kept && (!whole.levels || kept.checked)) return kept;
        if (kept) return this.checkReading(kept, input, whole, outputLanguage, recordInput);
        const read = await readWhole({
            system,
            user,
            transcriptChars,
            ...(whole.parts ? { extraRoom: partsRoom(transcriptChars) } : {}),
            model: serviceType === 'cloud' ? modelRoom(cloudServiceType, cloudModel) : null,
            call: (prompt, options) => this.send(prompt, options),
            decode: (answer) => decodeMinutes(inTalkTime(answer, whole.lines)),
            thinking: whole.thinking,
            label: 'minutes-whole',
            budgetMs: Math.min(WHOLE_READING_MS, (this.bounds?.end ?? Infinity) - Date.now()),
            ...(whole.signal ? { signal: whole.signal } : {}),
        });
        if (!read.ok) {
            if (read.error === 'cancelled') throw this.cancelled();
            // The same words are not sent again in parts.
            if (read.error === 'declined') throw new DeclinedError();
            logger.warn('Minutes', `The meeting was not read in one call (${read.error}); it is read in parts as before`);
            return null;
        }
        const settled = settleEvidence(read.value, whole.lines, {
            participants: people.map((p) => p.name),
            ...(whole.confirmedSpeakers ? { confirmedSpeakers: whole.confirmedSpeakers } : {}),
            ...(whole.myNames ? { myNames: whole.myNames } : {}),
            day: input.metadata.date,
            ...(notes ? { notes } : {}),
            ...(whole.parts ? { parts: true as const } : {}),
            ...(whole.levels ? { levels: true as const } : {}),
            ...(whole.functions && whole.agendaPoints ? { agendaPoints: whole.agendaPoints } : {}),
        });
        logger.debug('Minutes', 'Whole reading', settled.counts);
        this.stopIfCancelled();
        await whole.record?.keep(recordInput, settled);
        return whole.levels ? this.checkReading(settled, input, whole, outputLanguage, recordInput) : settled;
    }

    /** The second look at the transcript. Whatever goes wrong with it, the first reading stands; only a cancel stops the meeting. */
    private async checkReading(
        first: SettledMinutes, input: MinutesGenerationInput, whole: WholeMinutesRequest, outputLanguage: string, recordInput: string,
    ): Promise<SettledMinutes> {
        const { serviceType, cloudServiceType, cloudModel } = this.plugin.settings;
        const failed = (why: string): SettledMinutes => {
            logger.warn('Minutes', `The second check was not done (${why})`);
            whole.onCheckFailed?.();
            return first;
        };
        const budgetMs = Math.min(CHECK_MS, (this.bounds?.end ?? Infinity) - Date.now() - CHECK_SPARE_MS);
        if (budgetMs < CHECK_LEAST_MS) return failed('no time left');
        const transcript = typeof input.transcript === 'string' ? stampsFor(input.transcript).text : input.transcript.map((s) => s.text).join('\n');
        const prompt = buildCheckPrompt({ language: outputLanguage, date: input.metadata.date, firstReading: firstReadingRows(first), transcript, ...(whole.knownTerms ? { knownTerms: whole.knownTerms } : {}) });
        const started = Date.now();
        const read = await readWhole({
            ...prompt,
            transcriptChars: transcript.length,
            firstRoom: CHECK_ROOM,
            model: serviceType === 'cloud' ? modelRoom(cloudServiceType, cloudModel) : null,
            call: (text, options) => this.send(text, options),
            decode: (answer) => {
                const d = decodeWholeJson(inTalkTime(answer, whole.lines));
                if (typeof d === 'string') return d;
                const reply = decodeCheck(d.value);
                return reply ? { value: reply } : 'unreadable';
            },
            thinking: 'low',
            label: 'minutes-check',
            budgetMs,
            ...(whole.signal ? { signal: whole.signal } : {}),
        });
        logger.debug('Minutes', `The second check took ${Math.round((Date.now() - started) / 1000)} s`);
        if (!read.ok) {
            if (read.error === 'cancelled') throw this.cancelled();
            // Refused for consent is not a check that failed: the whole generation stops.
            await this.stopIfNotAllowed();
            return failed(read.error);
        }
        const checked = applyCheck(first, read.value, whole.lines, {
            participants: this.parseParticipants(input.participantsRaw).map((p) => p.name),
            ...(whole.confirmedSpeakers ? { confirmedSpeakers: whole.confirmedSpeakers } : {}),
            ...(whole.myNames ? { myNames: whole.myNames } : {}),
            day: input.metadata.date,
            levels: true,
        });
        this.stopIfCancelled();
        await whole.record?.keep(recordInput, checked);
        return checked;
    }

    private async stopIfNotAllowed(): Promise<void> {
        const answer = await this.bounds?.allowed?.();
        if (answer && !answer.ok) throw new Error(answer.error);
    }

    /** Every send of the meeting's words goes through here, so none leaves once it may not. */
    private async send(prompt: string, options?: SummarizeOptions): ReturnType<typeof summarizeText> {
        await this.stopIfNotAllowed();
        return withBusyIndicator(this.plugin, () => summarizeText(pluginContext(this.plugin), prompt, options));
    }

    private cancelled(): Error {
        return new Error(this.plugin.t.minutes?.cancelled || 'Minutes generation cancelled.');
    }

    /** After a cancel nothing more is asked and nothing is returned to be stored. */
    private stopIfCancelled(): void {
        if (this.bounds?.signal?.aborted) throw this.cancelled();
    }

    /** The options of one call, kept inside the cancel of the meeting and the end time of one that asked to be read whole; else untouched. */
    private bounded(options?: SummarizeOptions): SummarizeOptions | undefined {
        if (!this.bounds) return options;
        this.stopIfCancelled();
        const { end, signal } = this.bounds;
        if (end === undefined) return this.stoppable(options);
        const left = end - Date.now();
        if (left <= 0) throw new Error('Minutes generation ran out of time.');
        return { ...options, timeoutMs: Math.min(options?.timeoutMs ?? left, left), ...(signal ? { signal } : {}) };
    }

    /** The options with the meeting's cancel, when it has one: for a call that has no end time of its own. */
    private stoppable(options?: SummarizeOptions): SummarizeOptions | undefined {
        const signal = this.bounds?.signal;
        return signal ? { ...options, signal } : options;
    }

    /** Normalise and validate the transcript text (notices through `notify`). */
    private preprocessTranscriptText(input: MinutesGenerationInput, notify: (message: string, durationMs?: number) => void): string {
        const text = typeof input.transcript === 'string' ? input.transcript : input.transcript.map(s => s.text).join('\n');
        const preprocessed = preprocessTranscript(text);
        for (const warning of preprocessed.warnings) {
            notify(warning, 5000);
            logger.debug('Minutes', `Preprocessor warning: ${warning}`);
        }
        return preprocessed.cleanTranscript;
    }

    private getOutputLanguage(override?: string): string {
        const overrideLanguage = getLanguageNameForPrompt(override || '');
        if (overrideLanguage) return overrideLanguage;
        return getLanguageNameForPrompt(this.plugin.settings.summaryLanguage) || 'American English';
    }

    /**
     * Distills a raw reference document (previous meeting minutes) into a concise style guide
     * via a lightweight LLM call with thinking disabled. The guide captures formatting conventions,
     * tone, and structure — without any actual content from the reference.
     *
     * Saves thousands of tokens in the main minutes prompt and prevents the LLM from copying
     * content verbatim from the reference document.
     */
    private async extractStyleGuide(referenceDocument: string): Promise<string> {
        logger.debug('Minutes', `Extracting style guide from reference (${referenceDocument.length} chars)`);

        await this.stopIfNotAllowed(); // outside the try: a refusal stops the run, it is no reason to truncate
        try {
            this.notify(this.plugin.t.minutes?.extractingStyle || 'Extracting style from reference...', 2000);
            const prompt = buildStyleExtractionPrompt(referenceDocument);
            const response = await withBusyIndicator(this.plugin, () =>
                summarizeText(pluginContext(this.plugin), prompt, this.stoppable(STYLE_EXTRACTION_OPTIONS))
            );

            if (!response.success || !response.content) {
                logger.warn('Minutes', 'Style extraction failed, falling back to truncated reference');
                // Fallback: use first N characters of the raw reference
                return referenceDocument.substring(0, STYLE_GUIDE_MAX_CHARS) + '\n[Truncated — style extraction failed]';
            }

            const guide = response.content.trim().substring(0, STYLE_GUIDE_MAX_CHARS);

            logger.debug('Minutes', `Style guide extracted: ${guide.length} chars (from ${referenceDocument.length} char reference)`);

            return guide;
        } catch (e) {
            logger.warn('Minutes', 'Style extraction error', e);
            // Graceful fallback
            return referenceDocument.substring(0, STYLE_GUIDE_MAX_CHARS) + '\n[Truncated — style extraction failed]';
        }
    }

    /**
     * Distills raw context documents (agendas, presentations, spreadsheets) into a concise
     * reference sheet of meeting-relevant facts via a lightweight LLM call.
     *
     * Extracts names, dates, figures, agenda items, acronyms, and project codes while
     * discarding narrative prose. This can reduce 50,000+ chars of raw documents down
     * to ~3,000 chars of verifiable reference facts — a major token saving.
     */
    private async extractContextSummary(contextDocuments: string): Promise<string> {
        logger.debug('Minutes', `Extracting context summary from documents (${contextDocuments.length} chars)`);

        await this.stopIfNotAllowed(); // outside the try: a refusal stops the run, it is no reason to truncate
        try {
            this.notify(this.plugin.t.minutes?.extractingContext || 'Extracting key facts from documents...', 2000);
            const prompt = buildContextExtractionPrompt(contextDocuments);
            const response = await withBusyIndicator(this.plugin, () =>
                summarizeText(pluginContext(this.plugin), prompt, this.stoppable(CONTEXT_EXTRACTION_OPTIONS))
            );

            if (!response.success || !response.content) {
                logger.warn('Minutes', 'Context extraction failed, falling back to truncated documents');
                return contextDocuments.substring(0, CONTEXT_SUMMARY_MAX_CHARS) + '\n[Truncated — context extraction failed]';
            }

            const summary = response.content.trim().substring(0, CONTEXT_SUMMARY_MAX_CHARS);

            logger.debug('Minutes', `Context summary extracted: ${summary.length} chars (from ${contextDocuments.length} char documents)`);

            return summary;
        } catch (e) {
            logger.warn('Minutes', 'Context extraction error', e);
            return contextDocuments.substring(0, CONTEXT_SUMMARY_MAX_CHARS) + '\n[Truncated — context extraction failed]';
        }
    }

    private needsChunking(transcript: TranscriptSegment[] | string): boolean {
        const text = typeof transcript === 'string'
            ? transcript
            : transcript.map(segment => segment.text).join(' ');
        const maxChars = CHUNK_TOKEN_LIMIT * 4;
        return text.length > maxChars;
    }

    private async generateMinutesChunked(
        input: MinutesGenerationInput,
        outputLanguage: string,
        minutesStyle: MinutesStyle,
        useGTD: boolean,
        styleGuide?: string,
        contextSummary?: string
    ): Promise<ParsedMinutes> {
        const chunks = typeof input.transcript === 'string'
            ? await chunkPlainTextAsync(input.transcript, { maxTokens: CHUNK_TOKEN_LIMIT, overlapChars: 1_000 })
            : await chunkSegmentsAsync(input.transcript, { maxTokens: CHUNK_TOKEN_LIMIT, overlapChars: 1_000 });

        if (chunks.length === 0) {
            throw new Error('Transcript is empty');
        }

        // Phase 4: two-tier budget scaled by chunk count.
        // - Caller can pass their own abortSignal (from the modal's Cancel
        //   button). If absent, we manufacture a purely-internal controller
        //   so the hard cap still enforces.
        // - onProgress fires per completed chunk so the UI's live
        //   "Chunk N of M · Ts" indicator updates.
        // - onSoftBudget surfaces a non-interrupting notice so the user
        //   knows the run is taking longer than expected.
        const budget = computeMinutesBudget(chunks.length);
        const ownAbort = new AbortController();
        const abortCombined = () => ownAbort.abort();
        if (input.abortSignal) {
            if (input.abortSignal.aborted) ownAbort.abort();
            else input.abortSignal.addEventListener('abort', abortCombined, { once: true });
        }
        const controller = new LongRunningOpController({
            softBudgetMs: budget.softBudgetMs,
            hardBudgetMs: budget.hardBudgetMs,
            expected: chunks.length,
            abortController: ownAbort,
            onProgress: (current, _expected, elapsedMs) => {
                input.onProgress?.(current, chunks.length, elapsedMs);
            },
            onSoftBudget: (elapsedMs) => {
                input.onSoftBudget?.(elapsedMs, budget.hardBudgetMs);
            },
        });

        const extracts: ChunkExtract[] = [];
        try {
            for (let i = 0; i < chunks.length; i++) {
                if (ownAbort.signal.aborted) {
                    throw new Error(this.plugin.t.minutes?.cancelled || 'Minutes generation cancelled.');
                }
                this.notify(
                    (this.plugin.t.minutes?.generatingChunk || 'Processing chunk {current}/{total}...')
                        .replace('{current}', String(i + 1))
                        .replace('{total}', String(chunks.length)),
                    2000
                );

                const chunk = chunks[i];
                const chunkText = Array.isArray(chunk)
                    ? (chunk).map(s => s.text).join('\n')
                    : typeof chunk === 'string' ? chunk : JSON.stringify(chunk);

                // Split into cacheable stable prefix + per-chunk volatile tail.
                // The extraction prompt — dictionary, agenda, participants,
                // context summary, format schema — is byte-identical across
                // every chunk in this meeting. With Claude prompt caching wired
                // through `stablePrefix`, chunk 2+ reads the prefix at 0.1x
                // instead of writing it 1x. A 90-minute meeting (12+ chunks)
                // pays the write once and amortises across the rest.
                const stableExtractionPrefix = buildChunkExtractionPrompt({
                    outputLanguage,
                    meetingContext: input.metadata.meetingContext,
                    agenda: input.metadata.agenda,
                    participantsRaw: input.participantsRaw,
                    dictionaryContent: input.dictionaryContent,
                    contextSummary,
                });
                const volatileChunkPayload = `Transcript chunk ${i + 1}/${chunks.length}:\n${chunkText}`;
                const responseText = await this.callLLM(volatileChunkPayload, {
                    ...EXTRACTION_OPTIONS,
                    stablePrefix: stableExtractionPrefix,
                });
                const parsedExtract = this.parseChunkExtract(responseText);
                extracts.push({ chunkIndex: i, ...parsedExtract });
                controller.recordProgress(i + 1);
            }
        } finally {
            controller.dispose();
            if (input.abortSignal) {
                input.abortSignal.removeEventListener('abort', abortCombined);
            }
        }

        let merged = await this.reduceExtracts(extracts, 0, {
            outputLanguage,
            participantsRaw: input.participantsRaw,
        });
        const consolidationPayload: Record<string, unknown> = {
            meeting: {
                title: input.metadata.title,
                date: input.metadata.date,
                start_time: input.metadata.startTime,
                end_time: input.metadata.endTime,
                timezone: input.metadata.timezone,
                meeting_context: input.metadata.meetingContext,
                output_audience: input.metadata.outputAudience,
                confidentiality_level: input.metadata.confidentialityLevel,
                chair: input.metadata.chair,
                location: input.metadata.location,
                agenda: input.metadata.agenda,
                dual_output: input.metadata.dualOutput,
                minute_taker: input.metadata.minuteTaker
            },
            participants: this.parseParticipants(input.participantsRaw),
            participants_raw: input.participantsRaw,
            extracts: merged
        };

        // Include dictionary in consolidation for name/term consistency
        if (input.dictionaryContent && input.dictionaryContent.trim().length > 0) {
            consolidationPayload.terminology_dictionary = input.dictionaryContent;
        }

        // Include distilled context documents in consolidation for name/figure verification
        if (contextSummary && contextSummary.trim().length > 0) {
            consolidationPayload.context_documents = contextSummary;
        }

        // Payload guard: if oversized after reduction, demote low-confidence items
        // then trim largest arrays to fit under the budget.
        let payloadStr = JSON.stringify(consolidationPayload);
        if (payloadStr.length > MAX_CONSOLIDATION_CHARS) {
            const beforeSize = payloadStr.length;
            merged = this.demoteLowConfidenceItems(merged);
            consolidationPayload.extracts = merged;
            payloadStr = JSON.stringify(consolidationPayload);

            // If still oversized, trim from tail of largest array iteratively
            if (payloadStr.length > MAX_CONSOLIDATION_CHARS) {
                merged = this.trimExtractToFit(merged, consolidationPayload, MAX_CONSOLIDATION_CHARS);
                consolidationPayload.extracts = merged;
                payloadStr = JSON.stringify(consolidationPayload);
            }

            logger.warn('Minutes', `Consolidation payload reduced: ${beforeSize} → ${payloadStr.length} chars (limit: ${MAX_CONSOLIDATION_CHARS})`);
        }

        this.notify(this.plugin.t.minutes?.consolidating || 'Consolidating minutes...', 2000);

        // Split into cacheable stable header + volatile consolidation payload.
        // Same caching benefit as single-call: truncation retries reuse the
        // prefix, and regenerations of the same meeting (different persona,
        // re-run) cache-hit the system block.
        const stableConsolidationHeader = buildStyleConsolidationPrompt({
            minutesStyle,
            outputLanguage,
            useGTD,
            styleReference: styleGuide,
            dualOutput: input.metadata.dualOutput,
            meetingContext: input.metadata.meetingContext,
            outputAudience: input.metadata.outputAudience,
            dictionaryContent: input.dictionaryContent,
            contextSummary,
            customInstructions: input.customInstructions,
        });
        const volatileConsolidationPayload = JSON.stringify(consolidationPayload);

        // Scale token budget based on extract payload size.
        // Heuristic: output JSON is typically ~60-80% of the extract payload size.
        // Start with a budget that can accommodate the expected output to avoid retries.
        const scaledOptions = this.scaleConsolidationBudget(payloadStr.length, CONSOLIDATION_OPTIONS);

        const responseText = await this.callLLM(volatileConsolidationPayload, {
            ...scaledOptions,
            stablePrefix: stableConsolidationHeader,
        });
        return readMinutesAnswer(responseText);
    }

    /**
     * Scale the consolidation token budget based on extract payload size.
     * Heuristic: the final MinutesJSON output is typically 60-80% of the input extract size.
     * Estimate needed tokens = (payloadChars * 0.75) / charsPerToken, clamped to [base, 64000].
     */
    private scaleConsolidationBudget(payloadChars: number, baseOptions: SummarizeOptions): SummarizeOptions {
        const CHARS_PER_TOKEN = 4;
        const MAX_OUTPUT_TOKENS = 64000;
        const estimatedOutputChars = payloadChars * 0.75;
        const estimatedTokens = Math.ceil(estimatedOutputChars / CHARS_PER_TOKEN);
        const baseTokens = baseOptions.maxTokens || 16384;
        const scaledTokens = Math.min(Math.max(estimatedTokens, baseTokens), MAX_OUTPUT_TOKENS);

        if (scaledTokens !== baseTokens) {
            logger.debug('Minutes', `Consolidation budget scaled: ${baseTokens} → ${scaledTokens} tokens (payload: ${payloadChars} chars)`);
        }

        return scaledTokens === baseTokens ? baseOptions : { ...baseOptions, maxTokens: scaledTokens };
    }

    private parseChunkExtract(responseText: string): Omit<ChunkExtract, 'chunkIndex'> {
        const parsed = tryExtractJson(responseText) as Partial<ChunkExtract> | null;
        if (!parsed || typeof parsed !== 'object') {
            throw new Error('Failed to extract JSON from chunk response');
        }

        const fields = ['actions', 'decisions', 'risks', 'notable_points', 'open_questions', 'deferred_items'] as const;
        let missingCount = 0;
        const parsedRec = parsed as Record<string, unknown>;
        for (const field of fields) {
            if (!Array.isArray(parsedRec[field])) {
                missingCount++;
                logger.warn('Minutes', `parseChunkExtract: missing field "${field}", defaulting to []`);
            }
        }
        if (missingCount === fields.length) {
            throw new Error('LLM response contained no recognizable extract fields');
        }

        return {
            actions: parsed.actions || [],
            decisions: parsed.decisions || [],
            risks: parsed.risks || [],
            notable_points: parsed.notable_points || [],
            open_questions: parsed.open_questions || [],
            deferred_items: parsed.deferred_items || []
        };
    }

    private mergeChunkExtracts(extracts: ChunkExtract[]): ChunkExtract {
        const merged: ChunkExtract = {
            chunkIndex: -1,
            actions: [],
            decisions: [],
            risks: [],
            notable_points: [],
            open_questions: [],
            deferred_items: []
        };

        const fields = ['actions', 'decisions', 'risks', 'notable_points', 'open_questions'] as const;
        const seenSets: Record<string, Set<string>> = {};
        for (const f of fields) seenSets[f] = new Set<string>();

        for (const extract of extracts) {
            for (const field of fields) {
                for (const item of extract[field]) {
                    const key = this.normalizeForDedup(item.text);
                    if (!seenSets[field].has(key)) {
                        seenSets[field].add(key);
                        (merged[field] as Array<typeof item>).push(item);
                    }
                }
            }
            // deferred_items are not deduplicated: they are rarer, less structured
            // (no consistent `text` field for normalization), and the consolidation
            // LLM resolves any duplicates during final synthesis.
            merged.deferred_items.push(...(extract.deferred_items || []));
        }

        return merged;
    }

    private normalizeForDedup(text: string): string {
        return (text || '').toLowerCase().replace(/\s+/g, ' ').trim().substring(0, 120);
    }

    /**
     * Move low-confidence items from primary arrays to open_questions for review.
     * Preserves discoverability without bloating the consolidation payload.
     */
    private demoteLowConfidenceItems(extract: ChunkExtract): ChunkExtract {
        const demotable = ['actions', 'decisions', 'notable_points'] as const;
        const result = { ...extract };
        const demoted: OpenQuestion[] = [];

        for (const field of demotable) {
            const items = result[field] as Array<{ confidence?: string; text?: string }>;
            const kept: Array<{ confidence?: string; text?: string }> = [];
            for (const item of items) {
                if (item.confidence === 'low') {
                    demoted.push({
                        id: `Q${demoted.length + result.open_questions.length + 1}`,
                        text: `Review: ${item.text} (low confidence ${field.replace('_', ' ').replace(/s$/, '')})`,
                        confidence: 'low'
                    });
                } else {
                    kept.push(item);
                }
            }
            (result as Record<string, unknown>)[field] = kept;
        }

        result.open_questions = [...result.open_questions, ...demoted];
        return result;
    }

    /**
     * Trim the largest arrays iteratively until the serialized payload fits under maxChars.
     * Removes from the tail of the largest array each iteration.
     *
     * NOTE: Mutates `payloadShell.extracts` during size checks. The caller must
     * re-assign `payloadShell.extracts` after this call to ensure consistency.
     */
    private trimExtractToFit(
        extract: ChunkExtract,
        payloadShell: Record<string, unknown>,
        maxChars: number
    ): ChunkExtract {
        const result = {
            ...extract,
            actions: [...extract.actions],
            decisions: [...extract.decisions],
            risks: [...extract.risks],
            notable_points: [...extract.notable_points],
            open_questions: [...extract.open_questions],
            deferred_items: [...extract.deferred_items],
        };

        const trimmable = ['notable_points', 'open_questions', 'risks', 'actions', 'decisions'] as const;

        // Trim iteratively until under budget or nothing left to trim
        while (true) {
            payloadShell.extracts = result;
            if (JSON.stringify(payloadShell).length <= maxChars) break;

            // Find the largest trimmable array and remove from tail
            let largestField: typeof trimmable[number] = 'notable_points';
            let largestSize = 0;
            for (const field of trimmable) {
                if (result[field].length > largestSize) {
                    largestSize = result[field].length;
                    largestField = field;
                }
            }

            if (largestSize === 0) break; // nothing left to trim
            result[largestField].pop();
        }

        return result;
    }

    /**
     * Recursively reduce extracts via LLM-based intermediate merging.
     * At ≤HIERARCHICAL_THRESHOLD extracts, uses the existing programmatic merge (no LLM).
     */
    private async reduceExtracts(
        extracts: ChunkExtract[],
        depth = 0,
        mergeContext?: IntermediateMergeContext
    ): Promise<ChunkExtract> {
        if (extracts.length <= HIERARCHICAL_THRESHOLD || depth >= MAX_REDUCTION_DEPTH) {
            return this.mergeChunkExtracts(extracts);
        }

        const batches = this.batchExtracts(extracts, HIERARCHICAL_THRESHOLD);
        const reduced: ChunkExtract[] = [];
        const pass = depth + 1;

        for (let i = 0; i < batches.length; i++) {
            const batch = batches[i];

            // Single-item batches need no merging — pass through
            if (batch.length === 1) {
                reduced.push(batch[0]);
                continue;
            }

            this.notify(
                (this.plugin.t.minutes?.intermediateConsolidation || 'Consolidating group {current}/{total} (pass {pass})...')
                    .replace('{current}', String(i + 1))
                    .replace('{total}', String(batches.length))
                    .replace('{pass}', String(pass)),
                2000
            );

            // Same caching split as chunk extraction + single-call paths:
            // merge prompt header is stable across all merge calls in one
            // reduction pass (and across passes within the same meeting),
            // only the batch JSON changes per call.
            const stableMergeHeader = buildIntermediateMergePrompt(mergeContext);
            const volatileBatchPayload = `Extracts to merge:\n${JSON.stringify(batch)}`;
            const responseText = await this.callLLM(volatileBatchPayload, {
                ...MERGE_OPTIONS,
                stablePrefix: stableMergeHeader,
            });
            const parsed = this.parseChunkExtract(responseText);
            reduced.push({ chunkIndex: -1, ...parsed });
        }

        return this.reduceExtracts(reduced, depth + 1, mergeContext);
    }

    private batchExtracts(extracts: ChunkExtract[], size: number): ChunkExtract[][] {
        const batches: ChunkExtract[][] = [];
        for (let i = 0; i < extracts.length; i += size) {
            batches.push(extracts.slice(i, i + size));
        }
        return batches;
    }

    /**
     * F2c/F5 — Run the deterministic speaker-attribution post-pass against
     * the parsed minutes JSON. Rewrites `action.owner` in-place using
     * provenance + language-specific rules.
     *
     * Graceful degradation:
     *   - No `labelledTranscript` → returns ['missing-labelled-transcript'] warning
     *   - Empty `actions` array → no-op, returns []
     *   - Strategy error → caught, returns ['attribution-error: ...'] warning;
     *     actions remain as the LLM produced them
     *
     * Returns a list of human-readable warning strings that the caller
     * pushes into the minutes warnings channel.
     */
    private applySpeakerAttribution(
        json: import('./prompts/minutesPrompts').MinutesJSON,
        input: MinutesGenerationInput
    ): string[] {
        const warnings: string[] = [];
        if (!json.actions || json.actions.length === 0) return warnings;

        if (!input.labelledTranscript) {
            // No labelled transcript → can't do provenance-based attribution.
            // We still keep the LLM's actions verbatim (graceful degradation
            // per R1 H4 layer-2). One warning is enough — actions already
            // carry the LLM's owner.
            warnings.push(
                'Speaker-based attribution skipped: no labelled transcript available — action owners reflect LLM inference only'
            );
            return warnings;
        }

        const languageCode = input.transcriptLanguageCode || input.labelledTranscript.languageCode || 'und';
        const participants = this.parseParticipants(input.participantsRaw).map((p) => p.name);

        try {
            const result = applyDeterministicAttribution(
                {
                    actions: json.actions,
                    labelledTranscript: input.labelledTranscript,
                    speakerMapping: input.speakerMapping ?? {},
                    participants,
                },
                languageCode
            );
            if (!result.ok) {
                warnings.push(`Speaker attribution failed: ${result.error}`);
                return warnings;
            }
            // Rewrite actions in-place on the json object.
            json.actions = result.value.actions;
            // Map flags → human-readable warnings.
            for (const flag of result.value.flags) {
                if (flag.detail) {
                    warnings.push(flag.detail);
                } else {
                    warnings.push(`${flag.kind}${flag.actionId ? ` (action ${flag.actionId})` : ''}`);
                }
            }
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            warnings.push(`Speaker attribution threw: ${message}`);
        }

        return warnings;
    }

    private parseParticipants(raw: string): import('./prompts/minutesPrompts').Participant[] {
        return raw
            .split('\n')
            .map(line => line.trim())
            .filter(line => line.length > 0)
            .map(line => {
                const cleaned = line.replace(/^[-*]\s+/, '');
                // Parse pipe-separated format: Name | Title | Company
                const parts = cleaned.split('|').map(p => p.trim());
                if (parts.length >= 3) {
                    return {
                        name: parts[0],
                        role: parts[1] || undefined,
                        organisation: parts[2] || undefined
                    };
                }
                if (parts.length === 2) {
                    return {
                        name: parts[0],
                        role: parts[1] || undefined
                    };
                }
                // Legacy format: "Name (Role) - Present" or "Name (Role)"
                const legacyMatch = cleaned.match(/^(.+?)\s*\(([^)]+)\)\s*(?:-\s*\w+)?$/);
                if (legacyMatch) {
                    return {
                        name: legacyMatch[1].trim(),
                        role: legacyMatch[2].trim()
                    };
                }
                return { name: cleaned };
            });
    }

    private async callLLM(prompt: string, options?: SummarizeOptions): Promise<string> {
        const startTime = Date.now();
        logger.debug('Minutes', `LLM call — maxTokens: ${options?.maxTokens ?? 'default'}, thinking: ${options?.disableThinking ? 'off' : 'on'}, prompt: ${prompt.length} chars`);
        const response = await this.send(prompt, this.bounded(options));
        logger.debug('Minutes', `LLM response — ${Date.now() - startTime}ms, content: ${response.content?.length ?? 0} chars, success: ${response.success}`);
        if (!response.success || !response.content) {
            if (response.declined) throw new DeclinedError(response.error);
            throw new Error(response.error || 'Failed to generate minutes');
        }
        return this.retryIfTruncated(response.content, prompt, options);
    }

    /** If the response looks like truncated JSON (unbalanced braces) and a maxTokens
     *  budget was set, retry with escalating budgets (2x → 4x → cap) up to
     *  MAX_TRUNCATION_RETRIES times. Returns the longest successful response,
     *  or the last attempt's content if all retries still truncate.
     *  Cap at 64K output tokens — hard limit for Claude Sonnet/Opus. */
    private async retryIfTruncated(content: string, prompt: string, options?: SummarizeOptions): Promise<string> {
        if (!options?.maxTokens) return content;
        if (!this.looksLikeTruncatedJson(content)) return content;

        const MAX_OUTPUT_TOKENS = 64000; // Claude model hard cap
        let bestContent = content;
        let currentBudget = options.maxTokens;

        for (let attempt = 1; attempt <= MAX_TRUNCATION_RETRIES; attempt++) {
            currentBudget = Math.min(currentBudget * 2, MAX_OUTPUT_TOKENS);

            logger.warn('Minutes', `Response looks truncated (${bestContent.length} chars, unbalanced braces). Retry ${attempt}/${MAX_TRUNCATION_RETRIES} with maxTokens: ${currentBudget}.`);

            const startTime = Date.now();
            const retryOptions = { ...options, maxTokens: currentBudget };
            const retry = await this.send(prompt, this.bounded(retryOptions));

            logger.debug('Minutes', `Truncation retry ${attempt} — ${Date.now() - startTime}ms, maxTokens: ${currentBudget}, success: ${retry.success}, content: ${retry.content?.length ?? 0} chars`);

            // Cut-off minutes are not kept as complete when the longer request is declined.
            if (retry.declined) throw new DeclinedError(retry.error);
            if (retry.success && retry.content) {
                bestContent = retry.content;
                // If this attempt produced complete JSON, stop retrying
                if (!this.looksLikeTruncatedJson(bestContent)) {
                    logger.debug('Minutes', `Truncation resolved on retry ${attempt} (${bestContent.length} chars).`);
                    return bestContent;
                }
            }

            // If we've already hit the cap, no point retrying with the same budget
            if (currentBudget >= MAX_OUTPUT_TOKENS) {
                logger.warn('Minutes', `Hit max output token cap (${MAX_OUTPUT_TOKENS}). Returning best content (${bestContent.length} chars).`);
                break;
            }
        }

        return bestContent;
    }

    /** Detect likely truncation: content contains a JSON opening brace but braces
     *  are unbalanced (output was cut off mid-JSON by token limit). */
    private looksLikeTruncatedJson(content: string): boolean {
        const firstBrace = content.indexOf('{');
        if (firstBrace === -1) return false;
        // Count brace depth, skipping string literals
        const jsonPart = content.slice(firstBrace);
        return this.hasUnbalancedBraces(jsonPart);
    }

    private hasUnbalancedBraces(text: string): boolean {
        let depth = 0;
        let inString = false;
        let escape = false;
        for (const ch of text) {
            if (escape) { escape = false; continue; }
            if (ch === '\\' && inString) { escape = true; continue; }
            if (ch === '"') { inString = !inString; continue; }
            if (inString) continue;
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
            if (depth === 0) return false;
        }
        return true;
    }

    /**
     * Multi-segment minutes entry point (Plan D5 / R3-H4).
     *
     * Distinct from `generateMinutes()` so we don't have to migrate the 30+
     * legacy call sites to `Result<T>`. Returns `Result<MinutesGenerationResult>`:
     *   - ok({...})            → success or partial-success (failed segments rendered as callouts)
     *   - err('cancelled')     → user aborted; no note written
     *   - err('no-segments')   → input.segments was empty
     *   - err('all-segments-failed') → every segment errored; no note written
     */
    async generateMultiSegmentMinutes(
        input: MultiSegmentInput & { outputFolder: string },
        opts: { signal?: AbortSignal; onProgress?: (current: number, total: number, name: string) => void } = {},
    ): Promise<Result<MinutesGenerationResult>> {
        const datePart = input.metadata.date || new Date().toISOString().slice(0, 10);
        const safeTitle = sanitizeFileName(input.metadata.title || 'Meeting Minutes');
        const meetingFolder = `${input.outputFolder}/${datePart} ${safeTitle}`;
        // Before the paid calls, whose result could not be saved; and again before writing, as the setting can change meanwhile.
        const writable = (): boolean => assertWritable(this.plugin.settings, 'create', meetingFolder).ok;
        if (!writable()) return err(MINUTES_FOLDER_PROTECTED);
        const extraction = await runMultiSegmentExtraction(this.plugin, input, opts);
        if (!extraction.ok) return err(extraction.error);
        if (extraction.value.cancelled) return err('cancelled');

        const { segments, consolidated } = extraction.value;
        const allFailed = segments.length > 0 && segments.every((s) => s.kind === 'failed');
        if (allFailed) return err('all-segments-failed');

        const minutesStyle: MinutesStyle = consolidated.metadata?.style ?? 'standard';
        const renderedMarkdown = renderMinutesFromJson(
            consolidated,
            minutesStyle,
            input.metadata.obsidianTasksFormat,
        );
        const fullMarkdown = buildMinutesMarkdown(renderedMarkdown, null, {
            includeTasks: input.metadata.obsidianTasksFormat,
            actions: consolidated.actions || [],
        });

        if (!writable()) return err(MINUTES_FOLDER_PROTECTED);
        await ensureFolderExists(this.plugin.app.vault, meetingFolder);

        const frontmatter = buildMinutesFrontmatter({
            json: consolidated,
            fallbackTitle: input.metadata.title,
            fallbackDate: input.metadata.date,
        });
        const jsonComment = buildMinutesJsonComment(consolidated);
        const fullContent = `---\n${frontmatter}---\n\n${fullMarkdown}\n\n${jsonComment}`;

        const minutesFileName = `${datePart} ${safeTitle} — Minutes.md`;
        const targetPath = await getAvailableFilePath(this.plugin.app.vault, meetingFolder, minutesFileName);
        await this.plugin.app.vault.create(targetPath, fullContent);

        return ok({ filePath: targetPath, markdown: fullMarkdown, json: consolidated });
    }
}
