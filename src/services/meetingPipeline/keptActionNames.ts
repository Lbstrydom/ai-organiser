/**
 * Speaker names on the actions a remake keeps (pure). A remake keeps the Actions section when the person has acted on it, so a
 * `### Speaker 1` heading and a "Speaker 1" in an action's words would keep the generic label although the speaker is named now.
 * Only open actions with no decision are relabelled: the heading and the words of an action are part of its fingerprint in the
 * actions record, so a decided action (sent, dismissed, held) keeps both and its record stays linked. An action without a block id
 * is the person's own and is left alone. Ticks, dates, fields and block ids are never touched. Exact label match: `Speaker 1` is not
 * `Speaker 10`.
 */
import { actionsSection, moveActions, parseMeetingActions, type ActionLine } from './meetingActions';
import { ownerHeading } from './meetingNoteFormat';
import { isGenericSpeaker } from './speakerLabels';

/** An action of the record whose heading or words changed: what its fingerprint is made from, before and after. */
export interface Renamed { blockId: string; before: Pick<ActionLine, 'text' | 'due' | 'heading' | 'ownerKind'>; after: Pick<ActionLine, 'text' | 'due' | 'heading' | 'ownerKind'> }
export interface KeptNames { text: string; headings: number; lines: number; renamed: Renamed[] }

/** What is not words inside an action line: fields, links, block ids. */
const FIXED = /\[[^\]\n]*::[^\]\n]*\]|\([\w -]+::[^)\n]*\)|!?\[\[[^\]\n]*\]\]|\]\([^)\n]*\)|(?:^|[ \t])\^[\w-]+/g;
const ACTION = /^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/s;
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `rekeyable`: decided actions whose record is re-keyed with this change (a pure relabel, checked by the caller against the stored
 * fingerprint): they are treated like open ones, and `renamed` lists what changed for them.
 */
export function nameKeptActions(note: string, labels: ReadonlyArray<{ label: string; name: string }>, myNames: readonly string[], decided: ReadonlySet<string>, rekeyable: ReadonlySet<string> = new Set()): KeptNames {
    const named = new Map<string, string>();
    for (const l of labels) {
        const name = l.name.trim();
        if (isGenericSpeaker(l.label) && name !== '' && !isGenericSpeaker(name) && !named.has(l.label.trim())) named.set(l.label.trim(), name);
    }
    const none: KeptNames = { text: note, headings: 0, lines: 0, renamed: [] };
    if (named.size === 0) return none;
    const parsed = parseMeetingActions(note, myNames, false);
    const eligible = (l: ActionLine): boolean => l.blockId !== undefined && !parsed.duplicateIds.has(l.blockId) && (!decided.has(l.blockId) || rekeyable.has(l.blockId));

    // Headings: a whole heading changes only when every action under it is open, so no decided action is separated from its heading.
    // A heading nobody has yet is renamed where it stands; one that exists already is joined by moving the lines.
    let text = note;
    let headings = 0;
    const renames = new Map<string, string>();
    const moves = new Map<string, string>();
    let joined = 0;
    for (const [label, name] of named) {
        const under = parsed.lines.filter((l) => l.heading === label);
        if (under.length === 0 || !under.every(eligible)) continue;
        const to = ownerHeading(name, myNames);
        if (parsed.lines.some((l) => l.heading === to)) { for (const l of under) moves.set(l.blockId!, to); joined++; }
        else renames.set(label, to);
        headings++;
    }
    if (renames.size > 0) {
        const section = actionsSection(text);
        if (section) {
            const all = text.split('\n');
            section.lines.forEach((raw, i) => {
                const h = section.fenced[i] ? null : /^(###\s+)(.*?)(\s*)$/.exec(raw);
                const to = h ? renames.get(h[2]) : undefined;
                if (h && to !== undefined) all[section.first - 1 + i] = h[1] + to + h[3];
            });
            text = all.join('\n');
        }
    }
    if (moves.size > 0) {
        const moved = moveActions(text, moves, myNames[0]);
        if (moved === null) headings -= joined; else text = moved;
    }

    // Words: whole-word, exact label, outside fields and links.
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${[...named.keys()].sort((a, b) => b.length - a.length).map(escape).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
    const lines = text.split('\n');
    let changed = 0;
    for (const l of parseMeetingActions(text, myNames, false).lines) {
        if (!eligible(l)) continue;
        const m = ACTION.exec(lines[l.line - 1]);
        if (!m) continue;
        let out = '';
        let at = 0;
        let hit = false;
        const words = (part: string): void => { out += part.replace(re, (x) => { hit = true; return named.get(x) ?? x; }); };
        for (const f of m[2].matchAll(FIXED)) { words(m[2].slice(at, f.index)); out += f[0]; at = f.index + f[0].length; }
        words(m[2].slice(at));
        if (hit) { lines[l.line - 1] = m[1] + out; changed++; }
    }
    if (headings === 0 && changed === 0) return none;
    const out = lines.join('\n');
    const was = new Map(parsed.lines.map((l) => [l.blockId, l]));
    const renamed: Renamed[] = [];
    for (const a of parseMeetingActions(out, myNames, false).lines) {
        const b = a.blockId === undefined || !rekeyable.has(a.blockId) ? undefined : was.get(a.blockId);
        if (b && (a.text !== b.text || a.heading !== b.heading)) renamed.push({ blockId: a.blockId!, before: { text: b.text, due: b.due, heading: b.heading, ownerKind: b.ownerKind }, after: { text: a.text, due: a.due, heading: a.heading, ownerKind: a.ownerKind } });
    }
    return { text: out, headings, lines: changed, renamed };
}
