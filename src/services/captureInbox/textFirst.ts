/**
 * Source selection. Attached audio is always transcribed: a short caption ("voice note from the train")
 * is not what was said. The user's own words are kept as typed, above the transcript. Images stay
 * text-first: a note with usable text has its images read only when the setting asks for it. Pure.
 */
import { findMarkedBlock } from '../../utils/ownedBlock';
import { CAPTURE_BLOCK_END, CAPTURE_BLOCK_START, CAPTURE_TASKS_END, CAPTURE_TASKS_START } from './captureTypes';
import type { CaptureSource, InsertedSpans, SkipReason } from './captureTypes';
import { ownsTaskRegion } from './enrichmentBlock';
import { PLAUD_MARKERS } from '../plaudImport/plaudBlock';

const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
/** A run of letters or digits is a word; each Han, Hiragana or Katakana character counts as one (no spaces in those scripts). */
const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])+/gu;
/** Notes longer than this are not read for words: bounded work on a hostile or pasted note. */
const MAX_SCAN_CHARS = 120_000;

/** Removes the parts of a line that are not words the user wrote. */
function stripNoise(text: string): string {
    return text
        .replace(/!\[\[[^\]\n]{0,300}\]\]/g, ' ')
        .replace(/!\[[^\]\n]{0,300}\]\([^)\n]{0,500}\)/g, ' ')
        .replace(/\[\[[^\]\n]{0,300}\]\]/g, ' ')
        .replace(/\[[^\]\n]{0,300}\]\([^)\n]{0,500}\)/g, ' ')
        .replace(/<[^>\n]{0,300}>/g, ' ')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
        .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');
}

/**
 * The text without what the plugin added: its block, and the task section only when the plugin is known to have written
 * it. Found by the shared owned-block grammar. Marker text in a sentence or a code fence, damaged markers and a task
 * section the user left stay: they cannot be shown to be the plugin's.
 */
function withoutPluginBlocks(body: string, inserted?: Pick<InsertedSpans, 'tasksCreated'>): string {
    // The one ownership rule, judged on the note as it is: a record AND the block it was written with.
    const ownTasks = ownsTaskRegion(body, inserted);
    let text = body;
    const owned = [[CAPTURE_BLOCK_START, CAPTURE_BLOCK_END], ...(ownTasks ? [[CAPTURE_TASKS_START, CAPTURE_TASKS_END]] : [])];
    for (const [start, end] of owned) {
        const found = findMarkedBlock(text, { start, end });
        if (found.ok && found.value) text = text.slice(0, found.value.start) + text.slice(found.value.end);
    }
    return text;
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * What the user wrote, as typed: only what is not theirs is removed (frontmatter, the plugin block, a heading that
 * merely repeats the file name) and the blank lines around it. Links, URLs, dates, clock times, indentation and line endings stay. This is the text that is shown, held and copied
 * into a note; it is never fed to a prompt or a word count (use {@link usableText} for those).
 */
export function userText(body: string, fileName: string, inserted?: Pick<InsertedSpans, 'tasksCreated'>): string {
    const text = withoutPluginBlocks(body.replace(FRONTMATTER, ''), inserted);
    // Only a HEADING that repeats the file name goes (a transport adds it); every other line, its indentation and its line endings stay as typed.
    // Compared exactly (case and spacing aside): a heading that differs in a date or a link is the user's own words.
    const nameKey = squash(fileName.replace(/\.[^.]+$/, ''));
    let fence: { char: string; len: number } | null = null;
    const kept = nameKey ? (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).filter((line) => {
        // A heading shown inside a code fence is the user's example, not a transport's title line.
        const opener = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r?\n$/, ''));
        if (opener) {
            // A fence closes only on the same character, at least as long, with nothing after it.
            if (fence === null) fence = { char: opener[1][0], len: opener[1].length };
            else if (opener[1][0] === fence.char && opener[1].length >= fence.len && opener[2].trim() === '') fence = null;
            return true;
        }
        if (fence !== null) return true;
        return !(/^\s{0,3}#+\s/.test(line) && squash(line.replace(/^\s*#+\s*/, '')) === nameKey);
    }) : [text];
    // Blank lines around the text are not text; trailing spaces on the last line stay (they can be a Markdown line break).
    return kept.join('').replace(/^(?:[ \t]*\r?\n)+/, '').replace(/(?:\r?\n[ \t]*)+$/, '');
}

