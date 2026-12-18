/**
 * The Actions section on a remake of a meeting note (pure). A remake keeps the person's actions. While nobody has touched them (nothing
 * ticked, edited, added, sent or held), they are still only the old reading's list, and a remade note takes the new reading's list
 * instead: actions and minutes then come from one reading, so the minutes repeat none of them. Anything else keeps the section as it is.
 */
import { ACTIONS_GUIDANCE, ACTIONS_HEADING, NO_ACTIONS } from './meetingNoteFormat';
import { parseMeetingActions } from './meetingActions';

interface Span { start: number; end: number }

/** From the Actions heading to the next level-2 heading or owned marker, outside fenced code; null when the note has none. */
function actionsSpan(text: string): Span | null {
    const lines = text.split('\n');
    let offset = 0;
    let fence: string | null = null;
    let start = -1;
    for (const raw of lines) {
        const line = raw.replace(/\r$/, '');
        const f = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
        if (f !== undefined && (fence === null || f.startsWith(fence))) fence = fence === null ? f : null;
        else if (fence === null) {
            if (start < 0 && line === ACTIONS_HEADING) start = offset;
            else if (start >= 0 && (/^## /.test(line) || /^<!-- \/?aio:/.test(line))) return { start, end: offset };
        }
        offset += raw.length + 1;
    }
    return start < 0 ? null : { start, end: text.length };
}

const sectionOf = (text: string): string | null => { const s = actionsSpan(text); return s ? text.slice(s.start, s.end) : null; };

/**
 * The note's Actions section when it is still exactly the list the app last wrote and nobody acted on: the note says `aio-actions:
 * pending`, the review has no decision, and every action line stands, word for word and under the same heading, as `written` records it,
 * with nothing added. `decided` or `written` null: that cannot be told here, so nothing counts as untouched.
 */
export function untouchedActions(note: string, myNames: readonly string[], decided: ReadonlySet<string> | null, written: ReadonlyArray<{ person: string; line: string }> | null): string | null {
    if (decided === null || decided.size > 0 || written === null) return null;
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(note)?.[1] ?? '';
    if (!/^aio-actions:\s*pending\s*$/m.test(fm)) return null;
    const section = sectionOf(note);
    if (section === null) return null;
    const parsed = parseMeetingActions(note, myNames, false);
    if (parsed.duplicateIds.size > 0 || parsed.lines.some((l) => l.ticked || l.blockId === undefined || l.under !== undefined)) return null;
    const key = (person: string, line: string): string => `${person}\u0000${line}`;
    const want = new Set(written.map((w) => key(w.person, w.line)));
    let person = '';
    const seen: string[] = [];
    for (const raw of section.split(/\r?\n/).slice(1)) {
        const l = raw.trim();
        if (l.startsWith('### ')) { person = l.slice(4).trim(); continue; }
        if (l === '' || l === ACTIONS_GUIDANCE || l === NO_ACTIONS) continue;
        // Anything else is an action line the record must hold as it stands; a line of any other kind is the person's.
        if (!want.has(key(person, raw.replace(/\r$/, '')))) return null;
        seen.push(key(person, raw));
    }
    return seen.length === want.size && seen.length === parsed.lines.length ? section : null;
}

/** `current` with its Actions section, still `expected`, replaced by the one in `rendered`; null when either is missing or it changed. */
export function swapActions(current: string, expected: string, rendered: string): string | null {
    const old = actionsSpan(current);
    const fresh = sectionOf(rendered);
    if (!old || fresh === null || current.slice(old.start, old.end) !== expected) return null;
    // The fresh section ends where the rendered body's next block starts; the note's own spacing before its next block stays.
    const tail = /\n*$/.exec(current.slice(old.start, old.end))?.[0] ?? '';
    return current.slice(0, old.start) + fresh.replace(/\n*$/, '') + tail + current.slice(old.end);
}

/** The Actions section without the guidance line older notes carry; everything else as it is. */
export function withoutGuidance(current: string): string {
    const s = actionsSpan(current);
    if (!s) return current;
    const section = current.slice(s.start, s.end).replace(new RegExp(`(^|\\n)${ACTIONS_GUIDANCE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n(?:\\r?\\n)?`), '$1');
    return current.slice(0, s.start) + section + current.slice(s.end);
}
