/**
 * Small pure helpers for text, bytes and numbers. Each was copied into several modules before (`arch:duplicates` names such copies); they
 * have one home, so a change to one reaches every caller. A check on a value's type belongs in `typeGuards.ts`.
 */

/** `7` becomes `07`: the hours, minutes, days and months of a written date. */
export const pad2 = (n: number): string => String(n).padStart(2, '0');

/** The local day of a date, as `2026-12-20`. */
export const isoDay = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** The line ending a text already uses, so a line added to it looks like the others. */
export const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/** For a name inside a sentence. */
export const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);
/** The text on one line, with every run of spaces and line breaks as one space. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The text on one line and at most `max` characters, cut at a word when one is near, ending in "…" when cut. */
// @duplicate-justification: target=src/services/meetingPipeline/people/namesForMeeting.ts:shorten reason=the meeting pipeline's private copy moves here once its open branch lands (debt filing-ai-shorten)
export function shortenLine(text: string, max: number): string {
    const t = oneLine(text);
    if (t.length <= max) return t;
    const cut = t.slice(0, max - 1);
    const space = cut.lastIndexOf(' ');
    return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Sentences behind each other, each with one full stop between them. */
export const sentences = (parts: ReadonlyArray<string | null | undefined>): string => parts.filter(Boolean).join('. ').replace(/([.!?])\. /g, '$1 ');

/** Every string inside a value, however deeply it is held in arrays and objects, in order. */
export function stringLeaves(value: unknown, out: string[] = []): string[] {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach((v) => stringLeaves(v, out));
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach((v) => stringLeaves(v, out));
    return out;
}

/** A literal string made safe to place inside a regular expression. */
export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The folder part of a vault path ('' for a file at the vault root). */
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The name of a note from its path: no folder, no `.md`. */
export const noteNameOf = (path: string): string => (path.split('/').pop() ?? path).replace(/\.md$/i, '');

/** `1 task`, `3 tasks`. */
export const countOf = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The same stored value: equal once written as JSON. */
export const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Six random letters and digits, for an id that only has to differ from its neighbours. */
export const randomId = (): string => Array.from({ length: 6 }, () => Math.floor(Math.random() * 36).toString(36)).join('');

/** The bytes as a buffer of their own, without what else the array's buffer holds. */
export const bufferOf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** The host (with port) of a URL, or '' when it is not a URL. */
export function extractHost(url: string): string {
    if (!url) return '';
    try {
        return new URL(url).host;
    } catch {
        return '';
    }
}

/** True for an endpoint on this machine. `URL.hostname` keeps the brackets of an IPv6 literal, so `[::1]` is what it reports. */
export function isLikelyLocalEndpoint(endpoint: string): boolean {
    try {
        const host = new URL(endpoint).hostname.toLowerCase().replace(/^\[|\]$/g, '');
        return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1';
    } catch {
        return false;
    }
}

/**
 * One job at a time per key: a job waits for the one before it with the same key, whatever that one's outcome, so a read-modify-write
 * of one file never overlaps another of the same file. Make one per owner; jobs of other keys run freely.
 */
export function oneAtATimeByKey(): <T>(key: string, job: () => Promise<T>) => Promise<T> {
    const tails = new Map<string, Promise<unknown>>();
    return <T>(key: string, job: () => Promise<T>): Promise<T> => {
        const run = (tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(job);
        tails.set(key, run);
        void run.catch(() => undefined).then(() => { if (tails.get(key) === run) tails.delete(key); });
        return run;
    };
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Text with its HTML entities (`&amp;`, `&#39;`, `&#x27;`) turned into the characters they stand for. */
export function decodeHtmlEntities(text: string): string {
    return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
        if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
        const code = dec ? parseInt(dec, 10) : parseInt(hex ?? '', 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
}

/**
 * Edits (insert, delete, change) between two strings: Levenshtein, one row of memory.
 * @duplicate-justification: target=src/services/meetingPipeline/noteChanges/checkChanges.ts:distance reason=that copy is private to the meeting pipeline, which another change is editing; fold it into this one after that lands (debt filing-ai-distance)
 */
export function editDistance(a: string, b: string): number {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = row;
    }
    return prev[b.length];
}

/** The lines without the blank ones at the start and the end. */
export const trimBlankEnds = (lines: readonly string[]): string[] => {
    let from = 0;
    let to = lines.length;
    while (from < to && lines[from].trim() === '') from++;
    while (to > from && lines[to - 1].trim() === '') to--;
    return lines.slice(from, to);
};
