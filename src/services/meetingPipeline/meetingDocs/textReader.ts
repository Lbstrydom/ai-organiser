/**
 * A plain text, Markdown or CSV file as numbered parts (pure). Markdown is cut at its headings, anything else at blank lines, so a long file
 * is never one place. Frontmatter is not the document. Bytes that are no text are refused instead of shown as noise.
 */
import { err, ok, type Result } from '../../../core/result';
import { bodyOf } from '../../../utils/frontmatterBlock';
import { withFences } from '../../../utils/markdownFences';
import type { ReadDocument } from './documentTypes';

export const TEXT_EXTENSIONS = ['txt', 'md', 'csv'];
export interface TextSection { title: string; text: string }
const SECTION = 3_000;

/** UTF-8, or UTF-16 as Windows programs mark it, else the older Western set that Excel still writes for a CSV. */
function decode(bytes: Uint8Array): string | null {
    const marked = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
    if (marked === null && bytes.subarray(0, 4096).includes(0)) return null;
    try { return new TextDecoder(marked ?? 'utf-8', { fatal: true }).decode(bytes); } catch { return marked ? null : new TextDecoder('windows-1252').decode(bytes); }
}

/** A line longer than a part, as lines that fit one; cut at a space where there is one. */
function* fitting(line: string): Generator<string> {
    let rest = line;
    while (rest.length > SECTION) {
        const space = rest.lastIndexOf(' ', SECTION);
        const at = space > SECTION / 2 ? space : SECTION;
        yield rest.slice(0, at);
        rest = rest.slice(at).trimStart();
    }
    yield rest;
}

export function textSections(ext: string, whole: string): TextSection[] {
    const text = (ext === 'md' ? bodyOf(whole) : whole).replace(/\r\n?/g, '\n');
    const out: TextSection[] = [];
    let now: TextSection = { title: '', text: '' };
    const close = (): void => { if (now.text.trim() !== '' || now.title !== '') out.push({ title: now.title, text: now.text.trim() }); };
    for (const { line, code } of withFences(text.split('\n'))) {
        const heading = ext === 'md' && !code ? /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1] : undefined;
        if (heading !== undefined) { close(); now = { title: heading, text: '' }; continue; }
        for (const part of fitting(line)) {
            // A long stretch is cut at a blank line; a table, or a text with none for as long again, at any line
            if (now.text.length > SECTION && (part.trim() === '' || ext === 'csv' || now.text.length > 2 * SECTION)) { close(); now = { title: now.title, text: '' }; }
            now.text += `${part}\n`;
        }
    }
    close();
    return out;
}

/** `finish` caps the places as for every other format. */
export function readText(name: string, bytes: Uint8Array, finish: (sections: TextSection[]) => ReadDocument): Result<ReadDocument> {
    const text = decode(bytes);
    if (text === null) return err('meeting-docs-unreadable');
    const sections = textSections(name.split('.').pop()?.toLowerCase() ?? '', text.replace(/^\uFEFF/, ''));
    return sections.length === 0 ? err('meeting-docs-no-text') : ok(finish(sections));
}
