/** The two text lines of a recording in the Plaud list. Pure, so the wording rules are tested without a window. */
import type { PlaudRecording } from '../../services/plaudImport/plaudTypes';

/** A title that is only the date and time of the recording, as Plaud names one that was never titled. */
const STAMP = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

export function recordingLines(rec: Pick<PlaudRecording, 'title' | 'recorded' | 'duration'>): { first: string; second: string } {
    const m = STAMP.exec(rec.title.trim());
    if (m) {
        const when = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        if (!Number.isNaN(when.getTime()) && when.getDate() === Number(m[3])) {
            const day = when.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
            return { first: `${day}, ${m[4]}:${m[5]}`, second: rec.duration };
        }
    }
    return { first: rec.title, second: `${rec.recorded} · ${rec.duration}` };
}

/** Newest first: by recording date, then by the time in an untitled recording's name. Equal rows keep their order. */
export function newestFirst<T extends Pick<PlaudRecording, 'title' | 'recorded'>>(rows: readonly T[]): T[] {
    const key = (r: T): string => `${r.recorded} ${STAMP.exec(r.title.trim())?.slice(4, 7).join(':') ?? ''}`;
    return rows.map((r, i) => ({ r, i, k: key(r) })).sort((a, b) => (a.k < b.k ? 1 : a.k > b.k ? -1 : a.i - b.i)).map((x) => x.r);
}
