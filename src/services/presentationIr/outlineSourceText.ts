/**
 * The text of a source as an outline should read it: `toModelText`, then without the plugin's own markings (properties, `aio:` comments,
 * task fields, block ids, recording embeds, the moment behind a line), with a callout as a section of its own. Today's meeting notes and
 * the layout with folded topics read alike. Pure. Only for text that goes to a model, never for text that is written back. Fenced code
 * stays as it is, and so does a text without any marking.
 */
import { toModelText } from '../../utils/excalidrawContent';
import { bodyOf } from '../../utils/frontmatterBlock';
import { fencedLines } from '../meetingPipeline/meetingNoteFormat';

const HEADING = /^ {0,3}(#{1,6})\s+\S/;
const CALLOUT = /^>\s*\[![^\]]+\][-+]?\s*(.*)$/;
const RECORDING = /!\[\[[^\]]+\.(?:m4a|mp3|wav|webm|ogg|flac|mp4|mov|aac|3gp|mkv)(?:[#|][^\]]*)?\]\]/gi;
/** The moment in the recording behind a line of a meeting note */
const MOMENT = /\s*(?:\((?:\d+:)?\d{1,2}:\d{2}\)|\[(?:\d+:)?\d{1,2}:\d{2}\])\s*$/;
/** The line that links a meeting note to its transcript: nothing to tell */
const TRANSCRIPT_LINK = /^Transcript: \[\[[^\]]*\]\]\s*$/;
const BLOCK_ID = /\s+\^[A-Za-z0-9-]+\s*$/;
/** A line that ends a section where no heading does; the catalogue reads it and drops it. */
export const NO_SECTION = '\f';
const isMeetingNote = (text: string): boolean => /<!--\s*aio:meeting-|^aio-(?:type|layout|meeting-id):/m.test(text);

/** `due` is said in words and a meeting note's `at` (a moment in the recording) goes; every other field is the person's own and stays. */
function field(key: string, value: string, meeting: boolean): string {
    const v = value.trim();
    if (key.toLowerCase() === 'due') return v === 'needed' ? '(date needed)' : v === '' ? '' : `(due ${v})`;
    return meeting && key.toLowerCase() === 'at' ? '' : `${key}: ${v}`;
}

function cleanLine(line: string, meeting: boolean): string {
    if (meeting && TRANSCRIPT_LINK.test(line)) return '';
    let l = line
        .replace(RECORDING, '')
        .replace(/!\[\[[^\]|]*(?:\|([^\]]*))?\]\]/g, (_m, alt?: string) => (alt && !/^\d+(?:x\d+)?$/.test(alt.trim()) ? alt : ''))
        .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_m, target: string, shown?: string) => shown ?? target.split('#')[0].split('/').pop() ?? target)
        .replace(/ ?\[([\w-]+)::([^\]]*)\]/g, (_m, key: string, value: string) => { const f = field(key, value, meeting); return f ? ` ${f}` : ''; })
        .replace(BLOCK_ID, '')
        .replace(/^(\s*[-*+]) \[ \] /, '$1 ').replace(/^(\s*[-*+]) \[[xX]\] /, '$1 (done) ');
    if (meeting) l = l.replace(MOMENT, '');
    return l === line ? line : l.trimEnd();
}

/** `level`: the heading the lines stand under; a callout becomes a section one level below it. */
function cleanLines(lines: readonly string[], meeting: boolean, outer: { level: number; line: string }): string[] {
    const fenced = fencedLines(lines);
    const inFence = (i: number): boolean => fenced[i] || /^ {0,3}(?:`{3,}|~{3,})/.test(lines[i]);
    const out: string[] = [];
    let under = outer;
    let afterCallout = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (inFence(i)) { out.push(line); continue; }
        const heading = HEADING.exec(line);
        if (heading) { under = { level: heading[1].length, line }; afterCallout = false; }
        const callout = CALLOUT.exec(line);
        if (callout) {
            const body: string[] = [];
            while (i + 1 < lines.length && lines[i + 1].startsWith('>')) body.push(lines[++i].replace(/^> ?/, ''));
            const title = cleanLine(callout[1], meeting).trim();
            const level = Math.min(6, Math.max(2, under.level + 1));
            const head = `${'#'.repeat(level)} ${title}`;
            if (title) out.push(head);
            out.push(...cleanLines(body, meeting, title ? { level, line: head } : under));
            afterCallout = title !== '';
            continue;
        }
        // Text behind a callout belongs to the section around it again
        if (afterCallout && cleanLine(line, meeting).trim() !== '') {
            out.push(under.line || NO_SECTION);
            afterCallout = false;
        }
        out.push(cleanLine(line, meeting));
    }
    return out;
}

/** Comments outside fenced code, over one line or several; the line they stood on stays. */
function withoutComments(text: string): string {
    if (!text.includes('<!--')) return text;
    const lines = text.split('\n');
    const fenced = fencedLines(lines);
    let open = false;
    let lastEnd = lines.length - 1;
    while (lastEnd >= 0 && !lines[lastEnd].includes('-->')) lastEnd--;
    const out: string[] = [];
    lines.forEach((line, i) => {
        if (fenced[i] && !open) { out.push(line); return; }
        let l = line;
        const began = open;
        if (open) {
            const end = l.indexOf('-->');
            if (end < 0) return;
            l = l.slice(end + 3);
            open = false;
        }
        const kept: string[] = [];
        let from = 0;
        let start = l.indexOf('<!--');
        for (let end = start < 0 ? -1 : l.indexOf('-->', start); end >= 0; end = start < 0 ? -1 : l.indexOf('-->', start)) {
            kept.push(l.slice(from, start));
            from = end + 3;
            start = l.indexOf('<!--', from);
        }
        if (start >= 0 && i < lastEnd) { kept.push(l.slice(from, start)); open = true; } else kept.push(l.slice(from));
        l = kept.join('');
        if (!(began && l.trim() === '')) out.push(l);
    });
    return out.join('\n');
}

export function outlineSourceText(text: string, path?: string): string {
    const model = toModelText(text, path).replace(/\r\n/g, '\n');
    const meeting = isMeetingNote(model);
    return cleanLines(withoutComments(bodyOf(model)).split('\n'), meeting, { level: 1, line: '' }).join('\n');
}
