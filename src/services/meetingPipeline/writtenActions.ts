/**
 * The action lines as the plugin wrote them into a note, with the words behind each, kept by block id beside the generated content. A
 * later reading needs it to see which line is which action and whether the person touched it. Only for a meeting that was read in one
 * call; nothing reads it yet.
 */
import type { ActionEvidence } from '../minutes/minutesEvidence';
import { toOrderOne } from './meetingNoteOrder';
import { actionsBounds, actionsHeadingOf, layoutOf } from './meetingActions';
import { NO_OWNER, actionLine, isLevels, ownerHeading, underLines, writtenActions, type MeetingAction } from './meetingNoteFormat';
import { kindOf, parseObject, writeWhole, type RecordPorts } from './meetingRecord';

export interface WrittenLine {
    /** Block id, without the caret */
    id: string;
    /** The heading it stands under */
    person: string;
    /** The line exactly as it stands in the note */
    line: string;
    text: string;
    due?: string;
    at?: string;
    evidence: ActionEvidence;
    /** The lines written under it (a note in levels), only when there are any */
    under?: string[];
    /** Its group carries the line saying its owner was not there */
    away?: true;
}

/** The evidence of a stored action, or null when it has none or it is not usable. */
export function evidenceOf(a: MeetingAction): ActionEvidence | null {
    const e = a.evidence as unknown;
    if (typeof e !== 'object' || e === null) return null;
    const o = e as Record<string, unknown>;
    const optional = ['quote', 'at', 'speaker', 'subject', 'result'].every((k) => o[k] === undefined || typeof o[k] === 'string');
    const known = (o.state === 'agreed' || o.state === 'waiting') && (o.ownerGround === 'promised' || o.ownerGround === 'asked' || o.ownerGround === 'unclear');
    return known && optional && (o.speakerConfirmed === undefined || typeof o.speakerConfirmed === 'boolean') ? a.evidence! : null;
}

/** The lines of the actions section that read exactly as these actions were written. A line the person changed already is not among them. */
export function linesAsWritten(note: string, actions: readonly MeetingAction[], myNames: readonly string[]): WrittenLine[] {
    note = toOrderOne(note, myNames);
    const layout = layoutOf(note);
    const nobody = layout !== undefined && isLevels(layout) ? NO_OWNER : 'Unassigned';
    const left = writtenActions(actions).map((a) => ({ a, person: ownerHeading(a.owner, myNames, nobody), line: actionLine(a, '', layout) }));
    const out: WrittenLine[] = [];
    let person = '';
    const lines = note.split(/\r?\n/);
    const b = actionsBounds(lines, actionsHeadingOf(note));
    if (!b) return out;
    for (let k = b.start + 1; k < b.end; k++) {
        const line = lines[k];
        if (b.fenced[k]) continue;
        if (line.startsWith('### ')) { person = line.slice(4).trim(); continue; }
        const id = /\s\^aio-([a-z0-9]{6})$/.exec(line)?.[1];
        if (!id) continue;
        const bare = line.slice(0, -id.length);
        const i = left.findIndex((x) => x.person === person && x.line === bare);
        const evidence = i < 0 ? null : evidenceOf(left[i].a);
        if (!evidence) continue;
        const [{ a }] = left.splice(i, 1);
        const under = underLines(a, layout);
        out.push({ id: `aio-${id}`, person, line, text: a.text, ...(a.due ? { due: a.due } : {}), ...(a.at ? { at: a.at } : {}), evidence, ...(under.length > 0 ? { under } : {}), ...(isLevels(layout) && a.away ? { away: true as const } : {}) });
    }
    return out;
}

const writtenName = (meetingId: string): string => `${meetingId}.written.json`;

/**
 * Keep the lines of the write `writeId`. Once per write: a later look at the same note would miss what the person changed since. Never
 * fails the note, which is already written.
 */
export async function keepWrittenLines(p: Omit<RecordPorts, 'sha'>, meetingId: string, writeId: string, lines: readonly WrittenLine[]): Promise<void> {
    try {
        if (parseObject(await p.files.read(writtenName(meetingId)))?.writeId === writeId) return;
        await writeWhole(p.files, writtenName(meetingId), JSON.stringify({ v: 1, meetingId, writeId, at: p.now().toISOString(), lines }));
    } catch (e) { p.log(`The written action lines could not be kept (${kindOf(e)})`); }
}

/** The kept lines (heading and exact line) of a meeting's last write; null when there is no usable record on this computer. */
export async function readWrittenLines(files: RecordPorts['files'], meetingId: string): Promise<Array<{ person: string; line: string; under?: string[]; away?: true }> | null> {
    try {
        const r = parseObject(await files.read(writtenName(meetingId)));
        if (!r || r.v !== 1 || !Array.isArray(r.lines)) return null;
        const lines = r.lines.map((l: unknown) => (typeof l === 'object' && l !== null ? l as Record<string, unknown> : {}));
        const under = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
        return lines.every((l) => typeof l.person === 'string' && typeof l.line === 'string')
            ? lines.map((l) => ({ person: l.person as string, line: l.line as string, ...(under(l.under) ? { under: l.under } : {}), ...(l.away === true ? { away: true as const } : {}) }))
            : null;
    } catch { return null; }
}
