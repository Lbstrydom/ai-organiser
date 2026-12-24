/**
 * The inbox notes that look like the placeholder of a meeting, or that the person marked as one, read from the metadata cache alone. While
 * they wait they are held: the capture inbox, the sweep and the filing list leave them, so nothing in them is processed on its own without
 * the person knowing. With meeting documents off there are none, and every reader sees exactly what it did.
 */
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { isPeopleFile } from '../../../core/peopleFiles';
import { isInsideOrEqual, normalisePath, resolveProtectedFolders } from '../../../core/protectedPaths';
import { isRecord } from '../../../utils/typeGuards';
import { hasHandoffHeading } from '../../filing/inboxScan';
import { meetingJoinOn } from '../../plaudImport/plaudGate';
import { parseDurationSec } from '../../plaudImport/plaudTypes';
import { meetingIdentityOf } from '../meetingClaim';
import { forMeeting, isPlainNote, isRecent, startIn, suggestPlaceholders, type Placeholder, type PlaceholderFile, type RecordedMeeting } from './placeholders';

export interface MeetingPlaceholders {
    suggested: Placeholder[];
    /** Marked by the person, and no meeting fits yet */
    waiting: Array<{ path: string; title: string; ctime: number }>;
}
const NONE: MeetingPlaceholders = { suggested: [], waiting: [] };

