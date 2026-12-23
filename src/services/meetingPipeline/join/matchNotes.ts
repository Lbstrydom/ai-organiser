/**
 * The notes of a day beside its meetings, for the window that joins them at once. Which note belongs to which call is the shared rule's answer
 * (`placeholders.ts`). For a note that rule is not sure of, its words are compared on this computer with what each call has: its title, the
 * people invited and the first minutes said. That only decides which call is offered first; it never makes a pair sure, and nothing is sent.
 */
import type AIOrganiserPlugin from '../../../main';
import { isoDay } from '../../../utils/smallHelpers';
import { parseTranscriptFile } from '../transcriptFile';
import { loadInvite } from '../people/inviteStore';
import { recentMeetings } from './meetingHold';
import type { Evidence } from './placeholders';
import { shownPlaceholders } from './placeholderAnswer';
import { embedCount, readPlaceholderText } from './placeholderText';

export type DayMeeting = ReturnType<typeof recentMeetings>[number];
export interface DayNote {
    path: string; title: string; files: number; lines: number; tasks: number;
    /** The call it looks like, offered first; null: none does */
    meetingId: string | null;
    by: Evidence | null;
    sameDay: boolean; sure: boolean; twoCalls: boolean;
}
export interface MatchDay { notes: DayNote[]; meetings: DayMeeting[]; /** Meetings of the notes' days that no note looks like and none was added to */ without: DayMeeting[] }

const FIRST_MINUTES_SEC = 5 * 60;
const wordsOf = (text: string): Set<string> => new Set(text.toLocaleLowerCase().match(/\p{L}{4,}/gu) ?? []);

/** The one call whose words the note has more of than any other's. A word two calls share says nothing. */
export function wordsPointTo(note: string, calls: ReadonlyArray<{ meetingId: string; text: string }>): string | null {
    const mine = wordsOf(note);
    const theirs = calls.map((c) => ({ id: c.meetingId, words: wordsOf(c.text) }));
    const hits = theirs.map(({ id, words }) => ({ id, n: [...mine].filter((w) => words.has(w) && theirs.every((o) => o.id === id || !o.words.has(w))).length })).sort((a, b) => b.n - a.n);
    return hits.length > 0 && hits[0].n > 0 && hits[0].n > (hits[1]?.n ?? 0) ? hits[0].id : null;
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
    const calls = new Map<string, Promise<Array<{ meetingId: string; text: string }>>>();
    const rows = [...found.suggested, ...found.waiting.map((w) => ({ path: w.path, title: w.title, meetingId: null, by: null, sameDay: undefined, sure: undefined, twoCalls: undefined }))];
    for (const p of rows) {
        const file = vault.getFileByPath(p.path);
        if (!file) continue;
        const { body, tasks, lines } = readPlaceholderText(await vault.cachedRead(file));
        const day = meetings.find((m) => m.meetingId === p.meetingId)?.day ?? isoDay(new Date(file.stat.ctime));
        days.add(day);
        let meetingId: string | null = p.meetingId;
        if (p.sure !== true) {
            const ofDay = meetings.filter((m) => m.day === day);
            if (!calls.has(day)) calls.set(day, wordsOfCalls(plugin, ofDay));
            meetingId = wordsPointTo(`${p.title}\n${body}`, await calls.get(day)!) ?? meetingId;
        }
        notes.push({
            path: p.path, title: p.title, files: embedCount(body), lines, tasks: tasks.length,
            meetingId, by: p.by, sameDay: p.sameDay === true, sure: p.sure === true, twoCalls: p.twoCalls === true,
        });
    }
    // A meeting whose notes file is there has something of the person's already
    const own = new Set(vault.getMarkdownFiles().flatMap((f) => { const id: unknown = metadataCache.getFileCache(f)?.frontmatter?.['aio-notes-of']; return typeof id === 'string' ? [id] : []; }));
    return { notes, meetings, without: meetings.filter((m) => days.has(m.day) && !own.has(m.meetingId) && !notes.some((n) => n.meetingId === m.meetingId)) };
}
