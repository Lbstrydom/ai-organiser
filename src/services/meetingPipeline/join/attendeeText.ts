/**
 * Whether the text read from a picture is a list of attendees, and who is on it (pure). It is one only with the words such a list has (a
 * count of answers, or a line that says attendees, organiser or participants) and at least two people under them, or as many as it counts.
 * What stands above that part (the meeting's title, its text) names nobody here. Invited is not present: this only fills the invite.
 */
import { MAX_INVITED, readInvite, type InviteRow } from '../people/inviteList';

const COUNT = /^(?:accepted|tentative(?:ly accepted)?|declined|did(?:n['’]?t| not) respond|no response|not responded|none)\s*(?::\s*\d{1,4}|\(\s*\d{1,4}\s*\))$/i;
const START = /^(?:tracking|attendees?|participants?|people|invitees?|in (?:this|the) meeting|(?:meeting )?organi[sz]er|required(?: attendees?)?|optional(?: attendees?)?)\s*(?:[:(].*)?$/i;

export function attendeesIn(text: string): InviteRow[] {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const from = lines.findIndex((l) => COUNT.test(l) || START.test(l));
    if (from < 0) return [];
    const part = lines.slice(from).filter((l) => !/^(?:tracking|people|organi[sz]er)$/i.test(l))
        // A cell with a figure in it is a time or a date (`Sent on Thursday, 17/12`), never a name; the counts stand alone on their line
        .map((l) => (l.includes('|') ? l.split('|').map((c) => c.trim()).filter((c) => !/\d/.test(c)).join('\t') : l));
    const read = readInvite(part.join('\n'));
    const enough = read.rows.length >= 2 || (read.stated !== null && read.rows.length > 0 && read.rows.length >= read.stated);
    return enough && read.rows.length <= MAX_INVITED ? read.rows : [];
}
