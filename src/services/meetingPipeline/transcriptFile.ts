/**
 * The transcript file the pipeline publishes: one `[mm:ss] **Speaker N:** text` line per segment (plain `[mm:ss] text` without speakers; the bold label keeps a line like `Note: x` from being read as a speaker),
 * under frontmatter that ties it to a meeting and to the operation that wrote it. It is the structured artifact: `parseTranscriptFile`
 * reads it back losslessly, so a retry never needs the provider again. Pure.
 *
 * The file carries `aio-transcript-of`, never `aio-meeting-id`: a transcript is not a meeting note.
 */
import { oneLine } from '../../utils/smallHelpers';
export interface TranscriptLine {
    /** seconds from the start */
    at: number;
    speaker?: string;
    text: string;
}

export interface ParsedTranscript {
    meetingId: string;
    opId: string;
    lines: TranscriptLine[];
}

export const formatClock = (sec: number): string => {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(r).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

/**
 * The transcript as a model should see it, how the prompt then writes a time, and a rule for it. Where `50:39` and `1:50:39` stand in one
 * text, a model leaves out the hour: past one hour every line gets it. Within the hour nothing changes, and there is no rule.
 */
export function stampsFor(transcript: string): { text: string; stamp: string; rule: string } {
    return /^\[\d+:\d{2}:\d{2}\]/m.test(transcript)
        ? { text: transcript.replace(/^\[(\d{1,2}:\d{2})\]/gm, '[0:$1]'), stamp: 'h:mm:ss', rule: '\n- Copy every time exactly as it stands in the transcript. From the first hour on it starts with the hour, such as 1:05:09: never leave the hour out.' }
        : { text: transcript, stamp: 'mm:ss', rule: '' };
}

/** `mm:ss` or `h:mm:ss` to seconds; null when it is neither. */
export function parseClock(text: string): number | null {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(text.trim());
    if (!m) return null;
    return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}


/** Set only for a recording transcribed in parts: the frontmatter then says so, and how far the speaker joins can be trusted. */
export interface TranscriptMeta {
    parts: number;
    /** The one-sentence stitch summary (a single line) */
    stitch: string;
    /** `key=value` counts for tools */
    counts: string;
}

/** How the words were recognised, when it is known. `parts`: `3/5` when only some parts of a long recording were heard with names and terms. */
export interface TranscriptMade {
    model: 'default' | 'mai-transcribe' | 'mixed';
    hints: number;
    /** Names and terms that did not fit */
    left?: number;
    parts?: string;
}
const madeLines = (m: TranscriptMade): string => `aio-transcript-model: ${m.model}\naio-transcript-hints: ${m.hints}\n${m.parts === undefined ? '' : `aio-transcript-hints-parts: ${m.parts}\n`}${m.left ? `aio-transcript-hints-left: ${m.left}\n` : ''}`;

/** One text line per transcript line; a line without words gives none. */
export const renderLines = (lines: readonly TranscriptLine[]): string[] => lines
    .map((l) => ({ ...l, text: oneLine(l.text) }))
    .filter((l) => l.text !== '')
    .map((l) => { const label = speakerLabel(l.speaker); return `[${formatClock(l.at)}] ${label}${label === '' ? escapeLead(l.text) : l.text}`; });

/** Null when it is not a line `renderLines` wrote. */
export function readLine(raw: string): TranscriptLine | null {
    const m = /^\[((?:\d+:)?\d{1,2}:\d{2})\] (.*)$/.exec(raw);
    const at = m ? parseClock(m[1]) : null;
    if (!m || at === null) return null;
    const sp = /^\*\*([^*:]{1,60}):\*\* (.*)$/.exec(m[2]);
    return sp ? { at, speaker: sp[1], text: sp[2] } : { at, text: unescapeLead(m[2]) };
}

/** Where the words come from, as the file says; null when it does not say. */
export function renderTranscriptFile(meetingId: string, opId: string, lines: readonly TranscriptLine[], meta?: TranscriptMeta, source?: 'plaud', made?: TranscriptMade): string {
    const body = renderLines(lines).join('\n');
    const extra = meta ? `aio-transcript-parts: ${meta.parts}\naio-transcript-stitch: "${oneLine(meta.stitch).replace(/["\\]/g, '')}"\naio-transcript-stitch-counts: "${oneLine(meta.counts).replace(/["\\]/g, '')}"\n` : '';
    const origin = source ? `aio-transcript-source: ${source}\n` : '';
    return `---\naio-transcript-of: ${meetingId}\naio-transcript-op: ${opId}\n${origin}${extra}${made ? madeLines(made) : ''}---\n\n${body}\n`;
}

/** Null when the file is not a transcript this module wrote (wrong frontmatter, or a body line it cannot read). */
export function transcriptOrigin(text: string): 'plaud' | TranscriptMade | null {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)?.[1] ?? '';
    const get = (name: string): string | undefined => new RegExp(`^aio-transcript-${name}:[ \\t]*(\\S+)[ \\t]*\\r?$`, 'm').exec(fm)?.[1];
    if (get('source') === 'plaud') return 'plaud';
    const model = get('model');
    if (model !== 'default' && model !== 'mai-transcribe' && model !== 'mixed') return null;
    const count = (name: string): number => { const v = get(name) ?? ''; return /^\d{1,6}$/.test(v) ? Number(v) : 0; };
    const parts = get('hints-parts');
    return { model, hints: count('hints'), ...(count('hints-left') > 0 ? { left: count('hints-left') } : {}), ...(/^\d{1,4}\/\d{1,4}$/.test(parts ?? '') ? { parts } : {}) };
}

