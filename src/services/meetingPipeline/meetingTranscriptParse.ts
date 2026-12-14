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
/** Words that start a line like a speaker label but are a document's own headings */
const NOT_SPEAKERS = new Set(['attendees', 'participants', 'transcript', 'date', 'time', 'duration', 'meeting', 'title', 'recording', 'summary', 'notes', 'note', 'agenda', 'http', 'https']);
/** Teams and Meet narrate the transcription itself: not speech. */
const SYSTEM = /^(?:.{1,80} )?(?:started|stopped) (?:transcription|recording)\.?$|^transcription (?:started|stopped|ended)\b/i;

const CUE_TIMING = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s+-->\s+((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})(?:\s.*)?$/;
const CLOCK = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/;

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

function speakerName(name: string): boolean {
    return (NAME.test(name) || EMAIL.test(name)) && !/[,.]$/.test(name) && !NOT_SPEAKERS.has(name.toLowerCase());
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

const finish = (lines: TranscriptLine[], platform: TranscriptPlatform, format: TranscriptFormat): Result<ParsedMeetingTranscript> => {
    const spoken = lines.filter((l) => l.text !== '' && !SYSTEM.test(l.text));
    if (spoken.length === 0) return err('meeting-transcript-empty');
    if (hasActiveMarkup(spoken)) return err('meeting-transcript-unreadable');
    return ok({ lines: mergeTurns(spoken), platform, format });
};

/** WebVTT: a `WEBVTT` header, then cue blocks. NOTE, STYLE and REGION blocks are skipped. A block that is none of these refuses the file. */
export function parseVtt(text: string): Result<ParsedMeetingTranscript> {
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
        return finish(cues.map((c) => ({ at: c.at, ...(c.voice ? { speaker: oneLine(c.voice) } : {}), text: c.text })), 'teams', 'vtt');
    }
    // Zoom: the speaker is a prefix. Taken only when most cues carry one, so an odd `Note: …` in an unlabelled file is not a speaker.
    const prefixed = cues.map((c) => speakerPrefix(c.text));
    const withPrefix = prefixed.filter((p) => p !== null).length;
    if (cues.length > 0 && withPrefix / cues.length >= 0.6) {
        return finish(cues.map((c, i) => { const p = prefixed[i]; return p ? { at: c.at, speaker: p.speaker, text: p.text } : { at: c.at, text: c.text }; }), 'zoom', 'vtt');
    }
    return finish(cues.map((c) => ({ at: c.at, text: c.text })), 'transcript', 'vtt');
}

/** Teams' turn header: the name, then (after a tab or two or more spaces) `m:ss` or `h:mm:ss`. */
const TEAMS_HEADER = /^(.{1,80}?)(?:\t+|[ \u00a0]{2,})((?:\d{1,2}:)?\d{1,2}:\d{2})$/;


function teamsHeader(line: string): { speaker: string; at: number } | null {
    const m = TEAMS_HEADER.exec(line);
    if (!m) return null;
    const at = clockSeconds(m[2]);
    const name = m[1].trim();
    return at === null || !speakerName(name) ? null : { speaker: name, at };
}

/**
 * Plain transcript text (a `.docx` read to text, or a `.txt`). Lines before the first turn are the document's own heading (title, date,
 * length, attendees) and are left out. Teams form: `Name   0:03` header lines start turns and every other line is that turn's text. Meet form:
 * `Name: text` lines, stamp lines move the clock, and any other line continues the line before it. Neither form found: unreadable.
 */
export function parsePlainTranscript(text: string, format: TranscriptFormat): Result<ParsedMeetingTranscript> {
    const raw = normalise(text).split('\n').map((l) => l.trim()).filter((l) => l !== '');
    if (raw.length === 0) return err('meeting-transcript-empty');
    // A transcription notice is a whole line of its own; it is never part of a turn.
    const all = raw.filter((l) => !SYSTEM.test(l));
    if (all.length === 0) return err('meeting-transcript-empty');
    if (/^WEBVTT\b/.test(raw[0])) return parseVtt(text);

    // Teams writes the name and the clock on ONE line. (A layout with the name and the clock on separate lines is not supported: it
    // cannot be told apart from a Meet title above its first stamp, so it is not guessed at.)
    if (all.some((l) => teamsHeader(l) !== null)) {
        const lines: TranscriptLine[] = [];
        let turn: { speaker: string; at: number; parts: string[] } | null = null;
        const close = (): void => { if (turn && turn.parts.length > 0) lines.push({ at: turn.at, speaker: turn.speaker, text: oneLine(turn.parts.join(' ')) }); };
        for (const l of all) {
            // A header-shaped line straight after a header is that turn's speech (`We meet at  10:30`): Teams never writes an empty turn.
            const h: { speaker: string; at: number } | null = turn && turn.parts.length === 0 ? null : teamsHeader(l);
            if (h) { close(); turn = { ...h, parts: [] }; continue; }
            if (turn) turn.parts.push(l);
        }
        close();
        return finish(lines, 'teams', format);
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
    return finish(lines, stamps > 0 ? 'meet' : 'transcript', format);
}

/** The one entry point: VTT by its header (whatever the extension), otherwise the plain forms. `format` says how the text was obtained. */
export function parseMeetingTranscript(text: string, format: TranscriptFormat): Result<ParsedMeetingTranscript> {
    const body = normalise(text);
    if (body.trim() === '') return err('meeting-transcript-empty');
    if (/^\s*WEBVTT\b/.test(body)) return parseVtt(body.trimStart());
    if (format === 'vtt') return err('meeting-transcript-unreadable');
    return parsePlainTranscript(body, format);
}

/** The extensions a transcript export may have. */
export const TRANSCRIPT_EXTENSIONS: readonly string[] = ['vtt', 'docx', 'txt'];
export const formatOfExtension = (ext: string): TranscriptFormat | null => {
    const e = ext.toLowerCase();
    return e === 'vtt' ? 'vtt' : e === 'docx' ? 'docx' : e === 'txt' ? 'text' : null;
};
