/**
 * Speaker names on the actions a remake keeps (pure). A remake keeps the Actions section when the person has acted on it, so a
 * `### Speaker 1` heading and a "Speaker 1" in an action's words would keep the generic label although the speaker is named now.
 * Open actions are relabelled. A DECIDED action (sent, dismissed, held) is relabelled only when the caller lists it in `rekeyable`: its
 * record is keyed by a fingerprint of its heading and words, so the caller first checks that the stored fingerprint is exactly the one of
 * the line with the label put back, and re-keys the record to the new form (`renamed` says what changed). Any other decided action keeps
 * both. An action without a block id is the person's own and is left alone. Ticks, dates, fields and block ids are never touched. Exact
 * label match: `Speaker 1` is not `Speaker 10`. `relabelText` is the one definition of the words step, shared with the record's self-heal.
 */
import { toOrderOne, toOrderTwo } from './meetingNoteOrder';
import { WHY_LINE, actionsSection, moveActions, parseMeetingActions, whyLineOf, type ActionLine } from './meetingActions';
import { fencedLines, ownerHeading } from './meetingNoteFormat';
import { isGenericSpeaker } from './speakerLabels';
import { isWordToo, standsInFull } from './people/renameInNote';
import { escapeRegExp } from '../../utils/smallHelpers';

/** An action of the record whose heading or words changed: what its fingerprint is made from, before and after. */
export interface Renamed { blockId: string; before: Pick<ActionLine, 'text' | 'due' | 'heading' | 'ownerKind'>; after: Pick<ActionLine, 'text' | 'due' | 'heading' | 'ownerKind'> }
export interface KeptNames { text: string; headings: number; lines: number; renamed: Renamed[] }

/** What is not words inside an action line: fields, links, block ids. */
// Bounded spans, so a long run of brackets cannot make the scan quadratic
const FIXED = /\[[^\]\n]{0,300}::[^\]\n]{0,300}\]|\([\w -]+::[^)\n]*\)|!?\[\[[^\]\n]*\]\]|\]\([^)\n]*\)|(?:^|[ \t])\^[\w-]+/g;
const ACTION = /^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/s;
/** The generic labels that have a name now: label to name, the first usable name per label. */
export function namedLabels(labels: ReadonlyArray<{ label: string; name: string }>): Map<string, string> {
    const named = new Map<string, string>();
    for (const l of labels) {
        const name = l.name.trim();
        if (isGenericSpeaker(l.label) && name !== '' && !isGenericSpeaker(name) && !named.has(l.label.trim())) named.set(l.label.trim(), name);
    }
    return named;
}

