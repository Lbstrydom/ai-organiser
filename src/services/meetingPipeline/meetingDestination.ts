/**
 * Where meeting actions are sent. Pure: settings in, a list id and its name out.
 *
 * The choice, in order: the list the person picked for meeting actions; else the approved list named "Inbox" (a GTD inbox is where
 * unprocessed tasks belong, and a person who has one should never have to find a setting for it); else the main list.
 */
import type { AIOrganiserSettings } from '../../core/settings';
import { listById } from '../inboxSweep/tasksRouting';

export type MeetingListSettings = Pick<AIOrganiserSettings, 'meetingActionsListId' | 'meetingWaitingListId' | 'tasksListId' | 'tasksLists'>;

export interface MeetingDestination {
    /** The Google list id to send to; '' when no list is known at all. */
    id: string;
    /** The list's title when it is known (the main list's title is not always stored). */
    title: string;
}

const INBOX_TITLE = /^inbox$/i;

function titleOf(s: MeetingListSettings, id: string): string {
    return s.tasksLists.find((l) => l.id === id)?.title ?? '';
}

/** A picked list that is no longer among the approved ones (deleted or un-approved) is not used: the choice falls back to automatic. */
const stillApproved = (s: MeetingListSettings, id: string): boolean => id !== '' && (s.tasksLists.length === 0 || s.tasksLists.some((l) => l.id === id) || id === s.tasksListId);

/** The list for next actions. */
export function meetingActionsDestination(s: MeetingListSettings): MeetingDestination {
    if (stillApproved(s, s.meetingActionsListId)) return { id: s.meetingActionsListId, title: titleOf(s, s.meetingActionsListId) };
    const inbox = s.tasksLists.find((l) => INBOX_TITLE.test(l.title.trim()));
    if (inbox) return { id: inbox.id, title: inbox.title };
    return { id: s.tasksListId, title: titleOf(s, s.tasksListId) };
}

/** The list for Waiting For items: the one picked for them, else the same as next actions. */
export function meetingWaitingDestination(s: MeetingListSettings): MeetingDestination {
    if (stillApproved(s, s.meetingWaitingListId)) return { id: s.meetingWaitingListId, title: titleOf(s, s.meetingWaitingListId) };
    return meetingActionsDestination(s);
}

/** The list the routing rule for someday items names, when it is set up and needs no date; null otherwise (no fallback). */
export function somedayDestination(s: Pick<AIOrganiserSettings, 'tasksListId' | 'tasksLists' | 'tasksRoutingRules'>): MeetingDestination | null {
    for (const rule of s.tasksRoutingRules) {
        if (rule.kind !== 'someday_maybe' || rule.context !== undefined || rule.destination.type !== 'list') continue;
        const list = listById(s, rule.destination.listId);
        if (list) return list.needsDate ? null : { id: list.id, title: list.title };
    }
    return null;
}
