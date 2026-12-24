/**
 * The notes of a day beside its meetings, for the window that joins them at once. Which note belongs to which call is the shared rule's answer
 * (`placeholders.ts`). For a note that rule is not sure of, its words are compared on this computer with what each call has: its title, the
 * people invited and the first minutes said. That only decides which call is offered first; it never makes a pair sure, and nothing is sent.
 */
import type AIOrganiserPlugin from '../../../main';
import { isoDay } from '../../../utils/smallHelpers';
import { parseTranscriptFile } from '../transcriptFile';
import { loadInvite } from '../people/inviteStore';
import { filesOf, recentMeetings } from './meetingHold';
import type { Evidence } from './placeholders';
import { shownPlaceholders } from './placeholderAnswer';
import { embedCount, readPlaceholderText } from './placeholderText';

export type DayMeeting = ReturnType<typeof recentMeetings>[number];
export interface DayNote {
    path: string; title: string; files: number; missing?: number; lines: number; tasks: number;
    /** The call it looks like, offered first; null: none does */
    meetingId: string | null;
    by: Evidence | null;
    sameDay: boolean; sure: boolean; twoCalls: boolean;
}
export interface MatchDay { notes: DayNote[]; meetings: DayMeeting[]; /** Meetings of the notes' days that no note looks like and none was added to */ without: DayMeeting[] }

/** Words choose only between calls that start about as near as this: a common word must not move a note across the day */
const CLOSE_MS = 2 * 60 * 60_000;
const FIRST_MINUTES_SEC = 5 * 60;
const wordsOf = (text: string): Set<string> => new Set(text.toLocaleLowerCase().match(/\p{L}{4,}/gu) ?? []);

export type WordOwners = ReadonlyMap<string, string | null>;
/** Which call each word belongs to. A word two calls share says nothing (null). Made once for the calls of a day. */
export function wordOwners(calls: ReadonlyArray<{ meetingId: string; text: string }>): WordOwners {
    const owner = new Map<string, string | null>();
    for (const c of calls) for (const w of wordsOf(c.text)) owner.set(w, owner.has(w) ? null : c.meetingId);
    return owner;
}

/** The one call whose words the note has more of than any other's. */
export function wordsPointTo(note: string, owner: WordOwners): string | null {
    const hits = new Map<string, number>();
    for (const w of wordsOf(note)) { const id = owner.get(w); if (id) hits.set(id, (hits.get(id) ?? 0) + 1); }
    const [first, second] = [...hits].sort((a, b) => b[1] - a[1]);
    return first && first[1] > (second?.[1] ?? 0) ? first[0] : null;
}

/** What each call has to compare with. A transcript that cannot be read simply says nothing. */
async function wordsOfCalls(plugin: AIOrganiserPlugin, meetings: readonly DayMeeting[]): Promise<Array<{ meetingId: string; text: string }>> {
    const { vault } = plugin.app;
    return Promise.all(meetings.map(async (m) => {
        const path = plugin.plaudImport?.names.transcriptPathOf(m.meetingId) ?? null;
        const file = path === null ? null : vault.getFileByPath(path);
        let said = '';
        try { said = file ? (parseTranscriptFile(await vault.cachedRead(file))?.lines ?? []).filter((l) => l.at <= FIRST_MINUTES_SEC).map((l) => l.text).join(' ') : ''; } catch { /* nothing to compare with */ }
        return { meetingId: m.meetingId, text: [m.title, ...loadInvite(plugin.app, m.meetingId).invited.map((i) => i.name), said].join(' ') };
    }));
}

export async function readDay(plugin: AIOrganiserPlugin): Promise<MatchDay> {
    const { vault, metadataCache } = plugin.app;
    const [found, meetings] = [await shownPlaceholders(plugin), recentMeetings(plugin)];
    const notes: DayNote[] = [];
    const days = new Set<string>();
    const calls = new Map<string, Promise<WordOwners>>();
    const rows = [...found.suggested, ...found.waiting.map((w) => ({ path: w.path, title: w.title, meetingId: null, by: null, sameDay: undefined, sure: undefined, twoCalls: undefined }))];
    for (const p of rows) {
        const file = vault.getFileByPath(p.path);
        if (!file) continue;
        const { body, tasks, lines } = readPlaceholderText(await vault.cachedRead(file));
        const day = meetings.find((m) => m.meetingId === p.meetingId)?.day ?? isoDay(new Date(file.stat.ctime));
        days.add(day);
        let meetingId: string | null = p.meetingId;
        if (p.sure !== true) {
            if (!calls.has(day)) calls.set(day, wordsOfCalls(plugin, meetings.filter((m) => m.day === day)).then(wordOwners));
            const byWords = wordsPointTo(`${p.title}\n${body}`, await calls.get(day)!);
            const start = (id: string | null): number | null => meetings.find((m) => m.meetingId === id)?.start ?? null;
            const [timed, worded] = [start(meetingId), start(byWords)];
            if (byWords !== null && (timed === null || worded === null || Math.abs(timed - worded) <= CLOSE_MS)) meetingId = byWords;
        }
        notes.push({
            path: p.path, title: p.title, files: embedCount(body), missing: filesOf(plugin, file).missing, lines, tasks: tasks.length,
            meetingId, by: p.by, sameDay: p.sameDay === true, sure: p.sure === true, twoCalls: p.twoCalls === true,
        });
    }
    // In the order of the day
    const startOf = (n: DayNote): number => meetings.find((m) => m.meetingId === n.meetingId)?.start ?? Infinity;
    notes.sort((a, b) => (startOf(a) === startOf(b) ? a.title.localeCompare(b.title) : startOf(a) - startOf(b)));
    // A meeting whose notes file is there has something of the person's already
    const own = new Set(vault.getMarkdownFiles().flatMap((f) => { const id: unknown = metadataCache.getFileCache(f)?.frontmatter?.['aio-notes-of']; return typeof id === 'string' ? [id] : []; }));
    return { notes, meetings, without: meetings.filter((m) => days.has(m.day) && !own.has(m.meetingId) && !notes.some((n) => n.meetingId === m.meetingId)) };
}
