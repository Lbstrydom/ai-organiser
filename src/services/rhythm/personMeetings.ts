/**
 * The meetings of a person, read from `aio-attendees` in the notes that carry `aio-meeting-id`: one index for the vault, made from the metadata
 * cache (no note is read), dropped when a meeting note changes, a markdown file is made, renamed, moved or deleted, links are resolved again or
 * the people folder changes, and made again when somebody asks. Display only: nothing here writes.
 *
 * "Last met" is the newest meeting dated today or earlier. A meeting with no date, or a date still to come, is listed last and never counts as
 * the last time. A meeting id held by two notes counts once (the first path in the vault's own order).
 */
import { TFile, type EventRef } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { meetingIdentityOf } from '../meetingPipeline/meetingClaim';
import { ATTENDEES_KEY } from './attendeeLinks';
import { dayString } from '../filing/laterDate';

export interface MeetingOf { path: string; title: string; day: string | null; meetingId: string }

const LINK = /^\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/;

/** The day a meeting note says it was recorded, YYYY-MM-DD, or null. */
export function dayOfMeeting(frontmatter: Record<string, unknown> | undefined, basename: string): string | null {
    const raw = frontmatter?.recorded;
    const text = raw instanceof Date ? dayString(raw) : typeof raw === 'string' ? raw : '';
    for (const source of [text, basename]) {
        const hit = /^(\d{4})-(\d{2})-(\d{2})/.exec(source);
        // A date that does not exist (30 February, month 13) is no date.
        if (hit && new Date(Date.UTC(+hit[1], +hit[2] - 1, +hit[3])).toISOString().slice(0, 10) === hit[0]) return hit[0];
    }
    return null;
}

/** Newest first among the meetings up to today; then the ones still to come or undated, nearest first. */
export function orderMeetings(meetings: readonly MeetingOf[], today: string): { past: MeetingOf[]; rest: MeetingOf[] } {
    const past = meetings.filter((m) => m.day !== null && m.day <= today).sort((a, b) => (b.day as string).localeCompare(a.day as string) || a.path.localeCompare(b.path));
    const rest = meetings.filter((m) => m.day === null || m.day > today).sort((a, b) => (a.day ?? '9999').localeCompare(b.day ?? '9999') || a.path.localeCompare(b.path));
    return { past, rest };
}

/** The line "Last met 16 December: Budget sign-off" needs the newest past meeting; null when there is none. */
export const lastMet = (meetings: readonly MeetingOf[], today: string): MeetingOf | null => orderMeetings(meetings, today).past[0] ?? null;

/** `paths`: the notes the index was made from; a change to any other note that is not a meeting leaves it as it is. */
interface Index { byPerson: Map<string, MeetingOf[]>; paths: Set<string> }

const states = new WeakMap<object, { index: Index | null; refs: EventRef[]; listeners: Set<() => void> }>();

function stateOf(plugin: AIOrganiserPlugin) {
    let s = states.get(plugin);
    if (s) return s;
    s = { index: null, refs: [], listeners: new Set() };
    const st = s;
    const drop = (): void => { st.index = null; for (const l of st.listeners) l(); };
    const { vault, metadataCache } = plugin.app;
    const md = (f: unknown): boolean => f instanceof TFile && f.extension === 'md';
    st.refs.push(
        metadataCache.on('changed', (f) => { if (md(f) && (metadataCache.getFileCache(f)?.frontmatter?.['aio-meeting-id'] !== undefined || st.index?.paths.has(f.path))) drop(); }),
        metadataCache.on('resolved', drop),
    );
    for (const e of ['create', 'rename', 'delete'] as const) st.refs.push(vault.on(e as 'create', (f) => { if (md(f)) drop(); }));
    for (const r of st.refs) plugin.registerEvent(r);
    states.set(plugin, st);
    return st;
}

/** Tell `listener` whenever the index was dropped (a block redraws). Returns its release. */
export function onMeetingsChanged(plugin: AIOrganiserPlugin, listener: () => void): () => void {
    const s = stateOf(plugin);
    s.listeners.add(listener);
    return () => { s.listeners.delete(listener); };
}

/** The index is dropped now: the people folder changed, a link was written, or what is known of the actions changed. Nothing to do when nobody asked for it yet. */
export function dropMeetingIndex(plugin: AIOrganiserPlugin): void {
    const s = states.get(plugin);
    if (!s) return;
    s.index = null;
    for (const l of s.listeners) l();
}

function build(plugin: AIOrganiserPlugin): Index {
    const { vault, metadataCache } = plugin.app;
    const byPerson = new Map<string, MeetingOf[]>();
    const seen = new Set<string>();
    const paths = new Set<string>();
    for (const f of vault.getMarkdownFiles()) {
        const fm = metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined;
        if (!fm) continue;
        const identity = meetingIdentityOf(fm);
        const raw = fm[ATTENDEES_KEY];
        if (!identity || identity.kind !== 'meeting' || !Array.isArray(raw)) continue;
        paths.add(f.path);
        // One meeting id counts once, whichever note holds it.
        if (seen.has(identity.meetingId)) continue;
        seen.add(identity.meetingId);
        const meeting: MeetingOf = { path: f.path, title: f.basename, day: dayOfMeeting(fm, f.basename), meetingId: identity.meetingId };
        const people = new Set<string>();
        for (const item of raw) {
            const link = typeof item === 'string' ? LINK.exec(item.trim()) : null;
            const dest = link ? metadataCache.getFirstLinkpathDest(link[1].trim(), f.path) : null;
            if (dest) people.add(dest.path);
        }
        for (const p of people) { const list = byPerson.get(p) ?? []; list.push(meeting); byPerson.set(p, list); }
    }
    return { byPerson, paths };
}

/** The meetings that name this person's note, in no order. */
export function meetingsOf(plugin: AIOrganiserPlugin, personPath: string): MeetingOf[] {
    const s = stateOf(plugin);
    s.index ??= build(plugin);
    return s.index.byPerson.get(personPath) ?? [];
}
