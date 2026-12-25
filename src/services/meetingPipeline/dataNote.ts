/**
 * The plugin's own data in the form of a note, because notes are what every sync service carries. The data sits as base64 inside an Obsidian
 * comment, with a checksum, so its words do not turn up in search, the graph or a model's context. That is encoding, not encryption. Pure.
 */
import { Result, err, ok } from '../../core/result';

const LINE = 120;

export type Sha256 = (text: string) => Promise<string>;

/** JSON with sorted keys: equal content is equal text, whatever the order it was built in. */
export function canonical(value: unknown): string {
    return JSON.stringify(value, (_k, v: unknown) => (typeof v === 'object' && v !== null && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v));
}

function toBase64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

function fromBase64(b64: string): string | null {
    try {
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
}

/** `mark` names what the note holds (`aio-people`); `intro` tells the person who opens it. */
export async function encodeDataNote(mark: string, intro: string, value: unknown, sha256: Sha256): Promise<string> {
    const json = canonical(value);
    const b64 = toBase64(json);
    const lines: string[] = [];
    for (let i = 0; i < b64.length; i += LINE) lines.push(b64.slice(i, i + LINE));
    return `${intro}\n\n%%\n${mark} 1 ${await sha256(json)}\n${lines.join('\n')}\n%%\n`;
}

/** Strict. Anything else (empty, cut off, merged into garble, a wrong checksum) is `data-note-unreadable`, never "nothing in it". */
export async function decodeDataNote(mark: string, text: string, sha256: Sha256): Promise<Result<unknown>> {
    // Line endings may have been changed on the way (git): the checksum is over the data, not over the lines.
    const m = /^[^%]*%%\r?\n([a-z-]+) 1 ([0-9a-f]{64})\r?\n([A-Za-z0-9+/=\r\n]+)%%\s*$/.exec(text);
    const json = m?.[1] === mark ? fromBase64(m[3].replace(/[\r\n]/g, '')) : null;
    if (!m || json === null || (await sha256(json)) !== m[2]) return err('data-note-unreadable');
    try {
        return ok(JSON.parse(json) as unknown);
    } catch {
        return err('data-note-unreadable');
    }
}
