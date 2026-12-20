/**
 * "Link earlier meetings": the meeting notes whose confirmed attendees have a note of their own but no link yet. Found from the metadata cache and
 * the people files (no note is read, nothing is written); the person ticks the ones to link, and each ticked meeting is one edit.
 *
 * A box is ticked from the start only when the confirmed name has two words or more and is the note's own file name: a first name alone, an alias
 * or a name that resembles another is left for the person to tick.
 */
import type AIOrganiserPlugin from '../../main';
import { meetingIdentityOf } from '../meetingPipeline/meetingClaim';
import { ATTENDEES_KEY, attendeeLink, linkAttendees, planAttendees } from './attendeeLinks';
import { dayOfMeeting } from './personMeetings';
import { normaliseName, personIndex, type PersonEntry } from './personNotes';
import { raiseAvailable } from './raiseChoices';
import { Result, ok, err } from '../../core/result';

export interface EarlierRow { path: string; title: string; day: string | null; person: PersonEntry; name: string; ticked: boolean }

/** Every meeting that could take a link, newest first; `only` limits it to one person. */
export function earlierMeetingRows(plugin: AIOrganiserPlugin, only?: string, known?: ReadonlyMap<string, PersonEntry>): Result<EarlierRow[]> {
    if (!raiseAvailable(plugin.settings)) return err('attendees-off');
    const index = personIndex(plugin);
    if (!index.ok) return err(index.error);
    const names = plugin.plaudImport?.names;
    if (!names) return ok([]);
    const rows: EarlierRow[] = [];
    const seen = new Set<string>();
    const { vault, metadataCache } = plugin.app;
    for (const f of vault.getMarkdownFiles()) {
        const fm = metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined;
        const id = fm ? meetingIdentityOf(fm) : null;
        if (!fm || !id || id.kind !== 'meeting' || seen.has(id.meetingId)) continue;
        seen.add(id.meetingId);
        const there = names.presentNames(id.meetingId);
        const have = Array.isArray(fm[ATTENDEES_KEY]) ? (fm[ATTENDEES_KEY] as unknown[]).filter((v): v is string => typeof v === 'string').map((v) => v.trim()) : [];
        for (const person of planAttendees(index.value, plugin.settings.meetingMyNames, { add: there, ...(known ? { known } : {}) }).add) {
            if (only !== undefined && person.path !== only) continue;
            if (have.includes(attendeeLink(person.path))) continue;
            const name = there.find((n) => normaliseName(n) === normaliseName(person.name)) ?? there.find((n) => planAttendees(index.value, [], { add: [n], ...(known ? { known } : {}) }).add[0]?.path === person.path) ?? person.name;
            const own = normaliseName(name) === normaliseName(person.name) && name.trim().split(/\s+/).length >= 2;
            rows.push({ path: f.path, title: f.basename, day: dayOfMeeting(fm, f.basename), person, name, ticked: own });
        }
    }
    return ok(rows.sort((a, b) => (b.day ?? '').localeCompare(a.day ?? '') || a.path.localeCompare(b.path) || a.person.name.localeCompare(b.person.name)));
}

export interface LinkSummary { linked: number; failed: Array<{ path: string; error: string }> }

/** One edit per meeting; a refusal in one never stops the others. Event 4 of the four. */
export async function linkEarlierMeetings(plugin: AIOrganiserPlugin, rows: readonly EarlierRow[]): Promise<LinkSummary> {
    const byNote = new Map<string, EarlierRow[]>();
    for (const r of rows) { const group = byNote.get(r.path); if (group) group.push(r); else byNote.set(r.path, [r]); }
    const out: LinkSummary = { linked: 0, failed: [] };
    for (const [path, list] of byNote) {
        // The person each row names is the one linked: what was ticked is what is written, whatever the name now reaches.
        const done = await linkAttendees(plugin, path, { resolved: list.map((r) => r.person) }, { quiet: true });
        if (!done.ok) { out.failed.push({ path, error: done.error }); continue; }
        // Only what was really written is counted; a row that could not be linked is said, not dropped.
        const linked = new Set(done.value.add.map((p) => p.path));
        for (const r of list) {
            if (linked.has(r.person.path)) { linked.delete(r.person.path); out.linked++; } else out.failed.push({ path, error: 'not-linked' });
        }
    }
    return out;
}
