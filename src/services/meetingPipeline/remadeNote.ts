/**
 * A meeting note made again because the person's note is gone: the empty note the work starts from, and the actions they had already
 * decided on, put back under their old ids so that nothing sent to Google is offered as new. Pure.
 */
import { displayTitle } from '../plaudImport/plaudParse';
import { actionFingerprint } from './meetingActions';
import type { Revision } from './meetingActionsLedger';
import { ownerHeading, writtenActions, type MeetingAction } from './meetingNoteFormat';
import type { RecordingKind } from '../plaudImport/plaudTypes';
import { sameSaying } from './sameSaying';

export interface StubFacts { source: string; plaudId?: string; recorded: string; title: string; meetingId: string; kind: RecordingKind; audioPath?: string }

/** As an import writes it: claimed from its first byte, a heading, and the recording when it is still there. */
export function stubNote(f: StubFacts): string {
    const id = f.plaudId === undefined ? '' : `plaud-id: ${f.plaudId}\n`;
    const audio = f.audioPath === undefined ? '' : `\n![[${f.audioPath}]]\n`;
    return `---\nsource: ${f.source}\n${id}recorded: ${f.recorded}\naio-meeting-id: ${f.meetingId}\naio-note-type: ${f.kind}\n---\n\n# ${displayTitle(f.title)}\n${audio}`;
}

export interface Decided { blockId: string; revision: Revision }

export interface Carried {
    actions: MeetingAction[];
    /** The note's action ids, in the order the actions are written: the old id where there is one */
    ids(drawn: readonly string[]): string[];
}

/**
 * The newly read actions with the decided ones in their old words and ids: one that says the same takes its place, one the new reading
 * did not find is added. Its owner and date are whichever give back the recorded print; with none the review shows it as changed, and
 * it is not sent by itself.
 */
export async function carryDecided(read: readonly MeetingAction[], decided: readonly Decided[], owners: readonly string[], myNames: readonly string[], voice = false): Promise<Carried> {
    const actions = writtenActions(read);
    const old: Array<string | undefined> = actions.map(() => undefined);
    for (const { blockId, revision } of decided) {
        let at = actions.findIndex((a, i) => old[i] === undefined && sameSaying(a.text, revision.text));
        if (at < 0) { at = actions.push({ text: revision.text, owner: '' }) - 1; old.push(undefined); }
        const found = actions[at];
        let owner = found.owner;
        let due = found.due;
        search: for (const o of new Set([found.owner, ...owners, ''])) {
            for (const d of new Set([found.due, undefined, ...actions.map((a) => a.due)])) {
                const line = { text: revision.text, due: d, heading: ownerHeading(o, myNames), ownerKind: voice ? 'mine' as const : ownerHeading(o, myNames) === 'Unassigned' ? 'unassigned' as const : 'other' as const };
                if (await actionFingerprint(line, revision.kind, revision.claimed === true) !== revision.fingerprint) continue;
                owner = o;
                due = d;
                break search;
            }
        }
        const rest: MeetingAction = { ...found };
        delete rest.due;
        delete rest.evidence;
        delete rest.why;
        actions[at] = { ...rest, text: revision.text, owner, ...(due === undefined ? {} : { due }) };
        old[at] = blockId.replace(/^aio-/, '');
    }
    return { actions, ids: (drawn) => drawn.map((id, i) => old[i] ?? id) };
}
