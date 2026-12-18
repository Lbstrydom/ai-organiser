/**
 * Trial-only adapter (plan meeting-note-exec-layout §9): the brief's input from a meeting note's stored content when the meeting has no
 * checked reading on file, only the content sidecar (a classic or sections glance and the minutes markdown of an older renderer:
 * `## Summary / ## Decisions / ## Actions / ## Opportunities and obstacles`). The product never parses stored minutes (plan D1): a real
 * remake reads the meeting anew. So everything made here is labelled APPROXIMATE in the trial's outputs.
 *
 * The one mapping table:
 *  - Decisions table rows                 -> `decision`
 *  - Opportunities and obstacles bullets  -> `risk`
 *  - the Summary paragraph                -> one `inform-point`
 *  - classic key facts                    -> `inform-point` (with their time)
 *  - a sections glance's context sections -> `inform-point` (the sections glance's key facts)
 *  - sidecar actions                      -> `action`
 */
import type { BriefInput, Row } from '../../src/services/meetingPipeline/execBrief';
import type { ClassicMeetingContent, MeetingAction } from '../../src/services/meetingPipeline/meetingNoteFormat';
import { plainLine } from '../../src/services/meetingPipeline/meetingNoteFormat';

export interface LegacyBrief { input: BriefInput; actions: MeetingAction[]; approximate: true }

/** The lines of one `## <name>` section of the minutes markdown, outside fenced code; [] when there is none. */
export function minutesSection(markdown: string, name: RegExp): string[] {
    const lines = markdown.split(/\r?\n/);
    const out: string[] = [];
    let inside = false;
    let fence = false;
    for (const l of lines) {
        if (/^\s{0,3}(```|~~~)/.test(l)) fence = !fence;
        if (!fence && /^##\s+/.test(l)) { inside = name.test(l.replace(/^##\s+/, '').trim()); continue; }
        if (inside) out.push(l);
    }
    return out;
}

const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
const isSeparator = (line: string): boolean => /^\s*\|?\s*:?-{2,}/.test(line) && cells(line).every((c) => /^:?-+:?$/.test(c));

/** The decision text of every row of the first table under Decisions: the column headed "Decision", else the first column. */
export function decisionRows(markdown: string): string[] {
    const lines = minutesSection(markdown, /^decisions?\b/i).filter((l) => l.includes('|'));
    const sep = lines.findIndex(isSeparator);
    if (sep < 1) return [];
    const head = cells(lines[sep - 1]).map((c) => c.toLowerCase());
    const col = Math.max(0, head.findIndex((c) => /^decision/.test(c)));
    return lines.slice(sep + 1).map((l) => plainLine(cells(l)[col] ?? '')).filter((t) => t !== '' && !/^[-—]+$/.test(t));
}

const bullets = (lines: readonly string[]): string[] => lines.filter((l) => /^\s*[-*+]\s+/.test(l)).map((l) => plainLine(l)).filter((t) => t !== '');
const paragraph = (lines: readonly string[]): string => plainLine(lines.filter((l) => l.trim() !== '' && !/^\s*[-*+|]/.test(l) && !/^#/.test(l)).join(' '));

/** The brief's input from a stored classic or sections content. Ids follow the reading's letters (D, R, N, A). */
export function legacyBriefInput(c: ClassicMeetingContent, reader: readonly string[]): LegacyBrief {
    const rows: Row[] = [];
    const add = (letter: string, kind: Row['kind'], text: string, extra: Partial<Row> = {}): void => {
        const t = plainLine(text);
        if (t === '') return;
        const n = rows.filter((r) => r.id.startsWith(letter)).length + 1;
        rows.push({ id: `${letter}${n}`, kind, text: t, ...extra });
    };
    for (const a of c.actions) add('A', 'action', a.text, { ...(a.owner ? { owner: a.owner } : {}), ...(a.at ? { at: a.at } : {}) });
    for (const d of decisionRows(c.minutes)) add('D', 'decision', d);
    for (const r of bullets(minutesSection(c.minutes, /^opportunities and obstacles\b/i))) add('R', 'risk', r);
    const summary = paragraph(minutesSection(c.minutes, /^summary\b/i));
    if (summary !== '') add('N', 'inform-point', summary);
    const g = c.glance;
    if ('schemaVersion' in g) {
        for (const s of g.sections) if (s.kind === 'context') add('N', 'inform-point', s.text, s.at ? { at: s.at } : {});
    } else {
        for (const k of g.keyFacts) add('N', 'inform-point', k.text, k.at ? { at: k.at } : {});
    }
    return {
        input: { rows, later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: [...reader] },
        actions: c.actions.map((a) => ({ ...a })),
        approximate: true,
    };
}
