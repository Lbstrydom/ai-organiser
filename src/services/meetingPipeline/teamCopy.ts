/**
 * "Copy actions for the team" (pure): the note's actions grouped by person, as HTML and as plain text, ready to paste into a Teams chat or
 * an Outlook invitation. Line text is escaped, never interpolated as markup. Block ids and inline fields are not copied.
 */
import { parseMeetingActions, type ActionLine } from './meetingActions';
import { AWAY_LINE } from './meetingNoteFormat';

export interface TeamCopy { html: string; plain: string; count: number }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** `2026-12-15` → `15 Dec`; anything else is left out rather than guessed. */
export function shortDate(due: string | undefined): string | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due ?? '');
    if (!m) return null;
    const month = Number(m[2]);
    const day = Number(m[3]);
    return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? `${day} ${MONTHS[month - 1]}` : null;
}

export const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function groups(lines: readonly ActionLine[], voice: boolean): Array<{ heading: string; lines: ActionLine[] }> {
    if (voice) return lines.length > 0 ? [{ heading: '', lines: [...lines] }] : [];
    const out: Array<{ heading: string; lines: ActionLine[] }> = [];
    const byHeading = new Map<string, { heading: string; lines: ActionLine[] }>();
    for (const l of lines) {
        const heading = l.heading.trim() === '' ? 'Unassigned' : l.heading.trim();
        const found = byHeading.get(heading);
        if (found) found.lines.push(l);
        else { const group = { heading, lines: [l] }; byHeading.set(heading, group); out.push(group); }
    }
    return out;
}

export function buildTeamCopy(noteText: string, myNames: readonly string[], voice: boolean): TeamCopy {
    const parsed = parseMeetingActions(noteText, myNames, voice);
    const html: string[] = [];
    const plain: string[] = [];
    for (const g of groups(parsed.lines, voice)) {
        if (g.heading !== '') { html.push(`<p><strong>${escapeHtml(g.heading)}</strong></p>`); plain.push(g.heading); }
        if (g.lines.some((l) => l.away)) { const note = AWAY_LINE.replace(/\*/g, ''); html.push(`<p><em>${escapeHtml(note)}</em></p>`); plain.push(note); }
        const items: string[] = [];
        for (const l of g.lines) {
            const due = shortDate(l.due);
            const suffix = due ? ` (due ${due})` : l.dueNeeded ? ' (date needed)' : '';
            const why = l.why ? `Why: ${l.why}` : '';
            items.push(`<li>${l.ticked ? `<s>${escapeHtml(l.text)}</s>` : escapeHtml(l.text)}${escapeHtml(suffix)}${why ? `<br>${escapeHtml(why)}` : ''}</li>`);
            plain.push(`- ${l.text}${suffix}${l.ticked ? ' [done]' : ''}`, ...(why ? [`  ${why}`] : []));
        }
        html.push(`<ul>${items.join('')}</ul>`);
        plain.push('');
    }
    return { html: html.join(''), plain: plain.join('\n').replace(/\n+$/, ''), count: parsed.lines.length };
}
