/**
 * The notes about people (the weekly rhythm's agendas): which note is a person, found by name, and the topics a note holds.
 *
 * Names come from the metadata cache (file name and `aliases`), indexed once by normalised name. A name is acted on only when exactly one
 * note answers to it; none or several give a question for the person, never a guess. Topics are read with `cachedRead`, and only for notes
 * the cache shows an Agenda heading in, parsed once per change of the note. A note that cannot be read, or is over 1 MB, is "unavailable":
 * it is never reported as having no topics.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable, isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { getPluginManagedFolders, type AIOrganiserSettings } from '../../core/settings';
import { isPeopleFile } from '../../core/peopleFiles';
import { openTopics, type AgendaTopic } from './agendaSection';

export interface PersonEntry {
    path: string;
    /** The file name without its extension */
    name: string;
    aliases: string[];
    /** The folder the note is in, shown when two notes answer to one name */
    folder: string;
}

/** Case and spaces do not tell two names apart. */
export const normaliseName = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

export interface PersonIndex {
    people: readonly PersonEntry[];
    byName: ReadonlyMap<string, readonly PersonEntry[]>;
}

export function buildPersonIndex(people: readonly PersonEntry[]): PersonIndex {
    const byName = new Map<string, PersonEntry[]>();
    for (const p of people) {
        // One note that answers to a name twice (its file name and an alias) is one note.
        for (const key of new Set([p.name, ...p.aliases].map(normaliseName).filter(Boolean))) {
            const list = byName.get(key) ?? [];
            list.push(p);
            byName.set(key, list);
        }
    }
    return { people, byName };
}

export type PersonLookup =
    | { kind: 'found'; person: PersonEntry }
    | { kind: 'ambiguous'; candidates: readonly PersonEntry[] }
    | { kind: 'none'; sameFirstName: readonly PersonEntry[]; all: readonly PersonEntry[]; make: string };

const firstWord = (s: string): string => normaliseName(s.trim().split(/\s+/)[0] ?? '');

/** The exact match alone: one person, or nothing. No suggestions are built, so a long list of names stays a lookup each. */
export function findPerson(index: PersonIndex, name: string): PersonEntry | null {
    const key = normaliseName(name);
    const hits = key === '' ? [] : index.byName.get(key) ?? [];
    return hits.length === 1 ? hits[0] : null;
}

/** One exact match (file name or alias, case and spaces ignored) is found; several are asked, listed with their folders; none is asked, same first name first. */
export function lookupPerson(index: PersonIndex, name: string): PersonLookup {
    const key = normaliseName(name);
    const hits = key === '' ? [] : index.byName.get(key) ?? [];
    if (hits.length === 1) return { kind: 'found', person: hits[0] };
    if (hits.length > 1) return { kind: 'ambiguous', candidates: hits };
    const first = firstWord(name);
    const sameFirstName = first === '' ? [] : index.people.filter((p) => [p.name, ...p.aliases].some((n) => firstWord(n) === first));
    return { kind: 'none', sameFirstName, all: index.people, make: name.trim() };
}

/** The people notes the cache knows in the folder (subfolders count; people files of the meetings are not notes). Never a throw. */
export function readPersonEntries(plugin: AIOrganiserPlugin): Result<PersonEntry[]> {
    const folder = normalisePath(plugin.settings.peopleNotesFolder ?? '');
    if (folder === '') return err('people-folder-missing');
    const root = plugin.app.vault.getAbstractFileByPath(folder);
    if (!root || (root as { children?: unknown }).children === undefined) return err('people-folder-missing');
    const out: PersonEntry[] = [];
    for (const f of plugin.app.vault.getMarkdownFiles()) {
        if (isPeopleFile(f.path) || !isInsideOrEqual(f.path, folder)) continue;
        const raw = (plugin.app.metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined)?.aliases;
        const aliases = (Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []).filter((a): a is string => typeof a === 'string' && a.trim() !== '');
        out.push({ path: f.path, name: f.basename, aliases, folder: f.parent?.path ?? '' });
    }
    out.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
    return ok(out);
}

