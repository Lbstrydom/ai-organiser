/** The action lines of a note in levels (plan invariants 1-5, 14, 16-18). The meeting is invented. */
import * as yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { applyActionChanges, setDue } from '../src/services/meetingPipeline/noteChanges/applyActionChanges';
import { actionFingerprint, layoutGuard, layoutOf, moveActions, parseMeetingActions, repairLayout } from '../src/services/meetingPipeline/meetingActions';
import { finalizeBrief, refreshFromStore, withStoredBrief } from '../src/services/meetingPipeline/execBriefFinish';
import { correctNoteText } from '../src/services/meetingPipeline/noteSpelling';
import { nameKeptActions } from '../src/services/meetingPipeline/keptActionNames';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { untouchedActions } from '../src/services/meetingPipeline/remakeActions';
import { linesAsWritten } from '../src/services/meetingPipeline/writtenActions';
import { buildTeamCopy } from '../src/services/meetingPipeline/teamCopy';
import { renderActions, type MeetingAction } from '../src/services/meetingPipeline/meetingNoteFormat';
import { ok } from '../src/core/result';
import { ACTIONS, ID, MINE, briefOf, levelsNote } from './helpers/levelsNote';

const EVIDENCE = { state: 'agreed', ownerGround: 'promised' } as never;
const WITH_EVIDENCE: MeetingAction[] = ACTIONS.map((a) => ({ ...a, evidence: EVIDENCE }));
const lineOf = (note: string, text: string): string => note.split('\n').find((l) => l.includes(text) && l.startsWith('- ['))!;
const idOf = (note: string, text: string): string => /\^(aio-[a-z0-9]{6})/.exec(lineOf(note, text))![1];
const parsed = (note: string) => parseMeetingActions(note, MINE, false).lines;
const act = (note: string, text: string) => parsed(note).find((l) => l.text === text)!;

describe('1. date needed', () => {
    it('goes when a day is set, and comes back only in a working meeting', () => {
        const note = levelsNote();
        const open = lineOf(note, 'Book the hall');
        expect(open).toContain('[due:: needed]');
        const dated = setDue(open, '2026-12-20', 'levels');
        expect(dated).toContain('[due:: 2026-12-20]');
        expect(dated).not.toContain('needed');
        expect(setDue(dated, null, 'levels')).toContain('[due:: needed]');
        for (const layout of ['brief', 'info'] as const) expect(setDue(dated, null, layout)).not.toContain('needed');
    });
    it('is not written for a time that is no day', () => {
        expect(lineOf(levelsNote(), 'Tidy the shed')).not.toContain('due::');
    });
});

describe('2. text, due and fingerprint', () => {
    it('are the same with and without bold, Why and needed', async () => {
        const note = levelsNote();
        const plain = levelsNote({ actions: ACTIONS.map(({ why: _, ...a }) => a) })
            .replace(/\*\*(.+?)\*\*/g, '$1').replace(/ \[due:: needed\]/g, '');
        const key = async (n: string) => Promise.all(parsed(n).map(async (l) => [l.text, l.due, await actionFingerprint(l, 'next_action', false)]));
        expect(await key(note)).toEqual(await key(plain));
    });
});

describe('3. a Why stays with its action', () => {
    const note = levelsNote();
    const WHY = 'Why: Ben knows the supplier.';
    const whyAfter = (n: string, text: string): string => n.split('\n')[n.split('\n').findIndex((l) => l.includes(text) && l.startsWith('- [')) + 1];

    it('through a move, a new owner, a tick and a cancel', () => {
        const id = idOf(note, 'fence');
        const moved = moveActions(note, new Map([[id, 'Cara']]), 'Anna Berg')!;
        expect(whyAfter(moved, 'fence')).toContain(WHY);
        const e = { text: 'Ask for a quote on the fence', heading: 'Ben', ticked: false };
        const owned = applyActionChanges(note, [{ blockId: id, owner: 'Cara', expect: e }], [], MINE);
        expect(owned.ok && whyAfter(owned.value, 'fence')).toContain(WHY);
        const done = applyActionChanges(note, [{ blockId: id, end: 'done', expect: e }], [], MINE);
        expect(done.ok && whyAfter(done.value, 'fence')).toContain(WHY);
        const gone = applyActionChanges(note, [{ blockId: id, end: 'cancel', expect: e }], [], MINE);
        expect(gone.ok && gone.value).not.toContain(WHY);
    });
    it('gets new names and corrected spelling', () => {
        const named = nameKeptActions(levelsNote({ actions: [{ text: 'Call Speaker 2', owner: 'Ben', why: 'Speaker 2 has the key.' }] }), [{ label: 'Speaker 2', name: 'Cara' }], MINE, new Set());
        expect(named.text).toContain('Why: Cara has the key.');
        const spelled = correctNoteText(note, [{ from: 'supplier', to: 'Supplyr' }], new Set());
        expect(spelled.ok && spelled.value.text).toContain('Why: Ben knows the Supplyr.');
    });
    it('is in the copy and the exported document', () => {
        const copy = buildTeamCopy(note, MINE, false);
        expect(copy.plain).toContain(WHY);
        expect(copy.plain).toContain('(date needed)');
        expect(copy.plain).toContain('Was not at the meeting: tell them.');
        const doc = parseMeetingDocument(note, { kind: 'meeting', basename: 'x', myNames: MINE });
        const actions = doc.ok ? doc.value.sections.find((s) => s.id === 'actions') : undefined;
        expect(actions?.id === 'actions' && actions.actions.find((a) => a.why === 'Ben knows the supplier.')).toBeTruthy();
        expect(doc.ok && doc.value.leftOut).toEqual([]);
    });
});