/**
 * The words the user actually wrote, for COUNTING and for prompts only: frontmatter, the plugin block, embeds, links,
 * bare URLs, dates and clock times, and a heading that merely repeats the file name are not text. Never written back to a note.
 */
export function usableText(body: string, fileName: string, opts: { plaudBlock?: boolean } = {}): string {
    // Only a note whose Plaud transcript is validated has its link block taken out: it is the plugin's link, not words the person wrote.
    const text = opts.plaudBlock === true ? withoutPlaudBlock(body) : body;
    return ownText(text, fileName, stripNoise);
}

function withoutPlaudBlock(body: string): string {
    const found = findMarkedBlock(body, PLAUD_MARKERS);
    return found.ok && found.value ? body.slice(0, found.value.start) + body.slice(found.value.end) : body;
}

function ownText(body: string, fileName: string, keep: (line: string) => string): string {
    // Words are counted before Accept, when no task section is the plugin's yet.
    const text = withoutPluginBlocks(body.slice(0, MAX_SCAN_CHARS).replace(FRONTMATTER, ''));
    const nameKey = squash(stripNoise(fileName.replace(/\.[^.]+$/, '')));
    return text
        .split(/\r?\n/)
        .filter((line) => !(nameKey && squash(stripNoise(line.replace(/^#+\s*/, ''))) === nameKey))
        .map(keep)
        .join('\n')
        .trim();
}

export function wordCount(text: string): number {
    return (text.match(WORD) ?? []).length;
}

export interface TextFirstInput {
    /** The capture note body ('' for a bare media capture) */
    body: string;
    fileName: string;
    audioCount: number;
    imageCount: number;
    /** Attachments whose format is unsupported (named in the review) */
    unsupportedCount: number;
    minWords: number;
    /** `captureDigitiseImages`: digitise images even when the note has usable text */
    digitiseImagesWithText: boolean;
    /** The existing `digitisation` feature flag */
    digitisationEnabled: boolean;
    maxImages: number;
    /** Linked Plaud transcripts (only passed when there are some, so a plan without them is what it always was) */
    transcriptCount?: number;
}

export interface TextFirstPlan {
    source: CaptureSource | null;
    useNoteText: boolean;
    transcribeAudio: boolean;
    /** How many images to digitise (already capped) */
    digitiseImages: number;
    /** Present (true) only when a linked Plaud transcript is read */
    readTranscripts?: true;
    skip?: SkipReason;
}

export function planSources(input: TextFirstInput): TextFirstPlan {
    const transcripts = input.transcriptCount ?? 0;
    const words = wordCount(usableText(input.body, input.fileName, transcripts > 0 ? { plaudBlock: true } : {}));
    const hasUsable = words >= Math.max(1, input.minWords);
    const imagesAllowed = input.digitisationEnabled ? Math.min(input.imageCount, Math.max(0, input.maxImages)) : 0;

    const transcribeAudio = input.audioCount > 0;
    const digitise = hasUsable && !input.digitiseImagesWithText ? 0 : imagesAllowed;
    // Beside a transcript even a two-word caption is the user's own text and is kept; the word threshold only decides about images.
    const useNoteText = hasUsable || ((transcribeAudio || transcripts > 0) && words > 0);

    const pieces = [useNoteText, transcribeAudio, transcripts > 0, digitise > 0].filter(Boolean).length;
    if (pieces === 0) {
        let skip: SkipReason = 'nothing-to-process';
        if (input.imageCount > 0 && !input.digitisationEnabled && input.audioCount === 0) skip = 'digitisation-off';
        else if (input.unsupportedCount > 0 && input.audioCount === 0 && input.imageCount === 0) skip = 'unsupported';
        return { source: null, useNoteText: false, transcribeAudio: false, digitiseImages: 0, skip };
    }

    let source: CaptureSource;
    if (pieces > 1) source = 'mixed';
    else if (useNoteText) source = 'note-text';
    else if (transcribeAudio || transcripts > 0) source = 'transcript';
    else source = 'digitised';

    return { source, useNoteText, transcribeAudio, digitiseImages: digitise, ...(transcripts > 0 ? { readTranscripts: true as const } : {}) };
}