/** Into how many parts the recording was cut to transcribe it; null when it went whole. */
export function transcriptParts(text: string): number | null {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)?.[1] ?? '';
    const n = Number(/^aio-transcript-parts:[ \t]*(\d{1,4})[ \t]*\r?$/m.exec(fm)?.[1] ?? 0);
    return n > 1 ? n : null;
}

export function parseTranscriptFile(text: string): ParsedTranscript | null {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    if (!fm) return null;
    const meetingId = /^aio-transcript-of:\s*(\S+)\s*$/m.exec(fm[1])?.[1];
    const opId = /^aio-transcript-op:\s*(\S+)\s*$/m.exec(fm[1])?.[1];
    if (!meetingId || !opId) return null;
    const lines: TranscriptLine[] = [];
    for (const raw of text.slice(fm[0].length).split(/\r?\n/)) {
        if (raw.trim() === '') continue;
        const line = readLine(raw);
        if (!line) return null;
        lines.push(line);
    }
    return { meetingId, opId, lines };
}

/** The transcript as the plain, speaker-labelled text a model reads. */
export function linesToPrompt(lines: readonly TranscriptLine[]): string {
    return lines.map((l) => `[${formatClock(l.at)}] ${l.speaker ? `${l.speaker}: ` : ''}${l.text}`).join('\n');
}

/** The bold label, kept within what the reader accepts (1-60 characters, no colon or asterisk); empty when nothing is left. */
function speakerLabel(speaker: string | undefined): string {
    const clean = oneLine(speaker ?? '').replace(/[:*]/g, '').trim().slice(0, 60).trim();
    return clean === '' ? '' : `**${clean}:** `;
}

/** An unlabelled line that starts like a label would be read back as one: a leading backslash marks it, and the reader removes one. */
const escapeLead = (text: string): string => (/^\\*\*\*/.test(text) ? `\\${text}` : text);
const unescapeLead = (text: string): string => (/^\\+\*\*/.test(text) ? text.slice(1) : text);

export const distinctSpeakers = (lines: readonly TranscriptLine[]): string[] => [...new Set(lines.map((l) => l.speaker).filter((s): s is string => !!s))];
