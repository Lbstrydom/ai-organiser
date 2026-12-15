/**
 * Tasks in machine text, found without a model: an open checkbox, or a sentence that STARTS with an explicit cue
 * ("remind me to", "task:", "to do:"). Ordinary speech ("I need to...") is never turned into a task; the inbox sweep
 * reads that. The person edits the list in the review before anything is written. Pure.
 */
import { nonBodyLines } from '../../utils/markdownRegions';

const OPEN_TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.*)$/;
const ANY_TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[[^\]]?\]/;
const LIST_PREFIX = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]?\]\s*)?/;
/** A cue counts only at the start of a sentence. "to do" is weak: it needs its colon. */
const CUE_PATTERN = '(?:(?:task|to[- ]?do)\\s*:|remind me to\\b)';
const CUE = new RegExp(`^${CUE_PATTERN}\\s*(.*)$`, 'i');
/** The same cues, tested at a sentence break: sticky, so it reads the cue where it stands and nothing after it. */
const CUE_AT = new RegExp(CUE_PATTERN, 'iy');

function cueStartsAt(line: string, at: number): boolean {
    CUE_AT.lastIndex = at;
    return CUE_AT.test(line);
}

/** Body lines only: nothing inside a code fence or frontmatter. */
function bodyLines(text: string): string[] {
    const lines = text.split(/\r?\n/);
    const hidden = nonBodyLines(lines);
    return lines.filter((_, i) => !hidden[i]);
}

/** The open task lines of a note, as written (trimmed). */
export function openTaskLines(text: string): string[] {
    return bodyLines(text).filter((l) => OPEN_TASK.test(l)).map((l) => l.trim());
}

/** Every checkbox line of a note, ticked or not (nothing inside code or frontmatter). */
export function checkboxLines(text: string): string[] {
    return bodyLines(text).filter((l) => ANY_TASK.test(l));
}

