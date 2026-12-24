/** The kept left-out items of a meeting, one file beside its other work files. An unreadable file is set aside, never overwritten. */
import { err, ok, type Result } from '../../core/result';
import { parseObject, writeWhole, type WorkFiles } from './meetingRecord';
import type { LeftOutItem } from './leftOut';

export const LEFT_OUT_NOT_SAVED = 'meeting-left-out-not-saved';
const nameOf = (meetingId: string): string => `${meetingId}.leftout.json`;

const isItem = (v: unknown): v is LeftOutItem => {
    const i = typeof v === 'object' && v !== null ? v as Record<string, unknown> : {};
    return (i.kind === 'action' || i.kind === 'decision') && typeof i.id === 'string' && typeof i.text === 'string' && typeof i.person === 'string'
        && (i.state === 'offered' || i.state === 'added' || i.state === 'declined') && Array.isArray(i.lines) && i.lines.length > 0 && i.lines.every((l) => typeof l === 'string');
};

export async function readLeftOut(files: WorkFiles, meetingId: string): Promise<Result<LeftOutItem[]>> {
    try {
        const text = await files.read(nameOf(meetingId));
        if (text === null) return ok([]);
        const r = parseObject(text);
        if (r?.v === 1 && Array.isArray(r.items) && r.items.every(isItem)) return ok(r.items);
        await files.rename(nameOf(meetingId), `${meetingId}.leftout.${Date.now()}.bad.json`);
        return ok([]);
    } catch { return err(LEFT_OUT_NOT_SAVED); }
}

export async function writeLeftOut(files: WorkFiles, meetingId: string, items: readonly LeftOutItem[]): Promise<Result<void>> {
    try {
        // Nothing to keep: no file, so a note that lost nothing leaves nothing behind
        if (items.length === 0) {
            if (await files.read(nameOf(meetingId)) !== null) await files.remove(nameOf(meetingId));
            return ok(undefined);
        }
        await writeWhole(files, nameOf(meetingId), JSON.stringify({ v: 1, meetingId, items }));
        return ok(undefined);
    } catch { return err(LEFT_OUT_NOT_SAVED); }
}