describe('4. an untouched list is told from an edited one', () => {
    const note = levelsNote({ actions: WITH_EVIDENCE }).replace(`aio-meeting-id: ${ID}`, `aio-meeting-id: ${ID}`);
    const written = linesAsWritten(note, WITH_EVIDENCE, MINE);
    const untouched = (n: string) => untouchedActions(n, MINE, new Set(), written);

    it('as written', () => {
        expect(written).toHaveLength(4);
        expect(written.filter((w) => w.under)).toHaveLength(2);
        expect(untouched(note)).not.toBeNull();
    });
    it('not after one changed Why, one added line or one removed away line', () => {
        expect(untouched(note.replace('Ben knows the supplier.', 'Ben is nearby.'))).toBeNull();
        expect(untouched(note.replace('  - Why: Ben knows the supplier.', '  - Why: Ben knows the supplier.\n  - ring first'))).toBeNull();
        expect(untouched(note.replace('*Was not at the meeting: tell them.*\n', ''))).toBeNull();
    });
});

describe('5. an older version reads the actions and refuses to write', () => {
    // As the version before the layout decided it (c415e18e): a value it does not know is read as classic and is not written to
    const oldReads = (note: string): { layout: 'brief' | 'classic'; writes: boolean } => {
        const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(note)![1];
        const value = (yaml.load(fm) as Record<string, unknown>)['aio-layout'];
        return { layout: value === 'brief' ? 'brief' : 'classic', writes: value === undefined || value === 'brief' || value === 'classic' };
    };
    it('is the note a levels or info version writes', () => {
        for (const layout of ['levels', 'info'] as const) {
            const note = levelsNote({ layout, actions: [ACTIONS[0]] });
            expect(oldReads(note)).toEqual({ layout: 'classic', writes: false });
        }
        const note = levelsNote();
        // The areas of order two are known by the note's layout: the property or the glance marker
        expect(parseMeetingActions(note.replace('aio-layout: levels', 'x: 1'), MINE, false).lines).toHaveLength(4);
    });
});

describe('14. the line the code writes in In short, for a brief stored before the page carried its day', () => {
    const made = briefOf('levels');
    const { day: _day, ...older } = made.levels!;
    const brief = { ...made, levels: older };
    const store = withStoredBrief(null, ID, 'w1', brief);
    const inShort = (n: string): string => n.slice(n.indexOf('## In short'), n.indexOf('## Decided'));

    it('counts owners and dates, and follows every action edit', () => {
        const note = levelsNote({ brief });
        expect(inShort(note)).toContain('- Still needed: an owner for 1 action, a date for 2.');
        const id = idOf(note, 'Book the hall');
        const done = applyActionChanges(note, [{ blockId: id, due: '2026-12-20', owner: 'Anna Berg', expect: { text: 'Book the hall', heading: 'No owner yet', ticked: false } }], [], MINE);
        if (!done.ok) throw new Error(done.error);
        const fresh = refreshFromStore(done.value, ok(store), MINE, note);
        expect(inShort(fresh.text)).toContain('- Still needed: a date for 1 action.');
        expect(inShort(finalizeBriefOf(done.value))).toContain('a date for 1 action.');
    });
    const finalizeBriefOf = (n: string): string => { const r = finalizeBrief(n, brief, MINE); return r.ok ? r.value : ''; };
    it('leaves an edited In short alone', () => {
        const note = levelsNote({ brief }).replace('## In short\n\n', '## In short\n\n- Mine\n');
        expect(refreshFromStore(note, ok(store), MINE)).toEqual({ text: note, kept: 'edited' });
        const removed = levelsNote({ brief }).replace(/- Still needed: .*\n/, '');
        expect(refreshFromStore(removed, ok(store), MINE, levelsNote({ brief })).kept).toBe('edited');
    });
});

describe('16 and 17. layouts stay, and Repair puts back the right one', () => {
    it('a brief note keeps Next steps', () => {
        const brief = `---\naio-layout: brief\n---\n## Next steps\n\n- [ ] x ^aio-abc123\n`;
        expect(layoutOf(brief)).toBe('brief');
        expect(parsed(brief)).toHaveLength(1);
    });
    it('puts back the value the marker names, for each of the two', () => {
        for (const layout of ['levels', 'info'] as const) {
            const note = levelsNote({ layout });
            const bare = note.replace(`aio-layout: ${layout}\n`, '');
            expect(layoutGuard(bare).ok).toBe(false);
            expect(layoutOf(repairLayout(bare)!)).toBe(layout);
        }
    });
});

describe('18. edge notes', () => {
    it('an empty list and no named people', () => {
        expect(parsed(levelsNote({ actions: [] }))).toEqual([]);
        expect(parsed(levelsNote({ myNames: [] }))).toHaveLength(4);
    });
    it('a voice list has no layout marks', () => {
        expect(renderActions(ACTIONS, { writeId: 'w', myNames: MINE, grouped: false })).not.toContain('**');
    });
    it('CRLF line ends', () => {
        const note = levelsNote().replace(/\n/g, '\r\n');
        expect(parsed(note).map((l) => l.text)).toEqual(parsed(levelsNote()).map((l) => l.text));
        expect(act(note, 'Ask for a quote on the fence').why).toBe('Ben knows the supplier.');
        const moved = moveActions(note, new Map([[idOf(note, 'fence'), 'Cara']]), 'Anna Berg')!;
        expect(moved.split('\r\n').length).toBeGreaterThan(10);
        expect(moved.replace(/\r\n/g, '')).not.toContain('\n');
    });
});
