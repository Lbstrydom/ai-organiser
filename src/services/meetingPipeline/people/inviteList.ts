/**
 * The people in text copied from an invite or an attendee list: an Outlook "To" line, one name per line, or the Teams list with its roles
 * and answers. Read in code, with no AI. Pure. An e-mail address only helps to split a name and is never part of the result. Rooms, groups
 * and distribution lists are not people.
 *
 * In an invite's tracking list the names stand under headers with a count (`Accepted: 3`, `Didn't respond: 4`), each with `Required` or
 * `Optional` under it and a circle of initials beside it. A header gives the answer of those under it, never a person; what was answered is
 * information only (people join without answering), and the counts say whether every row was read.
 */
import { cleanSpeakerName } from '../speakerLabels';
import { displayName, nameWords, sameFullName } from './personName';

/** The most people one invite holds */
export const MAX_INVITED = 100;
/** The most names read from one text */
const MAX_READ = 500;
const MAX_TEXT = 40_000;

const ADDRESS = /<?\s*(?:mailto:)?([\p{L}\p{N}._%+'-]+)@[\p{L}\p{N}.-]+\s*>?/giu;
const LABEL = /^\s*(?:(?:required|optional)(?:\s+attendees?)?|to|cc|attendees?|participants?|invitees?|(?:meeting\s+)?organi[sz]er|from|sent\s+by)\s*:|^\s*sent\s+by\b/i;
/** `Anna Berg has invited you to …`: the name before the words is who sent it. */
const INVITED_YOU = /^(.*?)\s+(?:has\s+)?invited\s+you\b.*$/i;
export type InviteResponse = 'accepted' | 'tentative' | 'declined' | 'none';
export interface InviteRow { name: string; response?: InviteResponse }
export interface InviteText {
    rows: InviteRow[];
    /** How many people the headers count; null without headers. */
    stated: number | null;
    /** The text was longer than what is read, so names may be missing */
    cut: boolean;
}

const ANSWERS: ReadonlyArray<[InviteResponse, string]> = [['accepted', 'accepted'], ['tentative', 'tentative(?:ly accepted)?'], ['declined', 'declined'], ['none', "did(?:n['’]?t| not) respond|no response|not responded|none"]];
const HEADER = new RegExp(`^(${ANSWERS.map(([, p]) => p).join('|')})\\s*(?::\\s*(\\d{1,4})|\\(\\s*(\\d{1,4})\\s*\\))$`, 'i');
const answerOf = (text: string): InviteResponse | undefined => ANSWERS.find(([, p]) => new RegExp(`^(?:${p})$`, 'i').test(text.trim()))?.[0];
const ROLE_LINE = /^\s*(?:(?:meeting )?organi[sz]er|(?:required|optional)(?: attendee)?)\s*$/i;

/** A line or column that says a role or an answer, not a name. */
const NOT_A_NAME = /^(?:(?:meeting )?organi[sz]er|sent by|required(?: attendee)?|optional(?: attendee)?|accepted|declined|tentative(?:ly accepted)?|none|no response|didn'?t respond|not responded|unknown|response|attendance|attendees?|participants?|in (?:the )?meeting|invited|name|presenter|guest|external|you)$/i;
const NOT_A_PERSON = new Set(['room', 'boardroom', 'meetingroom', 'conference', 'team', 'teams', 'group', 'dept', 'department', 'staff', 'distribution', 'everyone', 'all', 'dl', 'mailbox', 'projector', 'equipment', 'zoom', 'committee', 'services', 'support', 'helpdesk', 'info', 'noreply']);
const PARTICLE = /^(?:van|von|der|den|de|del|da|di|du|la|le|ter|ten|af|al|el|bin)\b/i;

/** Whether this can be a person's name. */
export function isPersonName(name: string): boolean {
    const words = nameWords(name);
    if (words.length === 0 || words.length > 6 || /[\d@&/\\?=_]/.test(name) || !/\p{L}{2}/u.test(name)) return false;
    // `HR`, `IT`
    if (words.length === 1 && name.length <= 3 && name === name.toUpperCase()) return false;
    return !words.some((w) => w.split('-').some((part) => NOT_A_PERSON.has(part)));
}

const capital = (word: string): string => (PARTICLE.test(word) && word.length <= 3 ? word : word.replace(/(^|-)\p{L}/gu, (c) => c.toUpperCase()));
/** `first.last` as a name; null for a local part that does not split into one. */
function fromAddress(local: string): string | null {
    const words = local.toLowerCase().split(/[._]/).filter((w) => w !== '');
    return words.length > 1 && words.every((w) => /^\p{L}[\p{L}'-]*$/u.test(w)) ? words.map(capital).join(' ') : null;
}

/** `DT Tester, Dana`: the initials of the circle beside a name, copied along with it. */
function withoutInitials(entry: string): string {
    const m = /^\s*(\p{Lu}{2})\s+([^,]+,.+)$/u.exec(entry);
    if (!m) return entry;
    const starts = nameWords(m[2]).map((w) => w[0]);
    return [...m[1].toLowerCase()].every((c) => starts.includes(c)) ? m[2] : entry;
}

/** One entry of a list: a name, its address beside it or instead of it. */
function oneName(entry: string): string | null {
    let local: string | null = null;
    const without = entry.replace(ADDRESS, (_all, found: string) => { local = found; return ' '; }).replace(/\s+/g, ' ').trim();
    const spelled = local === null ? null : fromAddress(local);
    let name = without.replace(/^[,;]+|[,;]+$/g, '').trim() === '' ? spelled ?? '' : displayName(without.replace(/^[,;\s]+|[,;\s]+$/g, ''));
    // `Surname First` written without a comma, when the address says which is which.
    if (spelled !== null && !without.includes(',')) {
        const a = nameWords(name);
        const b = nameWords(spelled);
        if (a.length === 2 && b.length === 2 && a[0] === b[1] && a[1] === b[0]) name = name.split(' ').reverse().join(' ');
    }
    const clean = cleanSpeakerName(name);
    return !NOT_A_NAME.test(clean) && isPersonName(clean) ? clean : null;
}

/** Whether the address in the piece spells the second name alone: `Anna Berg, Bo Lund <bo.lund@x>` */
const ofSecond = (piece: string, second: string): boolean => {
    const local = /([^\s<(,]+)@/.exec(piece)?.[1].toLowerCase() ?? '';
    return second.toLowerCase().split(/\s+/).every((w) => local.split(/[._-]/).includes(w));
};

/** A piece without `;` that may still hold several names with commas between them. */
function splitCommas(piece: string, surnameFirst: boolean, sure = false): string[] {
    // `Jane Doe <j@x>, Richard Roe <r@x>`
    if ((piece.match(/>/g)?.length ?? 0) > 1) return piece.match(/[^>]*>|[^>]+$/g) ?? [piece];
    const bare = piece.replace(ADDRESS, ' ').replace(/\([^()]*\)/g, ' ');
    const parts = bare.split(',').map((p) => p.trim()).filter((p) => p !== '');
    // `a.b@x, c.d@x`: every part is its own address.
    const written = piece.split(',').filter((p) => p.trim() !== '');
    if (written.length > 1 && written.every((p) => p.includes('@'))) return written;
    if (parts.length < 2) return [piece];
    // `Jane Doe <j@x>, Richard Roe`: what stands after an address and a comma is somebody else.
    // Up to the address it is one entry, maybe turned: `Berg, Anna <a@x>, Bo Lund`.
    if (/@[^,]*,\s*[^\s,]/.test(piece)) return (piece.match(/[^@]*@[^,]*|[^@]+$/g) ?? [piece]).flatMap((p) => splitCommas(p.replace(/^\s*,/, ''), surnameFirst, sure));
    const [left, right] = parts.map((p) => p.split(/\s+/).length);
    // Two full names on one line: only a list that writes several names surname first makes them one person.
    if (surnameFirst && !sure && left === 2 && right === 2 && !PARTICLE.test(parts[0]) && (!piece.includes('@') || ofSecond(piece, parts[1]))) return piece.split(',');
    const oneReversed = parts.length === 2 && (surnameFirst || left === 1 || right === 1 || PARTICLE.test(parts[0]));
    return oneReversed ? [piece] : piece.split(',');
}

/** The people named in the text, each once, in the order given, with what each answered and how many the headers count. */
export function readInvite(text: string): InviteText {
    const lines = text.slice(0, MAX_TEXT).split(/\r?\n/);
    // A list with role lines under the names, or with several entries of `Surname, First`, writes names surname first: a comma there does
    // not part two people. A labelled line (`Required: A B, C D`) says nothing either way.
    // Entries of two words on each side of the comma count only beside one that is clearly turned: 'Anna Berg, Bo Lund' is two people.
    const pairs = lines.flatMap((l) => l.split(/[\t;•]/)).filter((e) => !LABEL.test(e)).map((e) => e.replace(ADDRESS, '').split(',').map((p) => p.trim())).filter((p) => p.length === 2);
    const reversed = pairs.some((p) => PARTICLE.test(p[0]) || p.some((x) => x.split(/\s+/).length !== 2)) ? pairs.length : 0;
    const surnameFirst = reversed > 1 || lines.some((l) => ROLE_LINE.test(l) || HEADER.test(l.trim()));
    const rows: InviteRow[] = [];
    let section: InviteResponse | undefined;
    let stated: number | null = null;
    let cut = text.length > MAX_TEXT;
    /** The person just read, while only their role lines have followed: an answer on its own line is theirs. */
    let latest: InviteRow | undefined;
    for (const raw of lines) {
        const line = raw.replace(INVITED_YOU, 'From: $1');
        const header = HEADER.exec(line.trim());
        if (header) {
            section = answerOf(header[1]);
            stated = (stated ?? 0) + Number(header[2] ?? header[3]);
            latest = undefined;
            continue;
        }
        if (ROLE_LINE.test(line) || line.trim() === '') continue;
        const answered = answerOf(line);
        if (answered !== undefined) {
            if (latest) latest.response ??= answered;
            latest = undefined;
            continue;
        }
        latest = undefined;
        const columns = line.split(/[\t;•]/);
        // A table row carries its own answer in a column.
        const own = columns.length > 1 ? columns.map(answerOf).find((a) => a !== undefined) : undefined;
        for (const column of columns) {
            const piece = column.replace(LABEL, ' ').trim();
            if (piece === '' || NOT_A_NAME.test(piece)) continue;
            // What the rest of the list does says nothing about a labelled line: `Required: A B, C D` is two people.
            for (const entry of splitCommas(withoutInitials(piece), (surnameFirst && !LABEL.test(column)) || piece.includes('@'), reversed > 1)) {
                const name = oneName(entry.replace(LABEL, ' '));
                if (name === null) continue;
                const response = own ?? section;
                const had = rows.find((r) => sameFullName(r.name, name));
                const row: InviteRow = had ?? { name };
                if (response) row.response ??= response;
                if (!had && rows.length >= MAX_READ) { cut = true; continue; }
                if (!had) rows.push(row);
                latest = row;
            }
        }
    }
    return { rows, stated, cut };
}

/** The names alone. */
export const parseInvite = (text: string): string[] => readInvite(text).rows.map((r) => r.name);
