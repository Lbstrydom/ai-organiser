/**
 * Pages and pictures that came after the notes of their meeting were joined, or whose line in the note never came. They are in no note, and
 * their name says when they were made; the shared time rule says in which call. Read from the metadata cache alone; it only ever offers.
 */
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { isRecord } from '../../../utils/typeGuards';
import { pathExclusion } from '../../captureInbox/capturePolicy';
import { canWriteOn, conflictOf, isWrittenPage, writtenOn } from '../../sketch/sketchPage';
import { meetingIdentityOf } from '../meetingClaim';
import { meetingGuardPolicy } from '../meetingPolicy';
import { PICTURE_EXTENSIONS } from '../meetingDocs/documentSources';
import { joinMemory } from './joinMemory';
import { recordedMeetings } from './meetingHold';
import { meetingAt, RECENT_DAYS, timesIn } from './placeholders';

/** A page saved a moment ago is about to be put into its note */
const SETTLED_MS = 2 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** Pictures of the last days that no note shows or names. */
function lyingAbout(plugin: AIOrganiserPlugin, now: number): TFile[] {
    const { vault, metadataCache } = plugin.app;
    const recent = vault.getFiles().filter((f) => PICTURE_EXTENSIONS.includes(f.extension.toLowerCase()) && timesIn(f.name).some((at) => now - at < RECENT_DAYS * DAY_MS && at <= now));
    if (recent.length === 0) return [];
    const inNote = new Set<string>();
    for (const links of Object.values(metadataCache.resolvedLinks ?? {})) for (const to of Object.keys(links)) inNote.add(to);
    let left = recent.filter((f) => !inNote.has(f.path));
    if (left.length === 0) return [];
    // A meeting note names in its properties what was used, or is not needed
    for (const note of vault.getMarkdownFiles()) {
        const cache = metadataCache.getFileCache(note);
        if (!isRecord(cache?.frontmatter) || !meetingIdentityOf(cache.frontmatter)) continue;
        for (const l of cache.frontmatterLinks ?? []) inNote.add(metadataCache.getFirstLinkpathDest(l.link, note.path)?.path ?? l.link);
    }
    const written = new Set([...inNote, ...left.map((f) => f.path)].flatMap((p) => writtenOn(p)?.original ?? []));
    left = left.filter((f) => {
        if (inNote.has(f.path) || written.has(f.path)) return false;
        const page = conflictOf(f.path);
        // Its strokes go into the page itself (src/services/sketch/pageWatch.ts)
        return page === null || !vault.getFileByPath(page);
    });
    return left;
}

/** `look` once a picture that came or changed has lain about for long enough to be offered: nothing else happens then. */
export function whenPicturesSettle(plugin: AIOrganiserPlugin, look: () => void): void {
    // Each picture has its own: one that keeps changing does not hold up another
    const timers = new Map<string, number>();
    const again = (file: { path: string }): void => {
        if (!canWriteOn(file.path)) return;
        window.clearTimeout(timers.get(file.path));
        timers.set(file.path, window.setTimeout(() => { timers.delete(file.path); look(); }, SETTLED_MS + 5_000));
    };
    plugin.registerEvent(plugin.app.vault.on('create', again));
    plugin.registerEvent(plugin.app.vault.on('modify', again));
    plugin.register(() => { for (const t of timers.values()) window.clearTimeout(t); timers.clear(); });
}

/** What to remember when a note joins: ordinary pictures that lie about already are no late ones. */
export const lyingPictures = (plugin: AIOrganiserPlugin, now = Date.now()): string[] => lyingAbout(plugin, now).filter((f) => !isWrittenPage(f.path)).map((f) => f.path);

/** Per meeting, the pages and pictures to offer. */
export function latePages(plugin: AIOrganiserPlugin, now = Date.now()): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const found = lyingAbout(plugin, now).filter((f) => now - f.stat.mtime > SETTLED_MS);
    const memory = joinMemory(plugin);
    const policy = meetingGuardPolicy(plugin);
    const add = (id: string, path: string): void => { const had = out.get(id); if (!had) out.set(id, [path]); else if (!had.includes(path)) had.push(path); };
    const meetings = recordedMeetings(plugin);
    for (const f of found) {
        const id = meetingAt(f.name, meetings, now);
        if (id === null || pathExclusion(f.path, policy) !== null) continue;
        // A picture may lie about for any reason: only one that was not there when a note joined came late
        if (!isWrittenPage(f.path)) { const lay = memory.lyingAt(id); if (lay === null || lay.has(f.path)) continue; }
        add(id, f.path);
    }
    // Written on again since it was used, or its newer version came only now
    for (const m of meetings) for (const [path, mtime] of memory.usedIn(m.meetingId)) {
        const file = plugin.app.vault.getFileByPath(path);
        if (file && file.stat.mtime !== mtime && now - file.stat.mtime > SETTLED_MS && pathExclusion(path, policy) === null) add(m.meetingId, path);
    }
    return out;
}
