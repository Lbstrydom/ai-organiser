/**
 * `aio-attendees`: the people a meeting note's summary was written for, as links to their own notes. Written only at four events (a summary
 * with confirmed names is written, the names of a finished note are confirmed or corrected, a person's note is made or an alias ticked from a
 * meeting's window, the person confirms "Link earlier meetings"), never at start, after a sync, in the background or when the switch is turned on.
 * Only confirmed attendees, only a person with exactly one note under that name, and a failure never undoes the summary, the names or a topic.
 *
 * The property is not the meeting's record of who was there (that stays in the people files); it only lets the person's note find its meetings.
 */
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { Notice, TFile } from 'obsidian';
import { assertWritable } from '../../core/protectedPaths';
import { addListItem, removeListItem } from '../../utils/frontmatterBlock';
import { logger } from '../../utils/logger';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { readLive } from '../filing/liveText';
import { ownNameMatcher } from './ownName';
import { isMeetingNote } from '../meetingPipeline/meetingClaim';
import { normaliseName, personIndex, type PersonEntry, type PersonIndex } from './personNotes';
import { raiseAvailable } from './raiseChoices';

export const ATTENDEES_KEY = 'aio-attendees';

/** The link as it stands in the property: the person's note by its path, without the extension. */
export const attendeeLink = (personPath: string): string => `[[${personPath.replace(/\.md$/i, '')}]]`;

/** The names in a note's property: the file names of the linked people */
export function attendeeNames(plugin: AIOrganiserPlugin, notePath: string): string[] {
    const file = plugin.app.vault.getAbstractFileByPath(notePath);
    const raw = file instanceof TFile ? (plugin.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined)?.[ATTENDEES_KEY] : undefined;
    return (Array.isArray(raw) ? raw : [raw]).flatMap((l: unknown) => {
        const target = typeof l === 'string' ? /^\[\[([^|\]]+)(?:\|[^\]]*)?\]\]$/.exec(l.trim())?.[1] : undefined;
        return target === undefined ? [] : [target.slice(target.lastIndexOf('/') + 1)];
    });
}

/**
 * Can a wikilink name this note? `#`, `^` and `|` change what a link means (a heading, a block, a label) and `[` `]` end it, so a path holding one
 * would be written as a link to something else, or as none. Such a person is not linked, and is said not to be, rather than given a broken link.
 * Every ordinary path is unaffected: its link is the one `attendeeLink` always made.
 */
export const isLinkablePath = (personPath: string): boolean => !/[#^|[\]]/.test(personPath);

/**
 * `known`: people the caller has just made or given an alias to, by the name that was confirmed. The metadata cache may not have caught up with the
 * write, so the index does not know them yet; they are used only when the index finds nobody under that name (never when it finds one, and never
 * when several notes answer to the name).
 */
export interface AttendeeChange {
    add?: readonly string[]; remove?: readonly string[]; known?: ReadonlyMap<string, PersonEntry>;
    /** People the person already chose by their note (a ticked row): they are linked as chosen, not looked up again by a name. */
    resolved?: readonly PersonEntry[];
}
export interface AttendeePlan { add: PersonEntry[]; remove: PersonEntry[] }

/** The people a change is about: confirmed names that are not the person's own and that one note answers to. Everyone else is left out, never guessed. */
export function planAttendees(index: PersonIndex, myNames: readonly string[], change: AttendeeChange): AttendeePlan {
    const known = change.known;
    const isMe = ownNameMatcher(myNames, [...(change.add ?? []), ...(change.remove ?? []), ...(change.resolved ?? []).map((p) => p.name), ...[...(known?.values() ?? [])].map((p) => p.name)]);
    const pick = (names: readonly string[] | undefined): PersonEntry[] => {
        const out = new Map<string, PersonEntry>();
        for (const n of names ?? []) {
            if (isMe(n)) continue;
            const key = normaliseName(n);
            const hits = index.byName.get(key) ?? [];
            const p = hits.length === 1 ? hits[0] : hits.length === 0 ? known?.get(key) ?? null : null;
            if (p) out.set(p.path, p);
        }
        return [...out.values()];
    };
    const chosen = (change.resolved ?? []).filter((p) => !isMe(p.name));
    const add = [...new Map([...pick(change.add), ...chosen].filter((p) => isLinkablePath(p.path)).map((p) => [p.path, p])).values()];
    return { add, remove: pick(change.remove).filter((p) => !add.some((a) => a.path === p.path)) };
}

/** The text with the plan applied, or an error code. A note that is no meeting note is never changed. */
export function applyPlan(text: string, plan: AttendeePlan): Result<string> {
    if (isMeetingNote(text) === null) return err('not-a-meeting-note');
    let next = text;
    for (const p of plan.add) { const r = addListItem(next, ATTENDEES_KEY, attendeeLink(p.path)); if (!r.ok) return err(r.error); next = r.value; }
    // A link written by hand may name the note by its file name only: both forms are taken away.
    for (const p of plan.remove) for (const item of [attendeeLink(p.path), `[[${p.name}]]`]) { const r = removeListItem(next, ATTENDEES_KEY, item); if (!r.ok) return err(r.error); next = r.value; }
    return ok(next);
}

/** Write one plan into one note, in one edit through `applyNoteEdit`, no review window. */
export async function writeAttendees(plugin: AIOrganiserPlugin, notePath: string, plan: AttendeePlan): Promise<Result<void>> {
    const file = plugin.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return err('target-missing');
    const guard = assertWritable(plugin.settings, 'modify', file.path);
    if (!guard.ok) return err(guard.error);
    let failure: string | null = null;
    try {
        const baseline = await readLive(plugin, file);
        const done = await applyNoteEdit(plugin, {
            kind: 'composite', filePath: file.path, baseline,
            recompute: (current) => { const next = applyPlan(current, plan); if (!next.ok) { failure = next.error; return err(next.error); } return ok({ content: next.value }); },
        }, { review: false });
        return done.ok ? ok(undefined) : err(failure ?? done.error);
    } catch (e) {
        logger.warn('Rhythm', 'The attendee links could not be written', e);
        return err('write-failed');
    }
}

/** Where the four events meet: switch, people folder and the note decide; a failure says so in a line and goes no further. */
export async function linkAttendees(plugin: AIOrganiserPlugin, notePath: string | null, change: AttendeeChange, opts: { quiet?: boolean } = {}): Promise<Result<AttendeePlan>> {
    if (notePath === null || !raiseAvailable(plugin.settings)) return err('attendees-off');
    try {
        const index = personIndex(plugin);
        if (!index.ok) return err(index.error);
        const plan = planAttendees(index.value, plugin.settings.meetingMyNames, change);
        // A person chosen by their note whose path cannot be a link is said not to be linked, never silently left out.
        if (!opts.quiet) for (const p of (change.resolved ?? []).filter((r) => !isLinkablePath(r.path))) new Notice(plugin.t.rhythm.attendeeLinkFailed.replace('{name}', () => p.name), 8000);
        if (plan.add.length + plan.remove.length === 0) return ok(plan);
        const done = await writeAttendees(plugin, notePath, plan);
        if (!done.ok) {
            if (!opts.quiet) for (const p of plan.add) new Notice(plugin.t.rhythm.attendeeLinkFailed.replace('{name}', () => p.name), 8000);
            return err(done.error);
        }
        return ok(plan);
    } catch (e) {
        logger.warn('Rhythm', 'The attendee links could not be changed', e);
        return err('write-failed');
    }
}
