/** The strip at the top of the waiting page's inbox: what is in the inbox folders and the two ways to work through it. Pure. */
import { plural } from '../../utils/plural';

export interface InboxCounts {
    /** Meeting and voice notes in the inbox folders (filed by their own rules) */
    meetings: number;
    /** Captures still to be read */
    captures: number;
    /** Plain notes the sweep can read */
    other: number;
}

export interface InboxStripText {
    inboxSummary: string; inboxTotal: string; inboxMeetings: string; inboxCaptures: string; inboxOther: string; inboxRead: string; inboxFind: string;
}

export interface InboxStrip {
    summary: string;
    /** `id` is the existing command that runs; both keep their own consent and review */
    buttons: Array<{ id: 'process-capture-inbox' | 'sweep-inbox'; label: string }>;
}

/** Null when there is nothing in the inbox to show. A button appears only while its feature is on and it has something to work on. */
export function inboxStrip(counts: InboxCounts, on: { capture: boolean; sweep: boolean }, t: InboxStripText): InboxStrip | null {
    const total = counts.meetings + counts.captures + counts.other;
    if (total === 0) return null;
    const parts = [
        counts.meetings > 0 ? plural(t.inboxMeetings, counts.meetings) : '',
        counts.captures > 0 ? plural(t.inboxCaptures, counts.captures) : '',
        counts.other > 0 ? plural(t.inboxOther, counts.other) : '',
    ].filter(Boolean).join(', ');
    const buttons: InboxStrip['buttons'] = [];
    if (on.capture && counts.captures > 0) buttons.push({ id: 'process-capture-inbox', label: t.inboxRead.replace('{count}', String(counts.captures)) });
    if (on.sweep && counts.other > 0) buttons.push({ id: 'sweep-inbox', label: plural(t.inboxFind, counts.other) });
    return { summary: t.inboxSummary.replace('{total}', plural(t.inboxTotal, total)).replace('{parts}', parts), buttons };
}