const embedsOf = (plugin: AIOrganiserPlugin, f: TFile): string[] => (plugin.app.metadataCache.getFileCache(f)?.embeds ?? []).map((e) => e.link.split(/[#|]/)[0]);

/** What this computer knows of the recordings themselves: the time in a recorder's title, and the length. Other computers go by the note. */
function known(plugin: AIOrganiserPlugin): Map<string, { names: string[]; lengthMs: number | null }> {
    const out = new Map<string, { names: string[]; lengthMs: number | null }>();
    const runtime = plugin.plaudImport;
    if (!runtime) return out;
    for (const e of runtime.processing.entries()) {
        const row = runtime.store.get().entries[e.plaudId];
        const sec = row ? parseDurationSec(row.duration) : null;
        out.set(e.meetingId, { names: [e.audioPath, ...(row ? [row.title] : [])], lengthMs: sec === null ? null : sec * 1000 });
    }
    return out;
}

/** Notes whose words the keep-out rules cover, for that text and those rules: learnt before a list uses the hold (`shownPlaceholders`). */
const keptOut = new WeakMap<AIOrganiserPlugin, Map<string, string>>();
const judgedOn = (plugin: AIOrganiserPlugin, f: TFile): string => {
    const s = plugin.settings;
    return JSON.stringify([f.stat.mtime, s.sweepExcludedTags, s.sweepExcludedProperties, s.sweepExcludedTerms]);
};
const isKeptOut = (plugin: AIOrganiserPlugin, f: TFile): boolean => { const was = keptOut.get(plugin)?.get(f.path); return was !== undefined && was === judgedOn(plugin, f); };
export function rememberKeptOut(plugin: AIOrganiserPlugin, f: TFile, out: boolean): void {
    const map = keptOut.get(plugin) ?? new Map<string, string>();
    const was = isKeptOut(plugin, f);
    if (out) map.set(f.path, judgedOn(plugin, f)); else map.delete(f.path);
    keptOut.set(plugin, map);
    if (was !== out) forgetHeld(plugin);
}

interface Pass { files: PlaceholderFile[]; meetings: Array<RecordedMeeting & { path: string; title: string }> }

/** Could this note be a placeholder at all: a plain note in an inbox folder, in no protected or left-out one. */
function noteTest(plugin: AIOrganiserPlugin): (f: TFile) => PlaceholderFile | null {
    const s = plugin.settings;
    const inbox = s.sweepInboxFolders.map(normalisePath).filter(Boolean);
    const left = leftOut(plugin);
    return (f) => {
        const path = normalisePath(f.path);
        if (f.extension !== 'md' || isPeopleFile(path) || left(path) || !inbox.some((x) => isInsideOrEqual(path, x))) return null;
        const cache = plugin.app.metadataCache.getFileCache(f);
        const fm = isRecord(cache?.frontmatter) ? cache.frontmatter : undefined;
        if (!isPlainNote(fm) || f.path === s.sweepReportPath || hasHandoffHeading(cache?.headings) || isKeptOut(plugin, f)) return null;
        return { path: f.path, basename: f.basename, ctime: f.stat.ctime, mtime: f.stat.mtime, frontmatter: fm, embeds: embedsOf(plugin, f) };
    };
}

function leftOut(plugin: AIOrganiserPlugin): (path: string) => boolean {
    const folders = [...resolveProtectedFolders(plugin.settings.protectedFolders), ...plugin.settings.sweepExcludedFolders.map(normalisePath).filter(Boolean)];
    return (path) => folders.some((x) => isInsideOrEqual(path, x));
}

function pass(plugin: AIOrganiserPlugin): Pass {
    const facts = known(plugin);
    const left = leftOut(plugin);
    const asNote = noteTest(plugin);
    const out: Pass = { files: [], meetings: [] };
    for (const f of plugin.app.vault.getMarkdownFiles()) {
        const fm: unknown = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
        const identity = isRecord(fm) ? meetingIdentityOf(fm) : null;
        if (!isRecord(fm) || !identity) { const note = asNote(f); if (note) out.files.push(note); continue; }
        const day = typeof fm.recorded === 'string' ? fm.recorded.slice(0, 10) : '';
        if (identity.kind !== 'meeting' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || left(normalisePath(f.path))) continue;
        const fact = facts.get(identity.meetingId);
        const start = [...embedsOf(plugin, f), ...(fact?.names ?? [])].map((n) => startIn(n, day)).find((t) => t !== null) ?? null;
        out.meetings.push({ meetingId: identity.meetingId, day, start, lengthMs: fact?.lengthMs ?? null, path: f.path, title: f.basename });
    }
    return out;
}

export function readPlaceholders(plugin: AIOrganiserPlugin, now = Date.now()): MeetingPlaceholders {
    if (!meetingJoinOn(plugin.settings) || !plugin.settings.sweepInboxFolders.some((f) => normalisePath(f) !== '')) return NONE;
    const { files, meetings } = pass(plugin);
    const suggested = suggestPlaceholders(files, meetings, now);
    const taken = new Set(suggested.map((p) => p.path));
    return {
        suggested,
        waiting: files.filter((f) => forMeeting(f.frontmatter) === true && !taken.has(f.path)).map((f) => ({ path: f.path, title: f.basename, ctime: f.ctime })),
    };
}

/** The recorded meetings of the last days, newest first, for the person to choose from. */
export function recentMeetings(plugin: AIOrganiserPlugin, now = Date.now()): Array<{ meetingId: string; path: string; title: string; day: string; start: number | null }> {
    if (!meetingJoinOn(plugin.settings)) return [];
    return pass(plugin).meetings.filter((m) => isRecent(m, now))
        .sort((a, b) => b.day.localeCompare(a.day) || (b.start ?? 0) - (a.start ?? 0) || a.title.localeCompare(b.title))
        .map(({ meetingId, path, title, day, start }) => ({ meetingId, path, title, day, start }));
}

export const canBePlaceholder = (plugin: AIOrganiserPlugin, file: TFile): boolean => meetingJoinOn(plugin.settings) && noteTest(plugin)(file) !== null;

/** Asked for every note a run looks at, so one answer serves for a moment. */
const KEEP_MS = 1_500;
const NOBODY: ReadonlySet<string> = new Set();
const kept = new WeakMap<AIOrganiserPlugin, { at: number; paths: ReadonlySet<string> }>();

/** The paths the capture inbox, the sweep and filing leave alone. */
export function heldForMeeting(plugin: AIOrganiserPlugin): ReadonlySet<string> {
    if (!meetingJoinOn(plugin.settings)) return NOBODY;
    const now = Date.now();
    const last = kept.get(plugin);
    if (last && now - last.at < KEEP_MS && now >= last.at) return last.paths;
    const { suggested, waiting } = readPlaceholders(plugin, now);
    const paths = new Set([...suggested, ...waiting].map((p) => p.path));
    kept.set(plugin, { at: now, paths });
    return paths;
}

/** After the person answered or a note was joined: the next reader looks again. */
export const forgetHeld = (plugin: AIOrganiserPlugin): void => { kept.delete(plugin); };
