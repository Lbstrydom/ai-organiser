/**
 * The decision files in the vault: reads every device's, writes only this device's own. Works with any sync service or none, because it uses
 * nothing but the files that are there.
 *
 *  - A file that is empty, cut off, garbled or not downloaded is unknown, never "nothing was decided", and is never written over.
 *  - The files are not the only copy of this device's decisions: what is missing in them is put back at the next opening or decision. So a
 *    sync service that silently keeps one of two versions loses nothing.
 */
import type { App } from 'obsidian';
import { Result, err, ok } from '../../core/result';
import { decisionFileId } from '../../core/peopleFiles';
import type { ProtectedSource } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';
import { canonical, type Sha256 } from './dataNote';
import { combine, decodeDecisionFile, encodeDecisionFile, ownRecords, withRecords, type DecisionFile, type DecisionRecord } from './decisionFile';
import { revisionMark, type MeetingActionsLedger } from './meetingActionsLedger';
import { peopleVaultPorts, type DataNotePorts } from './people/meetingPeopleStore';

export const DECISIONS_SUBFOLDER = 'Decisions';
/** Decisions in one file; the next ones go to the next file, so a write stays small however long the plugin is used */
export const FILE_RECORDS = 500;
const MAX_READ_BYTES = 5_000_000;
/** The text of one file's decisions, so that what is written can also be read: also in a script of three bytes per letter it stays under that size */
const FILE_CHARS = 1_000_000;
const TRIES = 3;

export const decisionPorts = (app: App, settings: ProtectedSource): DataNotePorts => peopleVaultPorts(app, settings, {
    is: (path) => decisionFileId(path) !== null, what: 'decisions', protectedCode: 'meeting-actions-files-protected', failedCode: 'meeting-actions-files-not-saved',
});

interface Loaded { key: string; text: string | null; file: DecisionFile | null }

/** The name a device gives its file; a sync service's copy has more in it */
const EXACT = /^aio-decisions-[0-9a-f]{12}-\d{4}(-\d+)?\.md$/i;

