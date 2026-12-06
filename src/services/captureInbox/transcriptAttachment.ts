/**
 * A linked Plaud transcript as capture machine text. The file is read from bytes the processor already checked against their digest; no
 * provider is called (Plaud transcribed it). Pure.
 *
 * Fail closed: the file must be UTF-8 and, after its properties and its one heading, hold only Plaud segment lines. A file the person
 * edited into anything else is not read, because its lines would reach the review and the sweep as if Plaud had said them.
 */
import { Result, ok, err } from '../../core/result';
import { PLAUD_SEGMENT_LINE } from '../plaudImport/plaudTypes';
import type { CaptureEntry } from './captureTypes';

/** The capture was read from a linked Plaud transcript (its text, or any attachment, came from one). */
export const usesPlaudTranscript = (entry: Pick<CaptureEntry, 'segmented' | 'attachments'>): boolean =>
    entry.segmented === true || (entry.attachments ?? []).some((a) => a.kind === 'transcript');

const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

export function transcriptMachineText(bytes: Uint8Array): Result<string> {
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return err('invalid-media');
    }
    const unmarked = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const body = unmarked.replace(FRONTMATTER, '').replace(/\r\n?/g, '\n');
    const lines: string[] = [];
    let heading = false;
    for (const line of body.split('\n')) {
        if (line.trim() === '') continue;
        if (!heading && lines.length === 0 && /^# \S/.test(line)) {
            heading = true;
            continue;
        }
        if (!PLAUD_SEGMENT_LINE.test(line)) return err('invalid-media');
        lines.push(line);
    }
    return lines.length === 0 ? err('invalid-media') : ok(lines.join('\n'));
}