/** The index of the people notes, or the reason there is none. */
export function personIndex(plugin: AIOrganiserPlugin): Result<PersonIndex> {
    const entries = readPersonEntries(plugin);
    return entries.ok ? ok(buildPersonIndex(entries.value)) : err(entries.error);
}

/**
 * The folder setting, checked: empty means no agendas. It must exist, may not be protected, an inbox folder or a plugin output folder, and
 * may not contain or sit inside one of them. Returns the normalised path.
 */
export function validatePeopleFolder(raw: string, settings: Pick<AIOrganiserSettings, 'protectedFolders' | 'sweepInboxFolders'> & Parameters<typeof getPluginManagedFolders>[0], folderExists: (path: string) => boolean): Result<string> {
    const path = normalisePath(raw.trim());
    if (path === '') return ok('');
    if (/^[a-zA-Z]:/.test(raw.trim()) || raw.split(/[\\/]/).includes('..') || path.startsWith('.')) return err('people-folder-invalid');
    if (!folderExists(path)) return err('people-folder-missing');
    const guard = assertWritable(settings, 'create', path);
    if (!guard.ok) return err(guard.error);
    const others = [...settings.sweepInboxFolders, ...getPluginManagedFolders(settings)].map(normalisePath).filter(Boolean);
    if (others.some((o) => isInsideOrEqual(path, o) || isInsideOrEqual(o, path))) return err('people-folder-invalid');
    return ok(path);
}

// ---- topics -------------------------------------------------------------------------------------------------------------------

export const MAX_AGENDA_BYTES = 1_000_000;

export type PersonTopics =
    | { state: 'ok'; open: readonly AgendaTopic[] }
    /** The note could not be read or is too big: neither "no topics" nor a number */
    | { state: 'unavailable' };

interface Cached { mtime: number; size: number; result: PersonTopics }
const caches = new WeakMap<object, Map<string, Cached>>();

/** How many times a note was really read (for the tests that count work). */
export const readCounter = { reads: 0 };

/** The most notes whose topics are remembered; the oldest read is forgotten first. */
const MAX_TOPIC_MEMO = 500;

/** How long after a change the headings Obsidian holds of a note may still be the old ones. */
const HEADINGS_SETTLE_MS = 10_000;

/**
 * The open topics of one person's note. Read with `cachedRead` and parsed once per change (modified time and size); a note whose headings
 * show no Agenda is not read at all.
 */
export async function readTopics(plugin: AIOrganiserPlugin, path: string): Promise<PersonTopics> {
    const file = plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return { state: 'unavailable' };
    // Too large is said first: such a note is never reported as having no topics.
    if (file.stat.size > MAX_AGENDA_BYTES) return { state: 'unavailable' };
    const cache = plugin.app.metadataCache.getFileCache(file);
    // Obsidian reads a changed note a moment after it is saved: until then its headings are the old ones, so a note just changed is read itself.
    const settled = Date.now() - file.stat.mtime > HEADINGS_SETTLE_MS;
    if (settled && cache && !(cache.headings ?? []).some((h) => h.heading.trim().toLowerCase() === 'agenda')) return { state: 'ok', open: [] };
    const memo = caches.get(plugin) ?? new Map<string, Cached>();
    caches.set(plugin, memo);
    const held = memo.get(path);
    if (held && held.mtime === file.stat.mtime && held.size === file.stat.size) return held.result;
    // The version is taken before the read: a note that changes while it is being read is not remembered under its new version.
    const seen = { mtime: file.stat.mtime, size: file.stat.size };
    let result: PersonTopics;
    try {
        readCounter.reads++;
        result = { state: 'ok', open: openTopics(await plugin.app.vault.cachedRead(file)) };
    } catch {
        result = { state: 'unavailable' };
    }
    // A failed read is tried again next time: it is never kept as an answer.
    if (result.state === 'ok' && file.stat.mtime === seen.mtime && file.stat.size === seen.size) {
        // One entry per note, the oldest forgotten past a bound, so a long session does not hold every note it ever read.
        memo.delete(path);
        memo.set(path, { ...seen, result });
        if (memo.size > MAX_TOPIC_MEMO) memo.delete(memo.keys().next().value as string);
    }
    return result;
}