const markOf = (r: DecisionRecord): string => `${r.key}\n${revisionMark(r)}`;
/** Take the first of these that still fit. An empty file takes one in any case. */
function take(fresh: DecisionRecord[], count: number, chars: number, empty: boolean): DecisionRecord[] {
    let n = 0;
    for (let used = 0; n < fresh.length && n < count; n++) {
        used += canonical(fresh[n]).length;
        if (used > chars && !(empty && n === 0)) break;
    }
    return fresh.splice(0, n);
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export class DecisionFiles {
    private readonly loaded = new Map<string, Loaded>();
    /** Files that could not be read at the last look */
    unreadable = 0;
    /** Why this device's decisions are not in its files (a guidance code), or null */
    unshared: string | null = null;

    constructor(private readonly p: DataNotePorts, private readonly folder: () => string, private readonly me: () => string, private readonly sha256: Sha256) {}

    /** This device has read a file that holds everything decided before there were such files. */
    knowsBase(): boolean {
        const devices = new Map<string, { said: number; found: Set<string> }>();
        for (const { file } of this.loaded.values()) {
            if (!file) continue;
            const d = devices.get(file.device) ?? { said: -1, found: new Set<string>() };
            d.said = Math.max(d.said, file.base ?? -1);
            for (const r of file.records) if (r.by === undefined) d.found.add(markOf(r));
            devices.set(file.device, d);
        }
        return [...devices.values()].some((d) => d.said >= 0 && d.found.size >= d.said);
    }

    /** Look at the files; only what is new or changed is read. One that could not be read is tried again every time. */
    async read(): Promise<void> {
        const files = this.p.list();
        const paths = new Set(files.map((f) => f.path));
        for (const path of [...this.loaded.keys()]) if (!paths.has(path)) this.loaded.delete(path);
        for (const f of files) {
            const l = this.loaded.get(f.path);
            const key = `${f.mtime}:${f.size}`;
            if (l?.file && l.key === key) continue;
            this.loaded.set(f.path, f.size > MAX_READ_BYTES ? { key, text: null, file: null } : { key, ...await this.readOne(f.path) });
        }
        this.unreadable = [...this.loaded.values()].filter((l) => l.file === null).length;
    }

    private async readOne(path: string): Promise<{ text: string | null; file: DecisionFile | null }> {
        try {
            const text = await this.p.read(path);
            const got = await decodeDecisionFile(text, this.sha256);
            // The name and the content must agree, or one device's decisions would count as another's.
            return { text, file: got.ok && got.value.device === decisionFileId(path) ? got.value : null };
        } catch {
            return { text: null, file: null };
        }
    }

    /** Changes when a file came, went, changed or became readable */
    signature(): string {
        return [...this.loaded].map(([path, l]) => `${path}|${l.key}|${l.file === null ? 0 : 1}`).sort().join('\n');
    }

    /** The ledger with what the files hold (as they were read last). The same ledger when they add nothing. */
    combined(ledger: MeetingActionsLedger): MeetingActionsLedger {
        // A sync service's second copy of a file is never written again, so it cannot say whether a task is still done.
        const files = [...this.loaded].flatMap(([path, { file }]) => {
            if (!file || EXACT.test(nameOf(path))) return file ? [file] : [];
            return [{ ...file, records: file.records.map((r) => { const one = { ...r }; delete one.done; return one; }) }];
        });
        return combine(ledger, files, this.me());
    }

    /**
     * Put this device's decisions into its files: whatever is not there yet, or has a newer outcome. Writes nothing when all of it is there.
     * `knowsBefore`: this device knows everything from before. A failure leaves the decision as it is on this device and says why in `unshared`.
     */
    async publish(ledger: MeetingActionsLedger, knowsBefore: boolean): Promise<Result<void>> {
        try {
            const years = ownRecords(ledger, this.me());
            const base = knowsBefore ? [...years.values()].flat().filter((r) => r.by === undefined).length : null;
            // A device that knows everything says so, also when nothing was decided yet.
            if (base !== null && years.size === 0 && !this.own().some((o) => (o.file?.base ?? null) !== null)) years.set(String(new Date().getFullYear()), []);
            // One file that cannot be written (moved to a protected folder, for example) does not keep the others from being written
            let failed: Result<void> = ok(undefined);
            for (const [year, records] of years) {
                const done = await this.publishYear(year, records, base);
                if (!done.ok && failed.ok) failed = done;
            }
            this.unshared = failed.ok ? null : failed.error;
            return failed;
        } catch (e) {
            logger.warn('MeetingPipeline', `The decisions could not be put with the notes (${e instanceof Error ? e.message : 'unknown'})`);
            this.unshared = 'meeting-actions-files-not-saved';
            return err(this.unshared);
        }
    }

    /** This device's own files, not a sync service's copies of them */
    private own(): Array<{ path: string; year: string; part: number } & Loaded> {
        const name = new RegExp(`^aio-decisions-${this.me()}-(\\d{4})(?:-(\\d+))?\\.md$`, 'i');
        return [...this.loaded].flatMap(([path, l]) => {
            const m = name.exec(nameOf(path));
            return m ? [{ path, year: m[1], part: Number(m[2] ?? 1), ...l }] : [];
        }).sort((a, b) => a.part - b.part);
    }

    private async publishYear(year: string, records: readonly DecisionRecord[], base: number | null): Promise<Result<void>> {
        const files = this.own().filter((o) => o.year === year);
        const readable = files.filter((o) => o.file !== null && o.text !== null);
        const inFile = new Map(readable.map((o) => [o.path, new Set(o.file!.records.map(markOf))]));
        const fresh = records.filter((r) => ![...inFile.values()].some((marks) => marks.has(markOf(r))));
        let failed: Result<void> = ok(undefined);
        for (const o of readable) {
            // Every file that has a decision gets its newest outcome, or an older copy would tell the other devices another one
            const mine = records.filter((r) => inFile.get(o.path)!.has(markOf(r)));
            const added = fresh.length === 0 ? [] : take(fresh, FILE_RECORDS - o.file!.records.length, FILE_CHARS - canonical(o.file!.records).length, false);
            const done = await this.update(o.path, [...mine, ...added], base);
            if (!done.ok) { fresh.unshift(...added); if (failed.ok) failed = done; }
        }
        let part = Math.max(0, ...files.map((o) => o.part));
        const needsFile = base !== null && readable.length === 0 && records.length === 0;
        while (fresh.length > 0 || (needsFile && part === (files.at(-1)?.part ?? 0))) {
            part++;
            const done = await this.create(`${this.folder()}/aio-decisions-${this.me()}-${year}${part === 1 ? '' : `-${part}`}.md`, take(fresh, FILE_RECORDS, FILE_CHARS, true), base);
            if (!done.ok) return done;
        }
        return failed;
    }

    private async create(path: string, records: readonly DecisionRecord[], base: number | null): Promise<Result<void>> {
        const text = await encodeDecisionFile({ v: 1, device: this.me(), base, records: withRecords([], records) }, this.sha256);
        const made = await this.p.create(path, text);
        if (made.ok) await this.lookAgain(path);
        return made;
    }

    /** The file as it is now, with these records in it. Another program may write it at the same moment: then it is read again. */
    private async update(path: string, records: readonly DecisionRecord[], base: number | null): Promise<Result<void>> {
        for (let i = 0; i < TRIES; i++) {
            const now = this.loaded.get(path);
            if (!now?.file || now.text === null) return err('meeting-actions-files-not-saved');
            const next: DecisionFile = { ...now.file, base: base === null ? now.file.base : Math.max(base, now.file.base ?? 0), records: withRecords(now.file.records, records) };
            if (canonical(next) === canonical({ ...now.file, records: withRecords(now.file.records, []) })) return ok(undefined);
            const done = await this.p.replace(path, now.text, await encodeDecisionFile(next, this.sha256));
            await this.lookAgain(path);
            if (done.ok || done.error !== 'changed') return done;
        }
        return err('meeting-actions-files-not-saved');
    }

    private async lookAgain(path: string): Promise<void> {
        const info = this.p.list().find((f) => f.path === path);
        // Read again in any case, also when the time and the size did not change
        this.loaded.set(path, { key: info ? `${info.mtime}:${info.size}` : '', ...await this.readOne(path) });
    }
}
