/**
 * Reading a meeting or voice note's `## Actions` section (pure). The note's bytes are the truth: the person may tick, edit, move or
 * delete lines, so this parses what is there and never trusts what the pipeline once wrote.
 */
import { sha256Hex } from '../attachmentDuplicateService';
import { ACTIONS_HEADING, plainLine } from './meetingNoteFormat';

export type OwnerKind = 'mine' | 'other' | 'unassigned';

export interface ActionLine {
    /** The `^aio-xxxxxx` id; absent when the person's line has none */
    blockId?: string;
    /** The text with inline fields and the block id removed */
    text: string;
    due?: string;
    at?: string;
    ticked: boolean;
    /** The raw `###` heading the line is under ('' for a voice note or a line above any heading) */
    heading: string;
    ownerKind: OwnerKind;
    /** 1-based line number in the note, for "Give it an id" */
    line: number;
}

export interface ParsedActions {
    lines: ActionLine[];
    /** Block ids that appear on more than one line: those rows are never guessed */
    duplicateIds: Set<string>;
}

const LINE = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const ID = /\s\^(aio-[a-z0-9]{6})\s*$/;
const FIELD = /\s*\[(due|at):: ([^\]]*)\]/g;
const UNASSIGNED_HEADING = /^(?:unassigned|tbc|tbd|none|n\/a|unknown|)$/i;

export const lineKey = (meetingId: string, blockId: string): string => `${meetingId}#${blockId}`;

/** Mine / other / unassigned from the heading and the person's names (never hashed: renaming a name must not change a fingerprint). */
export function ownerKindOf(heading: string, myNames: readonly string[], voice: boolean): OwnerKind {
    if (voice) return 'mine';
    const h = plainLine(heading).trim();
    if (UNASSIGNED_HEADING.test(h)) return 'unassigned';
    const lower = h.toLowerCase();
    for (const name of myNames) {
        const n = name.trim().toLowerCase();
        // Exact, or a single-word heading that is the first word of the person's full name ("Louis" for "Louis Strydom"); never the reverse.
        if (n !== '' && (lower === n || (!/\s/.test(lower) && lower === n.split(/\s+/)[0]))) return 'mine';
    }
    return 'other';
}

/** The section's text: from the Actions heading to the next level-2 heading or owned marker. Empty when the note has none. */
function actionsSection(text: string): { lines: string[]; first: number; fenced: boolean[] } | null {
    const all = text.split(/\r?\n/);
    // Fenced code is example text, not structure: it neither opens or closes the section nor yields actions.
    const fenced: boolean[] = [];
    let open: { ch: string; len: number } | null = null;
    for (const l of all) {
        const m = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
        if (open === null) { fenced.push(false); if (m) open = { ch: m[1][0], len: m[1].length }; }
        // CommonMark: a closing fence uses the same character, is at least as long as the opener, and carries nothing else.
        else { fenced.push(true); if (m && m[1][0] === open.ch && m[1].length >= open.len && l.trim() === m[1]) open = null; }
    }
    const start = all.findIndex((l, i) => !fenced[i] && l.trim() === ACTIONS_HEADING);
    if (start < 0) return null;
    let end = all.length;
    for (let i = start + 1; i < all.length; i++) {
        if (!fenced[i] && (/^#{1,2}\s/.test(all[i]) || /^<!--\s*\/?aio:/.test(all[i].trim()))) { end = i; break; }
    }
    return { lines: all.slice(start + 1, end), first: start + 2, fenced: fenced.slice(start + 1, end) };
}

export function parseMeetingActions(text: string, myNames: readonly string[], voice: boolean): ParsedActions {
    const section = actionsSection(text);
    const out: ActionLine[] = [];
    if (!section) return { lines: out, duplicateIds: new Set() };
    let heading = '';
    section.lines.forEach((raw, i) => {
        if (section.fenced[i]) return;
        const h = /^###\s+(.*?)\s*$/.exec(raw);
        if (h) { heading = h[1]; return; }
        const m = LINE.exec(raw);
        if (!m) return;
        let body = m[2];
        const id = ID.exec(body)?.[1];
        if (id) body = body.replace(ID, '');
        let due: string | undefined;
        let at: string | undefined;
        body = body.replace(FIELD, (_all, key: string, value: string) => {
            if (key === 'due' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) due = value.trim();
            if (key === 'at' && /^(?:\d+:)?\d{1,2}:\d{2}$/.test(value.trim())) at = value.trim();
            return '';
        });
        const clean = plainLine(body);
        if (clean === '') return;
        out.push({ ...(id ? { blockId: id } : {}), text: clean, ...(due ? { due } : {}), ...(at ? { at } : {}), ticked: m[1] !== ' ', heading, ownerKind: ownerKindOf(heading, myNames, voice), line: section.first + i });
    });
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const l of out) if (l.blockId) { if (seen.has(l.blockId)) dup.add(l.blockId); seen.add(l.blockId); }
    return { lines: out, duplicateIds: dup };
}

/** 1-based line of the Actions heading, or null when the note has no such section or nothing in it to decide on. */
export function actionsHeadingLine(text: string): number | null {
    return parseMeetingActions(text, [], false).lines.length > 0 ? (actionsSection(text)?.first ?? 0) - 1 : null;
}

const normaliseText = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * What the line asks for, from note content only: normalised text, due date, the raw heading (or `unassigned`, or `claimed` when it is
 * under Unassigned and its current revision records a claim) and the kind. Mine/other and the transcript time are NOT hashed.
 */
export async function actionFingerprint(line: Pick<ActionLine, 'text' | 'due' | 'heading' | 'ownerKind'>, kind: 'next_action' | 'waiting_for', claimed: boolean): Promise<string> {
    const source = line.ownerKind === 'unassigned' ? (claimed ? 'claimed' : 'unassigned') : normaliseText(line.heading);
    const body = JSON.stringify([normaliseText(line.text), line.due ?? '', source, kind]);
    return sha256Hex(new TextEncoder().encode(body).buffer);
}
