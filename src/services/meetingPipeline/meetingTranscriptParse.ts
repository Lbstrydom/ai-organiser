/**
 * Meeting transcripts that a meeting platform exported, read into the pipeline's `TranscriptLine[]`. Pure and FAIL-CLOSED: a shape it
 * does not recognise is `meeting-transcript-unreadable` and an export with no spoken line is `meeting-transcript-empty`, never a half
 * transcript that looks complete. Nothing in the file is executed or followed; it is text to show.
 *
 *  - WebVTT (`.vtt`): Teams names the speaker in a voice tag (`<v Louis Strydom>Hello</v>`), Zoom as a `Name: ` prefix on the cue text.
 *  - Plain text (a Teams or Meet `.docx` read to text, or a `.txt`): Teams writes `Name   0:03` above each turn; Meet writes `Name: text`
 *    lines under `00:05:00` stamp lines.
 *
 * The names are the platform's own: no speaker naming is needed and none is done.
 */
import { Result, err, ok } from '../../core/result';
import { ACTIVE_MARKUP } from '../plaudImport/plaudParse';
import type { TranscriptLine } from './transcriptFile';

export type TranscriptPlatform = 'teams' | 'zoom' | 'meet' | 'transcript';
export type TranscriptFormat = 'vtt' | 'docx' | 'text';

export interface ParsedMeetingTranscript {
    lines: TranscriptLine[];
    platform: TranscriptPlatform;
    format: TranscriptFormat;
}

/** A merged turn stays one readable line: consecutive cues of one speaker are joined up to this many characters. */
const MERGE_MAX_CHARS = 1200;
/**
 * A speaker as platforms write one: a capitalised name of up to six words, which may carry a comma (`Smith, John`), digits
 * (`Guest 2`), brackets (`Ann (Guest)`) or dots, or is written in a script without case (`李明`); or an email address (Teams shows some external guests by address). A line that starts
 * in lower case (`so the plan is: …`) is speech, not a speaker.
 */
const NAME = /^[\p{Lu}\p{Lo}][\p{L}\p{M}\p{N}.,'’()&-]*(?:[ \t]+[\p{L}\p{M}\p{N}(][\p{L}\p{M}\p{N}.,'’()&-]*){0,5}$/u;
const EMAIL = /^[^\s@:]{1,64}@[^\s@:]{1,190}\.[A-Za-z]{2,}$/;
/** A phone dial-in, shown with or without masking (`+44 20 7946 0000`, `+44 ** **** 0000`). */
const PHONE = /^\+?[\d*][\d* ().-]{4,}[\d*]$/;
/** Words that start a line like a speaker label but are a document's own headings */
const NOT_SPEAKERS = new Set(['attendees', 'participants', 'transcript', 'date', 'time', 'duration', 'meeting', 'title', 'recording', 'summary', 'notes', 'note', 'agenda', 'http', 'https']);
/** Teams and Meet narrate the transcription itself: not speech. */
const SYSTEM = /^(?:.{1,80} )?(?:started|stopped) (?:transcription|recording)\.?$|^transcription (?:started|stopped|ended)\b/i;

