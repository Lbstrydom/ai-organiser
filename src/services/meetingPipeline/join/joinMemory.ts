/**
 * What this computer remembers of its joins for two weeks, in Obsidian's own storage on the device: which note went into which meeting, with a
 * fingerprint of its lines, so that a sync that brings the note back is recognised; which pictures lay about then, so that one that comes
 * later is told from one that was simply never used; and how a page stood when it was used. Losing it loses only an offer, never a word.
 */
import type AIOrganiserPlugin from '../../../main';
import { isRecord } from '../../../utils/typeGuards';
import { checksum } from '../meetingDocs/ownedBlock';
import { tellingLines } from './cameBack';

const KEY = 'ai-organiser-meeting-joins';
const KEEP_MS = 14 * 24 * 60 * 60_000;
const MOST_LINES = 200;
const MOST_ROWS = 300;

export interface JoinedOnce { at: number; path: string; meetingId: string; lines: string[] }
interface Memory { joins: JoinedOnce[]; /** Per meeting: pictures no note showed when a note joined it */ lying: Array<{ at: number; meetingId: string; paths: string[] }>; used: Array<{ at: number; path: string; meetingId: string; mtime: number }> }

const listOf = <T>(v: unknown, whole: (r: Record<string, unknown>) => boolean): T[] => (Array.isArray(v) ? v.filter((r): r is T => isRecord(r) && typeof r.at === 'number' && typeof r.meetingId === 'string' && whole(r)) : []);

export class JoinMemory {
    private was: Memory | null = null;
    constructor(private readonly storage: { load(): unknown; save(v: unknown): void }, private readonly now: () => number = () => Date.now()) {}

    private read(): Memory {
        if (this.was) return this.was = this.fresh(this.was);
        let v: unknown = null;
        try { v = this.storage.load(); } catch { /* read as empty */ }
        const r = isRecord(v) ? v : {};
        const strings = (x: unknown): boolean => Array.isArray(x) && x.every((s) => typeof s === 'string');
        return this.was = this.fresh({
            joins: listOf<JoinedOnce>(r.joins, (j) => typeof j.path === 'string' && strings(j.lines)),
            lying: listOf<Memory['lying'][number]>(r.lying, (j) => strings(j.paths)),
            used: listOf<Memory['used'][number]>(r.used, (j) => typeof j.path === 'string' && typeof j.mtime === 'number'),
        });
    }

    private fresh(m: Memory): Memory {
        const rows = <T extends { at: number }>(all: T[]): T[] => all.filter((x) => this.now() - x.at < KEEP_MS).slice(-MOST_ROWS);
        return { joins: rows(m.joins), lying: rows(m.lying), used: rows(m.used) };
    }

    private write(next: Memory): void {
        this.was = this.fresh(next);
        try { this.storage.save(this.was); } catch { /* no room on the device: kept until the app is closed */ }
    }

    joined(meetingId: string, path: string, text: string, lying: readonly string[]): void {
        const m = this.read();
        const at = this.now();
        this.write({
            ...m, joins: [...m.joins.filter((j) => j.path !== path || j.meetingId !== meetingId), { at, path, meetingId, lines: tellingLines(text).slice(0, MOST_LINES).map(checksum) }],
            // The first join counts: a picture that came between two joins is late for the first
            lying: m.lying.some((l) => l.meetingId === meetingId) ? m.lying : [...m.lying, { at, meetingId, paths: [...lying] }],
        });
    }
    joinsAt(path: string): JoinedOnce[] { return this.read().joins.filter((j) => j.path === path); }
    lyingAt(meetingId: string): ReadonlySet<string> | null { const l = this.read().lying.find((x) => x.meetingId === meetingId); return l ? new Set(l.paths) : null; }

    use(meetingId: string, path: string, mtime: number): void {
        const m = this.read();
        this.write({ ...m, used: [...m.used.filter((u) => u.path !== path || u.meetingId !== meetingId), { at: this.now(), path, meetingId, mtime }] });
    }
    usedIn(meetingId: string): ReadonlyMap<string, number> { return new Map(this.read().used.filter((u) => u.meetingId === meetingId).map((u) => [u.path, u.mtime])); }
}

const memories = new WeakMap<AIOrganiserPlugin, JoinMemory>();
export function joinMemory(plugin: AIOrganiserPlugin): JoinMemory {
    const had = memories.get(plugin);
    if (had) return had;
    const app = plugin.app;
    const made = new JoinMemory({ load: () => app.loadLocalStorage(KEY) as unknown, save: (v) => app.saveLocalStorage(KEY, v) });
    memories.set(plugin, made);
    return made;
}
