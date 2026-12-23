/**
 * Reads what the Plaud CLI (`@plaud-ai/cli` 0.3.x) prints, and renders the notes the importer writes. Pure and FAIL-CLOSED:
 * output that is not exactly the known shape is `plaud-output-unreadable`, never a partial import. Nothing the CLI prints is
 * executed, followed or trusted beyond being text to show.
 */
import { Result, ok, err } from '../../core/result';
import { isPlaudId, PLAUD_SEGMENT_LINE, PLAUD_TITLE_MAX, type PlaudRecording } from './plaudTypes';

const ROW = /^ {2}(\S+) {2,}(.+?) {2,}(\d{4}-\d{2}-\d{2}) {2,}(\S+)[ \t]*$/;
const COUNT = /^Recordings in the last \d+ days?: (\d+)[ \t]*$/;
const NONE = /^No recordings\b.*$/i;
/** An owned-block marker, a templater tag or an inline script a note must never take from outside */
export const ACTIVE_MARKUP = /<!--\s*\/?\s*aio[:\s-]|<%|`\$=/i;
/** Control characters (a line break, a tab, an escape) become a space: a title is one line of text */
const withoutControls = (text: string): string => Array.from(text, (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch)).join('');

const lines = (stdout: string): string[] => stdout.replace(/\r\n?/g, '\n').split('\n');

/**
 * `plaud recent` output: a count line, then one row per recording. A line that is none of these (a spinner that leaked to stdout, a
 * changed layout) makes the whole answer unreadable, as does a count that disagrees with the rows.
 */
export function parseRecent(stdout: string): Result<PlaudRecording[]> {
    const rows: PlaudRecording[] = [];
    let declared: number | null = null;
    for (const raw of lines(stdout)) {
        if (raw.trim() === '') continue;
        const count = COUNT.exec(raw);
        if (count) {
            if (declared !== null) return err('plaud-output-unreadable');
            declared = Number(count[1]);
            continue;
        }
        if (NONE.test(raw.trim())) {
            declared ??= 0;
            continue;
        }
        const row = ROW.exec(raw);
        if (!row || !isPlaudId(row[1])) return err('plaud-output-unreadable');
        rows.push({ id: row[1], title: withoutControls(row[2]).trim(), recorded: row[3], duration: row[4] });
    }
    if (declared === null || declared !== rows.length) return err('plaud-output-unreadable');
    if (new Set(rows.map((r) => r.id)).size !== rows.length) return err('plaud-output-unreadable');
    return ok(rows);
}

/** The CLI's two sentences for a recording without a transcript (it prints them as an answer, not as an error): none was made, or it is not ready. */
const NO_TRANSCRIPT = /^No "transaction" transcript for this recording\. Available: (?:\(none\)|\w+(?:, \w+)*)\.$/;
const NOT_READY = 'The "transaction" transcript is not available for this recording.';

export interface ParsedTranscript {
    title: string;
    /** The segment lines exactly as printed */
    lines: string[];
}

/**
 * `plaud transcript` output, the whole of it: `Transcript: <title>`, a blank line, then only segment lines (`[00:01 - 00:13] Name: text`).
 * CRLF to LF is the only normalisation. Any other line, a continuation line or one segment in a changed format, rejects the whole
 * transcript: a half transcript would look complete.
 */
export function parseTranscript(stdout: string): Result<ParsedTranscript> {
    const said = stdout.trim();
    if (NO_TRANSCRIPT.test(said)) return err('plaud-transcript-none');
    if (said === NOT_READY) return err('plaud-transcript-empty');
    const all = lines(stdout);
    let i = 0;
    while (i < all.length && all[i].trim() === '') i++;
    const header = /^Transcript: (.+)$/.exec(all[i] ?? '');
    if (!header) return err('plaud-output-unreadable');
    i++;
    if (i >= all.length || all[i].trim() !== '') return err('plaud-output-unreadable');
    const segments: string[] = [];
    for (i++; i < all.length; i++) {
        const line = all[i];
        if (line.trim() === '') {
            // Blank lines are only allowed after the last segment.
            if (all.slice(i).some((l) => l.trim() !== '')) return err('plaud-output-unreadable');
            break;
        }
        if (!PLAUD_SEGMENT_LINE.test(line) || ACTIVE_MARKUP.test(line)) return err('plaud-output-unreadable');
        segments.push(line);
    }
    if (segments.length === 0) return err('plaud-transcript-empty');
    return ok({ title: header[1].trim(), lines: segments });
}

export interface CliError {
    /** The CLI's own code, for example `FETCH_FAILED` */
    cliCode: string;
    message: string;
    /** The stable guidance code */
    code: string;
}

/** `✗ [CODE] message` as the CLI prints a failure (on either stream), or null when there is none. */
export function cliErrorOf(text: string, opts?: { notFoundCode?: string }): CliError | null {
    const m = /^[ \t]*✗[ \t]*\[([A-Z_]+)\][ \t]*(.*)$/m.exec(text.replace(/\r\n?/g, '\n'));
    if (!m) return null;
    const cliCode = m[1];
    const message = m[2].trim();
    // Opt-in per call, and only on the CLI's own structured code: no free-text matching.
    if (opts?.notFoundCode && (cliCode === 'NOT_FOUND' || cliCode === 'NO_AUDIO')) return { cliCode, message, code: opts.notFoundCode };
    const authLike = /AUTH|LOGIN|UNAUTHORI[SZ]ED|NOT_LOGGED|TOKEN|SESSION/i.test(cliCode) || /not (?:logged|signed) in|unauthori[sz]ed|\b401\b|plaud login|sign in/i.test(message);
    return { cliCode, message, code: authLike ? 'plaud-signed-out' : 'plaud-cli-failed' };
}

/**
 * A recording title safe to show as a heading: no control characters, no markup that could open structure. `legacy` gives the rendering
 * of imports made before 2026-12-14 (a bare timestamp kept whole), so a note imported then is still recognised as the importer's.
 */
export function displayTitle(title: string, legacy = false): string {
    // External text that becomes a heading or a link label: no inline code (so no inline script), no markup that opens a tag, a comment
    // or a link, and square brackets become round ones. The same policy the transcript lines meet, applied to the title.
    const cleaned = withoutControls(title)
        .replace(/[<>`]/g, '')
        .replace(/\[/g, '(')
        .replace(/\]/g, ')')
        .replace(/^\d{2}-\d{2}\s+/, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (cleaned === '') return 'Plaud meeting';
    if (legacy) return cleaned;
    // Without a Plaud subscription the title is only the recording's date and time. The date is already in the file name and the
    // `recorded` property, so the title keeps just the time.
    const stamp = BARE_TIMESTAMP.exec(cleaned);
    return stamp ? `Recording ${stamp[1]}:${stamp[2]}` : cleaned;
}