const CUE_TIMING = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s+-->\s+((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(?:\s.*)?$/;
const CLOCK = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/;

/** For a transcript that is compared with a recording's. Without options an import reads as it always did. */
export interface ReadOptions {
    /** false: every cue keeps its own time, instead of joining the turns of one speaker */
    merge?: boolean;
    /** Also read the other forms of a Teams page's text: the name and the time on lines of their own, or with one space between them */
    split?: boolean;
}

const normalise = (text: string): string => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim();

/** `hh:mm:ss.mmm` (or `mm:ss.mmm`) to whole seconds; null when it is not a cue time. */
function cueSeconds(text: string): number | null {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(text);
    if (!m) return null;
    return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function clockSeconds(text: string): number | null {
    const m = CLOCK.exec(text.trim());
    if (!m) return null;
    if (Number(m[3]) > 59 || (m[1] !== undefined && Number(m[2]) > 59)) return null;
    return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** Cue text as text: tags removed, the few entities VTT uses decoded (once, so `&amp;lt;` stays `&lt;`). */
const cueText = (raw: string): string => oneLine(raw.replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_m, e: string) => ENTITIES[e]));

export function speakerName(name: string): boolean {
    return (NAME.test(name) || EMAIL.test(name) || PHONE.test(name)) && !/[,.]$/.test(name) && !NOT_SPEAKERS.has(name.toLowerCase());
}

/** A `Name: text` split, or null when the start is not a plausible name. */
function speakerPrefix(text: string): { speaker: string; text: string } | null {
    const m = /^([^:]{1,60}):\s+(\S.*)$/.exec(text);
    if (!m) return null;
    const name = m[1].trim();
    if (!speakerName(name)) return null;
    return { speaker: name, text: m[2].trim() };
}

/** Consecutive lines of one speaker become one line (the first one's time), up to the merge size. */
function mergeTurns(lines: readonly TranscriptLine[]): TranscriptLine[] {
    const out: TranscriptLine[] = [];
    for (const l of lines) {
        const last = out[out.length - 1];
        if (last && last.speaker !== undefined && last.speaker === l.speaker && last.text.length + l.text.length < MERGE_MAX_CHARS) {
            out[out.length - 1] = { ...last, text: `${last.text} ${l.text}` };
        } else out.push({ ...l });
    }
    return out;
}

/** Every line is checked for markup a note must never take from outside; one such line refuses the whole transcript. */
const hasActiveMarkup = (lines: readonly TranscriptLine[]): boolean => lines.some((l) => ACTIVE_MARKUP.test(l.text) || ACTIVE_MARKUP.test(l.speaker ?? ''));

/**
 * Text from outside shows as text: `<` becomes `&lt;` (no HTML, so no remote image or link renders in the transcript or the note), and
 * an embed (`![…`) loses its `!`-bracket meaning. A VTT cue's own `&lt;img…&gt;` is decoded first, so it is caught here too.
 */
export const inert = (text: string): string => text.replace(/</g, '&lt;').replace(/!\[/g, '!\\[');

const finish = (lines: TranscriptLine[], platform: TranscriptPlatform, format: TranscriptFormat, opts: ReadOptions): Result<ParsedMeetingTranscript> => {
    const spoken = lines.filter((l) => l.text !== '' && !SYSTEM.test(l.text));
    if (spoken.length === 0) return err('meeting-transcript-empty');
    if (hasActiveMarkup(spoken)) return err('meeting-transcript-unreadable');
    const shown = spoken.map((l) => ({ ...l, text: inert(l.text), ...(l.speaker !== undefined ? { speaker: inert(l.speaker) } : {}) }));
    return ok({ lines: opts.merge === false ? shown : mergeTurns(shown), platform, format });
};

/** WebVTT: a `WEBVTT` header, then cue blocks. NOTE, STYLE and REGION blocks are skipped. A block that is none of these refuses the file. */
export function parseVtt(text: string, opts: ReadOptions = {}): Result<ParsedMeetingTranscript> {
    const blocks = normalise(text).split(/\n[ \t]*\n/).map((b) => b.split('\n').filter((l) => l.trim() !== '')).filter((b) => b.length > 0);
    if (blocks.length === 0 || !/^WEBVTT(?:[ \t].*)?$/.test(blocks[0][0].trim())) return err('meeting-transcript-unreadable');
    const cues: Array<{ at: number; voice?: string; text: string }> = [];
    for (const block of blocks.slice(1)) {
        if (/^(?:NOTE|STYLE|REGION)\b/.test(block[0].trim())) continue;
        const timingAt = CUE_TIMING.test(block[0].trim()) ? 0 : 1;
        const timing = CUE_TIMING.exec((block[timingAt] ?? '').trim());
        if (!timing) return err('meeting-transcript-unreadable');
        const at = cueSeconds(timing[1]);
        if (at === null) return err('meeting-transcript-unreadable');
        const payload = block.slice(timingAt + 1).join('\n');
        // Judged before the tags are stripped: markup that stripping would hide still refuses the file.
        if (ACTIVE_MARKUP.test(payload)) return err('meeting-transcript-unreadable');
        // A cue may hold more than one voice (`<v Alice>Hi</v> <v Bob>Hello</v>`): each voice is its own line, at the cue's time.
        const parts = payload.split(/(?=<v(?:\.[^\s>]*)?[ \t]+[^>]+>)/);
        for (const part of parts) {
            const voice = /^<v(?:\.[^\s>]*)?[ \t]+([^>]+)>/.exec(part)?.[1]?.trim();
            const text = cueText(part);
            if (voice || text !== '') cues.push({ at, ...(voice ? { voice } : {}), text });
        }
    }
    const voiced = cues.filter((c) => c.voice !== undefined).length;
    if (voiced > 0) {
        return finish(cues.map((c) => ({ at: c.at, ...(c.voice ? { speaker: oneLine(c.voice) } : {}), text: c.text })), 'teams', 'vtt', opts);
    }
    // Zoom: the speaker is a prefix. Taken only when most cues carry one, so an odd `Note: …` in an unlabelled file is not a speaker.
    const prefixed = cues.map((c) => speakerPrefix(c.text));
    const withPrefix = prefixed.filter((p) => p !== null).length;
    if (cues.length > 0 && withPrefix / cues.length >= 0.6) {
        return finish(cues.map((c, i) => { const p = prefixed[i]; return p ? { at: c.at, speaker: p.speaker, text: p.text } : { at: c.at, text: c.text }; }), 'zoom', 'vtt', opts);
    }
    return finish(cues.map((c) => ({ at: c.at, text: c.text })), 'transcript', 'vtt', opts);
}

/** Teams' turn header: the name, then (after a tab or two or more spaces) `m:ss` or `h:mm:ss`. */
const TEAMS_HEADER = /^(.{1,80}?)(?:\t+|[ \u00a0]{2,})((?:\d{1,2}:)?\d{1,2}:\d{2})$/;
/** Name particles that stay lower case inside a display name (`van der Berg, Jan`, `María de la Vega`). */
const PARTICLES = new Set(['van', 'der', 'den', 'de', 'del', 'della', 'di', 'da', 'das', 'dos', 'du', 'la', 'le', 'les', 'von', 'zu', 'ten', 'ter', 'bin', 'binti', 'al', 'el', 'y', 'e', 'st', 'mc']);
/** One word of a display name: capitalised or caseless (`Jan`, `李明`, `Jr.`, `4B`), a particle, or a bracketed tag (`(Guest)`, `[EXT]`). */
const NAME_WORD = /^(?:[\p{Lu}\p{Lt}\p{Lo}\p{N}][\p{L}\p{M}\p{N}.'’&_-]*|\([^()]{1,30}\)|\[[^[\]]{1,30}\]),?$/u;

/**
 * A display name as Teams writes one in front of the clock. Looser than {@link NAME}, because the clock already marks the line: up to
 * ten words, lower-case name particles (`van der Berg, Jan`), a trailing dot (`John Smith Jr.`), a tenant tag (`Jane Doe [EXT]`,
 * `Bob | Contoso`, `Ann Lee - Contoso`), an email address or a phone dial-in. Every other word is capitalised, so ordinary speech
 * (`we finish at`, `The score was`) is not a name. It cannot end in a comma.
 */
function teamsName(name: string): boolean {
    if (NOT_SPEAKERS.has(name.toLowerCase()) || /,$/.test(name)) return false;
    if (EMAIL.test(name) || PHONE.test(name)) return true;
    const words = name.split(/[ \t]+/);
    if (words.length > 10 || /^[|\u2013\u2014-]$/.test(words[0])) return false;
    return words.every((w) => NAME_WORD.test(w) || PARTICLES.has(w.toLowerCase()) || /^[|\u2013\u2014-]$/.test(w) || EMAIL.test(w));
}

/** A line in the shape of a Teams header, with its name and time. Whether it really starts a turn is decided by {@link teamsTurns}. */
function teamsHeader(line: string): { speaker: string; at: number } | null {
    const m = TEAMS_HEADER.exec(line);
    if (!m) return null;
    const at = clockSeconds(m[2]);
    const name = m[1].trim();
    return at === null || !teamsName(name) ? null : { speaker: name, at };
}

/** `[0:05] Berg, Anna`: the time first, as some copies of a Teams transcript have it. */
const TIME_FIRST_HEADER = /^\[((?:\d{1,2}:)?\d{1,2}:\d{2})\]\s+(.{1,80})$/;

/** Such lines turned into the headers the parser knows. A text that has those already, or only one such line, is left as it is. */
function turnTimeFirst(lines: string[]): string[] {
    if (lines.some((l) => teamsHeader(l) !== null)) return lines;
    let found = 0;
    const out = lines.map((l) => {
        const m = TIME_FIRST_HEADER.exec(l);
        if (!m || clockSeconds(m[1]) === null || !teamsName(m[2].trim())) return l;
        found++;
        return `${m[2].trim()}\t${m[1]}`;
    });
    return found >= 2 ? out : lines;
}

/** How far back a real header's clock may step and still start a turn. */
const BACKSTEP_MAX_SECONDS = 60;

/**
 * Which header-shaped lines start a turn. Teams' clocks only move forward, so the turn headers are the heaviest run of header lines
 * whose times never go back; a spoken line that happens to end in two spaces and a clock (`The score was  3:15`) breaks the order and
 * stays speech. A header followed by text weighs more than one followed by another header (a misread line leaves its real header
 * empty), and a name that passes the strict speaker test or recurs weighs a little more, which settles a tie. Returns the indexes of
 * `lines` that start turns.
 */
function teamsTurns(lines: readonly string[], headers: ReadonlyArray<{ index: number; speaker: string; at: number }>): Set<number> {
    if (headers.length === 0) return new Set();
    const isHeader = new Set(headers.map((h) => h.index));
    const counts = new Map<string, number>();
    for (const h of headers) counts.set(h.speaker, (counts.get(h.speaker) ?? 0) + 1);
    const weight = headers.map((h) =>
        1 + (h.index + 1 < lines.length && !isHeader.has(h.index + 1) ? 1 : 0) + (speakerName(h.speaker) ? 0.5 : 0) + ((counts.get(h.speaker) ?? 0) > 1 ? 0.5 : 0));
    // Heaviest non-decreasing run by time: a Fenwick tree over the distinct times keeps "best run ending at a time <= t" in O(n log n).
    const times = [...new Set(headers.map((h) => h.at))].sort((a, b) => a - b);
    const rank = new Map(times.map((t, i) => [t, i + 1]));
    const tree: Array<{ score: number; at: number }> = Array.from({ length: times.length + 1 }, () => ({ score: 0, at: -1 }));
    const best: number[] = [];
    const prev: number[] = [];
    for (let i = 0; i < headers.length; i++) {
        let top = { score: 0, at: -1 };
        for (let r = rank.get(headers[i].at) ?? 0; r > 0; r -= r & -r) if (tree[r].score > top.score) top = tree[r];
        best[i] = top.score + weight[i];
        prev[i] = top.at;
        for (let r = rank.get(headers[i].at) ?? 0; r <= times.length; r += r & -r) if (best[i] > tree[r].score) tree[r] = { score: best[i], at: i };
    }
    let end = 0;
    for (let i = 1; i < headers.length; i++) if (best[i] > best[end]) end = i;
    const chosen = new Set<number>();
    for (let i = end; i >= 0; i = prev[i]) chosen.add(i);
    // A real header whose clock steps back a little (overlapping speech, an edited transcript) is still a turn: text follows it, and
    // it is no more than a minute behind the turn accepted just before it (which may itself be one recovered here). Its name already
    // passed the Teams display-name test.
    let last = -1;
    for (let i = 0; i < headers.length; i++) {
        if (chosen.has(i)) { last = i; continue; }
        const h = headers[i];
        const hasText = h.index + 1 < lines.length && !isHeader.has(h.index + 1);
        if (last >= 0 && hasText && h.at < headers[last].at && headers[last].at - h.at <= BACKSTEP_MAX_SECONDS) { chosen.add(i); last = i; }
    }
    // No line is lost: a header with no text of its own whose name is only the looser Teams shape is read back as speech.
    const starts = [...chosen].sort((a, b) => a - b).map((i) => headers[i]);
    const turns = new Set<number>();
    starts.forEach((h, k) => {
        const next = k + 1 < starts.length ? starts[k + 1].index : lines.length;
        if (next === h.index + 1 && k > 0 && !speakerName(h.speaker)) return;
        turns.add(h.index);
    });
    return turns;
}

/** Words a note or a Teams turn uses as a label (`Action: send deck`): such a line is not a speaker line when the form is chosen. */
const LABELS = new Set(['action', 'actions', 'owner', 'decision', 'decisions', 'status', 'next steps', 'next step', 'todo', 'to do', 'question', 'answer', 'update', 'risk', 'risks', 'issue', 'issues', 'follow up', 'follow-up', 'deadline', 'due', 'outcome', 'result', 'topic', 'background', 'goal', 'goals']);
const isSpeakerLine = (line: string): boolean => { const p = speakerPrefix(line); return p !== null && !LABELS.has(p.speaker.toLowerCase()); };

/**
 * Plain transcript text (a `.docx` read to text, or a `.txt`). Lines before the first turn are the document's own heading (title, date,
 * length, attendees) and are left out. Teams form: `Name   0:03` header lines start turns and every other line is that turn's text. Meet form:
 * `Name: text` lines, stamp lines move the clock, and any other line continues the line before it. Neither form found: unreadable.
 */
export function parsePlainTranscript(text: string, format: TranscriptFormat, opts: ReadOptions = {}): Result<ParsedMeetingTranscript> {
    const raw = normalise(text).split('\n').map((l) => l.trim()).filter((l) => l !== '');
    if (raw.length === 0) return err('meeting-transcript-empty');
    // A transcription notice is a whole line of its own; it is never part of a turn.
    const all = turnTimeFirst(raw.filter((l) => !SYSTEM.test(l)));
    if (all.length === 0) return err('meeting-transcript-empty');
    if (/^WEBVTT\b/.test(raw[0])) return parseVtt(text, opts);

    // Teams writes the name and the clock on ONE line. (A layout with the name and the clock on separate lines is not supported: it
    // cannot be told apart from a Meet title above its first stamp, so a file is not guessed at; see `joinSplitHeaders` for pasted text.)
    const candidates = all.flatMap((l, index) => { const h = teamsHeader(l); return h ? [{ index, ...h }] : []; });
    const turnStarts = teamsTurns(all, candidates);
    // A header-shaped line (`Weekly sync  10:30`) in a Meet transcript does not make it a Teams one. Teams never writes a bare stamp
    // line, so with stamps the `Name: text` lines must not outnumber the turns; a label inside a turn (`Action: send deck`) is not a
    // speaker line.
    const prefixLines = all.filter((l, i) => !turnStarts.has(i) && isSpeakerLine(l)).length;
    const stampLines = all.filter((l) => clockSeconds(l) !== null).length;
    if (turnStarts.size > 0 && (stampLines === 0 ? turnStarts.size >= 2 || prefixLines <= 1 : prefixLines < turnStarts.size)) {
        const lines: TranscriptLine[] = [];
        let turn: { speaker: string; at: number; parts: string[] } | null = null;
        const close = (): void => { if (turn && turn.parts.length > 0) lines.push({ at: turn.at, speaker: turn.speaker, text: oneLine(turn.parts.join(' ')) }); };
        all.forEach((l, i) => {
            const h = turnStarts.has(i) ? teamsHeader(l) : null;
            if (h) { close(); turn = { ...h, parts: [] }; return; }
            if (turn) turn.parts.push(l);
        });
        close();
        return finish(lines, 'teams', format, opts);
    }

    const lines: TranscriptLine[] = [];
    let at = 0;
    let started = false;
    let stamps = 0;
    let other = 0;
    for (const l of all) {
        const stamp = clockSeconds(l);
        if (stamp !== null) { at = stamp; started = true; stamps++; continue; }
        const p = speakerPrefix(l);
        if (p) { lines.push({ at, speaker: p.speaker, text: p.text }); started = true; continue; }
        if (!started) continue;
        const last = lines[lines.length - 1];
        if (last) { lines[lines.length - 1] = { ...last, text: `${last.text} ${l}` }; other++; } else other++;
    }
    // Mostly speaker lines, or this is some other document (notes, an agenda) and not a transcript.
    if (lines.length === 0 || other > lines.length) return err(lines.length === 0 && stamps === 0 ? 'meeting-transcript-unreadable' : lines.length === 0 ? 'meeting-transcript-empty' : 'meeting-transcript-unreadable');
    return finish(lines, stamps > 0 ? 'meet' : 'transcript', format, opts);
}

/** The time as the Teams page says it to a screen reader (`1 hour 2 minutes 3 seconds`) */
const TIME_IN_WORDS = /^(?:(\d{1,2}) hours?)? ?(?:(\d{1,2}) minutes?)? ?(?:(\d{1,2}) seconds?)?$/i;
function secondsInWords(line: string): number | null {
    const m = TIME_IN_WORDS.exec(line);
    return !m || line === '' ? null : Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}
/** The letters of a picture that stands in for a photo: `AB` above `Berg, Anna` */
const isInitialsOf = (line: string, name: string): boolean => /^\p{Lu}{1,3}$/u.test(line) && [...line].every((c) => name.split(/[\s,]+/).some((w) => w.toUpperCase().startsWith(c)));
/** This part of the lines that are only a time must stand under a name; a Meet text has its stamps under speech. */
const SPLIT_SHARE = 0.8;

/**
 * Text copied from the Teams page: `Berg, Anna`, `0:03`, then the words, each on its own line. Gives the one-line headers the parser
 * knows, or null when it is not this form. Which headers really start a turn is decided there, as for a file.
 */
export function joinSplitHeaders(text: string): string | null {
    const lines = normalise(text).split('\n').map((l) => l.trim()).filter((l) => l !== '');
    const out: string[] = [];
    let times = 0;
    let headers = 0;
    for (let i = 0; i < lines.length; i++) {
        const said = secondsInWords(lines[i + 1] ?? '');
        const clockAt = said !== null && clockSeconds(lines[i + 2] ?? '') !== null ? i + 2 : i + 1;
        const at = clockSeconds(lines[clockAt] ?? '') ?? said;
        if (at !== null && clockSeconds(lines[i]) === null && secondsInWords(lines[i]) === null && teamsName(lines[i])) {
            if (out.length > 0 && isInitialsOf(out[out.length - 1], lines[i])) out.pop();
            const clock = `${at >= 3600 ? `${Math.floor(at / 3600)}:` : ''}${String(Math.floor((at % 3600) / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
            out.push(`${lines[i]}\t${clock}`);
            headers++;
            times++;
            i = clockAt;
            continue;
        }
        if (clockSeconds(lines[i]) !== null) times++;
        out.push(lines[i]);
    }
    return headers >= 2 && headers >= times * SPLIT_SHARE ? out.join('\n') : null;
}

const ONE_SPACE_HEADER = /^(.{1,80}?) ((?:\d{1,2}:)?\d{1,2}:\d{2})$/;

/**
 * Text saved from the Teams page: `Berg, Anna 0:03`, with one space, above the words. Speech can end in a time too (`Stockholm 10:30`),
 * so such a line starts a turn only with words under it and a name that has others, or under an empty line with a time that fits
 * between the turns around it. Null when it is not this form.
 */
export function widenHeaders(text: string): string | null {
    const lines = normalise(text).split('\n').map((l) => l.trim());
    if (lines.some((l) => teamsHeader(l) !== null)) return null;
    const found = lines.flatMap((l, index) => {
        const m = ONE_SPACE_HEADER.exec(l);
        const at = m ? clockSeconds(m[2]) : null;
        return m && at !== null && teamsName(m[1]) && (lines[index + 1] ?? '') !== '' ? [{ index, name: m[1], clock: m[2], at }] : [];
    });
    const counts = new Map<string, number>();
    for (const h of found) counts.set(h.name, (counts.get(h.name) ?? 0) + 1);
    const again = (h: { name: string }): boolean => counts.get(h.name)! > 1;
    const turns = found.filter((h) => again(h) || (lines[h.index - 1] ?? '') === '');
    // A name with others is sure. One that stands once is a turn when its time lies between the sure ones around it.
    const next: number[] = [];
    for (let i = turns.length - 1, at = Infinity; i >= 0; i--) { next[i] = at; if (again(turns[i])) at = turns[i].at; }
    let sure = 0;
    const starts = turns.filter((h, i) => {
        if (again(h)) { sure = h.at; return true; }
        return h.at >= Math.min(sure, next[i]) && h.at <= Math.max(sure, next[i]);
    });
    // Two that stand once and are out of order: one of them is speech, and nothing says which. Not guessed.
    if (starts.length < 2 || starts.some((h, i) => i > 0 && !again(h) && !again(starts[i - 1]) && h.at < starts[i - 1].at)) return null;
    for (const h of starts) lines[h.index] = `${h.name}\t${h.clock}`;
    return lines.join('\n');
}

/** The one entry point: VTT by its header (whatever the extension), otherwise the plain forms. `format` says how the text was obtained. */
export function parseMeetingTranscript(text: string, format: TranscriptFormat, opts: ReadOptions = {}): Result<ParsedMeetingTranscript> {
    const body = normalise(text);
    if (body.trim() === '') return err('meeting-transcript-empty');
    if (/^\s*WEBVTT\b/.test(body)) return parseVtt(body.trimStart(), opts);
    if (format === 'vtt') return err('meeting-transcript-unreadable');
    return parsePlainTranscript((opts.split ? joinSplitHeaders(body) ?? widenHeaders(body) : null) ?? body, format, opts);
}

/** The extensions a transcript export may have. */
export const TRANSCRIPT_EXTENSIONS: readonly string[] = ['vtt', 'docx', 'txt'];
export const formatOfExtension = (ext: string): TranscriptFormat | null => {
    const e = ext.toLowerCase();
    return e === 'vtt' ? 'vtt' : e === 'docx' ? 'docx' : e === 'txt' ? 'text' : null;
};
