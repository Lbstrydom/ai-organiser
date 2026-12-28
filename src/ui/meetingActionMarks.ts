/**
 * Holds what each open meeting note shows about its actions. A note is drawn at once, so what is known is given straight away and worked
 * out again in the background; the note is redrawn only when the answer differs.
 */
import { logger } from '../utils/logger';
import type { NoteMarks } from '../services/meetingPipeline/actionMarks';

interface Entry { text: string; marks: NoteMarks | null; stale: boolean; loading: Promise<NoteMarks | null> | null }

const same = (a: NoteMarks | null, b: NoteMarks | null): boolean => JSON.stringify(a && [a.reviewed, [...a.lines]]) === JSON.stringify(b && [b.reviewed, [...b.lines]]);

export class ActionMarks {
    private readonly entries = new Map<string, Entry>();

    constructor(private readonly deps: { load: (path: string, text: string) => Promise<NoteMarks | null>; changed: () => void; shown: () => ReadonlySet<string> }) {}

    /** What is known now (null: nothing is shown), and a fresh look when the note or the record moved on. */
    get(path: string, text: string): NoteMarks | null {
        const e = this.entries.get(path);
        if (!e || e.stale || e.text !== text) void this.load(path, text);
        return this.entries.get(path)?.marks ?? null;
    }

    load(path: string, text: string): Promise<NoteMarks | null> {
        let e = this.entries.get(path);
        if (e && !e.stale && e.text === text) return e.loading ?? Promise.resolve(e.marks);
        if (!e) { e = { text, marks: null, stale: false, loading: null }; this.entries.set(path, e); }
        const entry = e;
        entry.text = text;
        entry.stale = false;
        const run: Promise<NoteMarks | null> = this.deps.load(path, text).catch((err: unknown) => {
            logger.debug('MeetingPipeline', `The action states of a note could not be read (${String(err)})`);
            return null;
        }).then((marks) => {
            // A later look is on its way: its answer counts
            if (entry.loading !== run) return marks;
            entry.loading = null;
            const changed = !same(entry.marks, marks);
            entry.marks = marks;
            if (changed) this.deps.changed();
            return marks;
        });
        entry.loading = run;
        return run;
    }

    /** Obsidian has read this note's properties: one that had nothing to show is asked again. */
    retry(path: string): void {
        const e = this.entries.get(path);
        if (!e || e.marks !== null || e.loading) return;
        e.stale = true;
        void this.load(path, e.text);
    }

    /** A decision, a send or a synced record: every open note is looked at again, and a closed one is forgotten. */
    invalidate(): void {
        const shown = this.deps.shown();
        for (const [path, e] of this.entries) {
            if (!shown.has(path)) { this.entries.delete(path); continue; }
            e.stale = true;
            void this.load(path, e.text);
        }
    }
}