/** What makes two tasks the same one: the wording, case, spacing and a closing full stop aside. Symbols count ("C#" is not "C++"). */
export function taskKey(line: string): string {
    // The escapes `defuse` writes are not part of the wording: a typed "#support" and a written "\#support" are one task.
    return line.replace(LIST_PREFIX, '').replace(/\\(?=[#[])/g, '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[\s.!?]+$/, '').trim();
}

/** A full stop after one of these (or after a single letter) does not end a sentence. */
const ABBREVIATION = /(?:^|[\s(.])(?:dr|mr|mrs|ms|prof|sr|jr|st|vs|etc|no|approx|e\.g|i\.e|\p{L})\.$/iu;

/** Longer than any abbreviation with the character before it. */
const LOOK_BACK = 12;

/** The sentences of a line, each exactly as it stands in it. */
function sentencesOf(line: string): string[] {
    const out: string[] = [];
    let from = 0;
    for (const m of line.matchAll(/[.!?]["”]?\s+/g)) {
        const at = m.index + m[0].length;
        // Only the word before the stop is looked at (a long transcript is not rescanned). A cue always starts a sentence of its own.
        if (ABBREVIATION.test(line.slice(Math.max(0, m.index - LOOK_BACK), m.index + 1)) && !cueStartsAt(line, at)) continue;
        out.push(line.slice(from, at).trimEnd());
        from = at;
    }
    if (from < line.length) out.push(line.slice(from));
    return out;
}

/**
 * The box of a list item, wherever the list sits (indented, quoted, nested). Used to escape machine text, so the only
 * real boxes the plugin makes from it are the ones in the task section.
 */
export const LIST_BOX = /^((?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)+)\[([^\]\n]?)\]/;

/** A task is machine text: it must not open a comment, a tag, a link or an embed. Applying it twice changes nothing. */
function defuse(text: string): string {
    return text
        .replaceAll('<!--', '&lt;!--')
        .replaceAll('-->', '--&gt;')
        .replace(/(^|\s)#(?=[\p{L}\p{N}_])/gu, '$1\\#')
        .replace(/\\?\[\[/g, '\\[[')
        .replaceAll('![', '!\\[');
}

/**
 * Reviewed rows ready to be written: each as one line with its wording as it is (a list marker aside), structure
 * escaped. Every row with words is kept, repeats included: the person saw the list. Applying it twice changes nothing.
 */
export function taskTexts(raw: readonly string[]): string[] {
    return raw.map((row) => defuse(row.replace(/[\r\n]+/g, ' ').replace(LIST_PREFIX, '').trim())).filter((text) => taskKey(text) !== '');
}

export interface HeardTask {
    /** The proposed task: the whole sentence (or the box's wording), defused, never shortened */
    text: string;
    /** The sentence or line of the machine text it came from, as it is */
    source: string;
}

/** "Task: nothing", "do not call", "never mind": the sentence says there is no task, or what not to do. */
const NEGATED = /^(?:no|not|none|nothing|never|don['’]?t|do not|does not|did not)\b|\b(?:never mind|no need to)\b/i;
/** "Don't forget to…", "not miss…": a reminder to do it, however it is phrased. */
const AFFIRMING = /^(?:don['’]?t|do not|never|not)\s+(?:forget|miss)\b/i;
/** Somebody else's words, retold. */
const REPORTED = /\b(?:he|she|they)\s+(?:said|says|told|asked|wrote)\b|,\s*\p{L}+\s+(?:said|says)[.!?"”]*$/iu;
/** The rules every candidate meets, a checkbox as much as a sentence: not quoted, not retold, not saying what not to do. */
function isTask(said: string, rest: string): boolean {
    return !/^["“]/.test(said) && (AFFIRMING.test(rest) || !NEGATED.test(rest)) && !REPORTED.test(said);
}

/**
 * `[00:13 - 00:16] Louis: ` at the start of a transcript line. Plaud puts the speaker in exactly this slot, so a label is stripped only
 * when it looks like a name: one to three words of letters, digits, `.`, an apostrophe, `-` or space, not made only of digits, no URL scheme
 * and not one of the cues the sentence rules read ("Action item:", "Note:"). Anything else is kept, so an ambiguous prefix is never lost.
 */
const SEGMENT_TIME = /^\s*\[\d{1,4}:\d{2}(?::\d{2})? - \d{1,4}:\d{2}(?::\d{2})?\]\s+/;
const SPEAKER = /^([^:\]\n]{1,40}):\s+/;
const LABEL_SHAPE = /^[\p{L}\p{N}.'’ -]+$/u;
export const PROTECTED_CUES = new Set(['task', 'todo', 'to-do', 'to do', 'action', 'action item', 'reminder', 'follow up', 'follow-up', 'next step', 'note', 'decision']);
const URL_SCHEMES = new Set(['http', 'https', 'ftp', 'file', 'mailto']);
export function isSpeakerLabel(label: string): boolean {
    const norm = label.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!norm || PROTECTED_CUES.has(norm) || URL_SCHEMES.has(norm) || !LABEL_SHAPE.test(norm)) return false;
    const words = norm.split(' ');
    return words.length <= 3 && !words.every((w) => /^\d+$/.test(w));
}
function withoutSegmentPrefix(line: string): string {
    const time = SEGMENT_TIME.exec(line);
    if (!time) return line;
    const rest = line.slice(time[0].length);
    const speaker = SPEAKER.exec(rest);
    if (!speaker || !isSpeakerLabel(speaker[1])) return rest;
    return rest.slice(speaker[0].length);
}

/** How many quotations are open after this text: curly quotes nest, a straight one opens or closes. */
function quoteDepth(text: string, depth: number): number {
    let open = depth;
    for (const mark of text.match(/["“”]/g) ?? []) open = mark === '“' || (mark === '"' && open === 0) ? open + 1 : Math.max(0, open - 1);
    return open;
}

/**
 * The tasks in machine text (a transcript or digitised text), never typed text: open checkboxes, and whole sentences that
 * START with a cue. A sentence inside a quotation, retold speech and "nothing to do" are left alone.
 */
export function spokenTasks(machineText: string, opts: { segmentPrefix?: boolean } = {}): HeardTask[] {
    const found: HeardTask[] = [];
    let quotes = 0;
    for (const raw of bodyLines(machineText)) {
        // A linked Plaud transcript: each line starts with its time span and speaker, which is not part of the sentence.
        const line = opts.segmentPrefix === true ? withoutSegmentPrefix(raw) : raw;
        // A blank line ends a paragraph, and with it a quotation nobody closed.
        if (line.trim() === '') quotes = 0;
        if (ANY_TASK.test(line)) {
            // Only an open box is a task; a ticked one is done whatever it says.
            const open = OPEN_TASK.exec(line)?.[1];
            if (open !== undefined && quotes === 0 && isTask(open, CUE.exec(open)?.[1] ?? open)) found.push({ text: open, source: line.trim() });
            quotes = quoteDepth(line, quotes);
            continue;
        }
        for (const sentence of sentencesOf(line)) {
            const quoted = quotes > 0;
            quotes = quoteDepth(sentence, quotes);
            const said = sentence.replace(LIST_PREFIX, '').trim();
            const rest = CUE.exec(said)?.[1].replace(/[\s.!?]+$/, '');
            if (quoted || !rest || !isTask(said, rest)) continue;
            found.push({ text: said, source: sentence.trim() });
        }
    }
    const seen = new Set<string>();
    return found.flatMap((task) => {
        const [text] = taskTexts([task.text]);
        if (text === undefined || seen.has(taskKey(text))) return [];
        seen.add(taskKey(text));
        return [{ text, source: task.source }];
    });
}

/** Said above the sentences carried over from the part of a long recording that is not held. */
export const LATER_TASKS_HEADING = 'Tasks heard later in the recording:';
/** Said when even the carried tasks do not all fit, so the reader knows to look in the recording. */
export const TASKS_LEFT_OUT = 'Some later items did not fit here. Check the recording for them.';

/** The last line end at or before `cut`, else the last sentence end (a transcription is often one long line), else `cut`. */
function cutPoint(text: string, cut: number): number {
    const lineEnd = text.lastIndexOf('\n', cut);
    if (lineEnd > 0) return lineEnd;
    let end = 0;
    for (const m of text.slice(0, cut + 1).matchAll(/[.!?](?=\s)/g)) end = m.index + 1;
    return end > 0 ? end : cut;
}

/**
 * Machine text cut to `max` characters for the journal, keeping every task said after the cut: its own sentence is
 * carried to the TOP, under a heading (nothing the cut leaves open, a code fence or a quotation, can hide it there),
 * so the review and the write find it like any other. The cut falls on a line or sentence end. Pure.
 */
export function holdMachineText(full: string, max: number, opts: { segmentPrefix?: boolean } = {}): string {
    if (full.length <= max) return full;
    const all = spokenTasks(full, opts);
    let cut = max;
    for (;;) {
        const head = full.slice(0, cutPoint(full, cut));
        const inHead = new Set(spokenTasks(head, opts).map((t) => taskKey(t.text)));
        const later = all.filter((t) => !inHead.has(taskKey(t.text))).map((t) => t.source);
        // Tasks come first: they may take the whole allowance. Whole sentences only, never one cut in half.
        const room = max - LATER_TASKS_HEADING.length - TASKS_LEFT_OUT.length - 4;
        let tasks = '';
        let leftOut = false;
        for (const source of later) {
            const next = `${tasks}${source}\n\n`;
            if (next.length <= room) tasks = next;
            else leftOut = true;
        }
        if (tasks === '' && !leftOut) return head;
        const carried = tasks === '' ? '' : `${LATER_TASKS_HEADING}\n\n${tasks}`;
        const top = `${carried}${leftOut ? `${TASKS_LEFT_OUT}\n\n` : ''}`;
        if (top.length + head.length <= max) return `${top}${head}`;
        // Making room shortens the head, which may move more tasks to the top: cut again. `cut` only shrinks.
        cut = Math.min(cut - 1, max - top.length);
    }
}