/** A title that is nothing but a date and a time, as Plaud names a recording when it has no title of its own. */
const BARE_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[ T](\d{2}):(\d{2})(?::\d{2})?$/;

/** The title as a file name part: Windows-safe, at most 100 characters, no trailing space or dot. `legacy`: see `displayTitle`. */
export function fileTitle(title: string, legacy = false): string {
    const shown = displayTitle(title, legacy);
    // A clock time keeps its shape (09-30); any other colon becomes a spaced dash (before 2026-12-14 every colon did).
    const cleaned = (legacy ? shown : shown.replace(/(\d):(?=\d)/g, '$1-'))
        .replace(/:/g, ' -')
        .replace(/[\\/*?"<>|#^[\]]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, PLAUD_TITLE_MAX)
        .replace(/[ .]+$/, '');
    return cleaned === '' ? 'Plaud meeting' : cleaned;
}

/**
 * `<recorded> <title>.md`, made unique for a name that `taken` reports: ` (2)` to ` (9)`, then the last six characters of the Plaud
 * id. Null when even that is taken. Used for notes and transcript files alike.
 */
export function fileNameFor(rec: PlaudRecording, taken: (name: string) => boolean, ext = 'md'): string | null {
    const base = `${rec.recorded} ${fileTitle(rec.title)}`;
    const tail = rec.id.slice(-6);
    const candidates = [`${base}.${ext}`, ...Array.from({ length: 8 }, (_, k) => `${base} (${k + 2}).${ext}`), `${base} ${tail}.${ext}`];
    for (const name of candidates) if (!taken(name)) return name;
    return null;
}

/** The note an import writes, and the transcript file a link writes: properties, a heading, the raw segment lines. */
export function renderNote(rec: PlaudRecording, segments: readonly string[]): string {
    return `---\nsource: plaud\nplaud-id: ${rec.id}\nrecorded: ${rec.recorded}\n---\n\n# ${displayTitle(rec.title)}\n\n${segments.join('\n')}\n`;
}

/** The note an audio import writes: the same properties as a transcript import, a heading, and one embed of the audio file. */
export function renderAudioNote(rec: PlaudRecording, audioPath: string, claim?: { meetingId: string; kind: 'meeting' | 'voice' }): string {
    // With automatic processing the note is born claimed: the two keys make the capture inbox and the sweep leave it alone from its first byte.
    const claimLines = claim ? `\naio-meeting-id: ${claim.meetingId}\naio-note-type: ${claim.kind}` : '';
    return `---\nsource: plaud\nplaud-id: ${rec.id}\nrecorded: ${rec.recorded}${claimLines}\n---\n\n# ${displayTitle(rec.title)}\n\n![[${audioPath}]]\n`;
}

/**
 * `plaud audio <id>` output, the whole of it: the line `Audio Download URL:`, exactly one `https://` line (no spaces), and optionally a
 * `Note:` line (the expiry). Any other non-blank line rejects the answer. The URL is a short-lived signed secret: it is returned to the
 * caller and nowhere else, and no error carries it.
 */
export function parseAudioUrl(stdout: string): Result<string> {
    const all = lines(stdout).map((l) => l.trim()).filter((l) => l !== '');
    if (all[0] !== 'Audio Download URL:') return err('plaud-output-unreadable');
    const rest = all.slice(1);
    const url = rest[0];
    if (url === undefined || !/^https:\/\/\S+$/.test(url)) return err('plaud-output-unreadable');
    for (const extra of rest.slice(1)) if (!/^Note:/.test(extra)) return err('plaud-output-unreadable');
    return ok(url);
}