/** The words of one action with every whole-word label named, outside fields and links. Exact label: Speaker 1 is not Speaker 10. */
export function relabelText(text: string, named: ReadonlyMap<string, string>): string {
    if (named.size === 0) return text;
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${[...named.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
    let out = '';
    let at = 0;
    const words = (part: string): void => {
        out += part.replace(re, (x, offset: number) => { const to = named.get(x) ?? x; return standsInFull(part, offset, x, to) ? x : to; });
    };
    for (const f of text.matchAll(FIXED)) { words(text.slice(at, f.index)); out += f[0]; at = f.index + f[0].length; }
    words(text.slice(at));
    return out;
}

/**
 * `rekeyable`: decided actions whose record is re-keyed with this change (checked by the caller against the stored fingerprint): they
 * are treated like open ones, and `renamed` lists what changed for them.
 */
export function nameKeptActions(note: string, labels: ReadonlyArray<{ label: string; name: string }>, myNames: readonly string[], decided: ReadonlySet<string>, rekeyable: ReadonlySet<string> = new Set(), earlier: ReadonlyMap<string, string> = new Map()): KeptNames {
    const one = toOrderOne(note, myNames);
    const out = namedInSection(one, labels, myNames, decided, rekeyable, earlier);
    return one === note ? out : { ...out, text: out.text === one ? note : toOrderTwo(out.text, myNames) };
}

function namedInSection(note: string, labels: ReadonlyArray<{ label: string; name: string }>, myNames: readonly string[], decided: ReadonlySet<string>, rekeyable: ReadonlySet<string>, earlier: ReadonlyMap<string, string>): KeptNames {
    const named = namedLabels(labels);
    // In an action's words also a name a speaker had before; headings by name are moved by the plan, not here
    const words = new Map([...named, ...[...earlier].filter(([from]) => !isWordToo(from))]);
    const none: KeptNames = { text: note, headings: 0, lines: 0, renamed: [] };
    if (words.size === 0) return none;
    const parsed = parseMeetingActions(note, myNames, false);
    const eligible = (l: ActionLine): boolean => l.blockId !== undefined && !parsed.duplicateIds.has(l.blockId) && (!decided.has(l.blockId) || rekeyable.has(l.blockId));

    // Headings: a whole heading changes only when every action under it is open, so no decided action is separated from its heading.
    // A heading nobody has yet is renamed where it stands; one that exists already is joined by moving the lines.
    let text = note;
    let headings = 0;
    const renames = new Map<string, string>();
    const moves = new Map<string, string>();
    let joined = 0;
    const byHeading = new Map<string, ActionLine[]>();
    for (const l of parsed.lines) { const at = byHeading.get(l.heading); if (at) at.push(l); else byHeading.set(l.heading, [l]); }
    // Every heading of the section, also one with no action under it yet
    const headingsNow = new Set(byHeading.keys());
    const section = actionsSection(note);
    section?.lines.forEach((raw, i) => { const h = section.fenced[i] ? null : /^###\s+(.*?)\s*$/.exec(raw); if (h) headingsNow.add(h[1]); });
    // Which labels go to which heading: several labels confirmed to one name join under one heading, with or without one that exists.
    const target = new Map<string, string[]>();
    for (const [label, name] of named) {
        const under = byHeading.get(label) ?? [];
        if (under.length === 0 || !under.every(eligible)) continue;
        const to = ownerHeading(name, myNames);
        target.set(to, [...(target.get(to) ?? []), label]);
    }
    for (const [to, labelsTo] of target) {
        const exists = headingsNow.has(to) && !named.has(to);
        labelsTo.forEach((label, i) => {
            if (exists || i > 0) { for (const l of byHeading.get(label)!) moves.set(l.blockId!, to); joined++; } else renames.set(label, to);
            headings++;
        });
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
    const lines = text.split('\n');
    let changed = 0;
    const fenced = fencedLines(lines);
    for (const l of parseMeetingActions(text, myNames, false).lines) {
        if (!eligible(l)) continue;
        const m = ACTION.exec(lines[l.line - 1]);
        if (!m) continue;
        const out = relabelText(m[2], words);
        const k = l.why === undefined ? -1 : whyLineOf(lines, fenced, l.line - 1);
        const why = k < 0 ? null : WHY_LINE.exec(lines[k])!;
        const said = why ? relabelText(why[2], words) : '';
        const renamedWhy = why !== null && said !== why[2];
        if (out !== m[2]) lines[l.line - 1] = m[1] + out;
        if (why && renamedWhy) lines[k] = why[1] + said + why[3];
        if (out !== m[2] || renamedWhy) changed++;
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

/** A speaker's label where a line of a copy of the talk says who speaks: after the list mark and the time, before the colon or the time */
const SPEAKS = /^([ \t]*(?:[-*>][ \t]+)?(?:[[(]?(?:\d+:)?\d{1,2}:\d{2}[\])]?[ \t]*)?(?:\*\*)?)([^*:[(\n]{1,60}?)(?=[ \t]*(?:\*\*|:|\[|\(|\r?$))/;

/**
 * Who speaks, named in a copy of the talk that stands in the note under its own "Transcript" heading (an older layout). Only the label in
 * front of a line changes; what was said stays as it was said.
 */
export function namedTalkCopy(note: string, named: ReadonlyMap<string, string>): string {
    if (named.size === 0) return note;
    const lines = note.split('\n');
    const fenced = fencedLines(lines);
    let inside = false;
    return lines.map((line, i) => {
        if (!fenced[i] && /^##[ \t]/.test(line)) { inside = /^##[ \t]+Transcript[ \t]*\r?$/.test(line); return line; }
        return inside && !fenced[i] ? line.replace(SPEAKS, (all, lead: string, who: string) => (named.has(who) ? lead + named.get(who)! : all)) : line;
    }).join('\n');
}
