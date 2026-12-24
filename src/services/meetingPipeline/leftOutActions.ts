/** What the window does with the found-but-not-added items: list, add through the write seam under the actions lock, or decline. */
import { err, ok, type Result } from '../../core/result';
import { addLeftOut, type ShownItem } from './leftOut';
import type { NoteChangesPorts } from './noteChanges/noteChangesService';

export interface LeftOutStorePort {
    /** The note as the person sees it: right after a remake, a note open in an editor is ahead of its file */
    readLive(path: string): Promise<Result<string | null>>;
    leftOut(meetingId: string, note: string): Promise<Result<ShownItem[]>>;
    settleLeftOut(meetingId: string, ids: readonly string[], state: 'added' | 'declined'): Promise<Result<void>>;
}

export interface LeftOutOffer {
    list(): Promise<Result<ShownItem[]>>;
    add(ids: readonly string[]): Promise<Result<void>>;
    decline(ids: readonly string[]): Promise<Result<void>>;
}

export type LeftOutPorts = Pick<NoteChangesPorts, 'editNote' | 'guarded' | 'meeting' | 'myNames'>;

export function leftOutOffer(p: LeftOutPorts, store: LeftOutStorePort, notePath: string): LeftOutOffer {
    const read = async (): Promise<string | null> => { const r = await store.readLive(notePath); return r.ok ? r.value : null; };
    const list = async (): Promise<Result<ShownItem[]>> => {
        const meeting = p.meeting(notePath);
        if (!meeting) return ok([]);
        const note = await read();
        return note === null ? err('plaud-process-note-changed') : store.leftOut(meeting.meetingId, note);
    };
    return {
        list,
        add: async (ids) => {
            const meeting = p.meeting(notePath);
            if (!meeting) return err('plaud-process-note-changed');
            return p.guarded(meeting.meetingId, [], async () => {
                // Read inside the lock: a line another click just wrote is in it
                const note = await read();
                if (note === null) return err('plaud-process-note-changed');
                // Listed again inside the lock: an item the note has by now is not written twice
                const listed = await list();
                if (!listed.ok) return err(listed.error);
                const chosen = listed.value.filter((i) => ids.includes(i.id));
                if (chosen.length === 0) return ok(undefined);
                const edit = await p.editNote(notePath, note, (current) => addLeftOut(current, chosen, chosen.filter((i) => i.kind === 'action').map((i) => i.id), p.myNames()));
                if (!edit.ok) return err(edit.error);
                // A state that cannot be kept changes nothing the person sees: the line is in the note, so it is not offered
                await store.settleLeftOut(meeting.meetingId, chosen.map((i) => i.id), 'added');
                return ok(undefined);
            });
        },
        decline: async (ids) => {
            const meeting = p.meeting(notePath);
            return meeting ? store.settleLeftOut(meeting.meetingId, ids, 'declined') : err('plaud-process-note-changed');
        },
    };
}
