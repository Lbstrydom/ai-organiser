/**
 * Who was invited to a meeting, as the person confirmed it, and names pasted but not yet confirmed. Kept in this computer's local storage
 * until the meeting's names are settled (at most 60 days): names only, never an address or a picture, never in a note and never synced. Invited is not
 * present, so nothing here says who was there.
 */
import type { App } from 'obsidian';
import { logger } from '../../../utils/logger';
import { AZURE_SPEECH_MAX_SPEAKERS_MAX, AZURE_SPEECH_MAX_SPEAKERS_MIN } from '../../../core/constants';
import { isRecord } from '../../../utils/typeGuards';
import { sameNameKey } from './meetingPeople';
import { MAX_INVITED, type InviteResponse, type InviteRow } from './inviteList';

export const INVITE_KEY = 'ai-organiser-meeting-invites';
/** Far more meetings than wait for names at once: an invite is removed when its meeting's names are settled */
const MAX_MEETINGS = 200;
const MAX_AGE_MS = 60 * 86_400_000;

/** A kept person by id, or a name that is nobody's yet; `response`: what the invite says they answered, as information */
export interface Invitee { id?: string; name: string; response?: InviteResponse }
export interface Invite { invited: Invitee[]; pending: InviteRow[] }
export const noInvite = (): Invite => ({ invited: [], pending: [] });
export const isEmptyInvite = (i: Invite): boolean => i.invited.length === 0 && i.pending.length === 0;

/** Room beside the people named, for someone who joined without being on the list */
const SPEAKER_MARGIN = 2;

/**
 * The most speakers to tell the speech service to look for in this one recording: everybody invited or said to be there, plus a small
 * margin, within what Azure takes. An upper bound, so people who did not come do no harm. null: no invite, the setting applies.
 */
export function speakerCap(invited: readonly Invitee[], present: readonly ({ id: string } | { name: string })[]): number | null {
    if (invited.length === 0) return null;
    const keys = new Set(invited.map((i) => i.id ?? sameNameKey(i.name)));
    for (const p of present) keys.add('id' in p ? p.id : sameNameKey(p.name));
    return Math.min(AZURE_SPEECH_MAX_SPEAKERS_MAX, Math.max(AZURE_SPEECH_MAX_SPEAKERS_MIN, keys.size + SPEAKER_MARGIN));
}

type Stored = Record<string, Invite & { at: number }>;
type Storage = App & { loadLocalStorage?: (k: string) => unknown; saveLocalStorage?: (k: string, v: unknown) => void };

const RESPONSES: readonly unknown[] = ['accepted', 'tentative', 'declined', 'none'];
const invitee = (v: unknown): Invitee[] => (isRecord(v) && typeof v.name === 'string' && v.name !== ''
    ? [{ ...(typeof v.id === 'string' ? { id: v.id } : {}), name: v.name, ...(RESPONSES.includes(v.response) ? { response: v.response as InviteResponse } : {}) }] : []);

/** null: the storage could not be read, so nothing may be written over it. */
function readAll(app: App): Stored | null {
    let raw: unknown = null;
    try { raw = (app as Storage).loadLocalStorage?.(INVITE_KEY) ?? null; } catch (e) { logger.warn('MeetingNames', `The invites could not be read (${e instanceof Error ? e.message : 'unknown'})`); return null; }
    const out: Stored = {};
    if (!isRecord(raw)) return out;
    for (const [meeting, v] of Object.entries(raw)) {
        if (!isRecord(v) || typeof v.at !== 'number' || Date.now() - v.at > MAX_AGE_MS) continue;
        out[meeting] = {
            at: v.at,
            invited: (Array.isArray(v.invited) ? v.invited : []).flatMap(invitee).slice(0, MAX_INVITED),
            pending: (Array.isArray(v.pending) ? v.pending : []).flatMap(invitee).map(({ name, response }) => ({ name, ...(response ? { response } : {}) })).slice(0, MAX_INVITED),
        };
    }
    return out;
}

export function loadInvite(app: App, meetingId: string): Invite {
    const found = readAll(app)?.[meetingId];
    return found ? { invited: found.invited, pending: found.pending } : noInvite();
}

/** An empty one is removed. false: it could not be kept. */
export function saveInvite(app: App, meetingId: string, invite: Invite): boolean {
    const all = readAll(app);
    if (all === null) return false;
    if (isEmptyInvite(invite)) { if (!(meetingId in all)) return true; delete all[meetingId]; } else all[meetingId] = { at: Date.now(), invited: invite.invited, pending: invite.pending };
    const newest = Object.entries(all).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_MEETINGS);
    try { (app as Storage).saveLocalStorage?.(INVITE_KEY, newest.length === 0 ? null : Object.fromEntries(newest)); return true; } catch (e) {
        logger.warn('MeetingNames', `The invite could not be kept (${e instanceof Error ? e.message : 'unknown'})`);
        return false;
    }
}
