/**
 * The cascading menu's contract (src/ui/menuPlan.ts): an item runs on the thing that was
 * clicked, or it is not there. Also the order, the limits, and that what is off leaves no trace.
 */
import { describe, it, expect, vi } from 'vitest';
import { QUIET_PORTS } from './helpers/quietPorts';
import { planMenu, type MenuContribution, type MenuPlan, type MenuPorts, type PlanTargetKind } from '../src/ui/menuPlan';
import { ACTIONS } from '../src/core/actionRegistry';
import { MENU_FACTS, MENU_GROUPS, MENU_GROUP_MAX, MENU_TOP_MAX, type ActionMenu, type MenuFact } from '../src/core/menuGroups';

const menus = new Map(ACTIONS.flatMap((d) => (d.menu && d.menu !== 'search-only' ? [[d.id, d.menu as ActionMenu] as const] : [])));
const withScope = (scope: string) => [...menus].filter(([, m]) => m.scope === scope).map(([id]) => id);

function ports(over: Partial<Omit<MenuPorts, 'facts'>> & { facts?: MenuFact[] } = {}) {
    const runs = { file: vi.fn(), open: vi.fn(), opening: vi.fn(), command: vi.fn() };
    const p: MenuPorts = {
        ...QUIET_PORTS, kind: 'file', isOpenFile: false, contributions: [], offered: () => true, commandReady: () => true, acceptsFile: () => false,
        label: (d) => d.id, marked: false, touch: false, canOpenFor: () => false, runOpening: runs.opening, runOnFile: runs.file, runOnOpen: runs.open, runCommand: runs.command, ...over, facts: new Set(over.facts ?? []),
    };
    return { p, runs };
}
const all = (plan: MenuPlan) => [...plan.top, ...plan.more, ...plan.groups.flatMap((g) => [...g.onItem, ...g.anywhere])];
const ids = (xs: readonly { id: string }[]) => xs.map((x) => x.id);
const group = (plan: MenuPlan, id: string) => plan.groups.find((g) => g.id === id);
const offer = (id: string): MenuContribution => ({ id, title: `provider ${id}`, icon: 'x', run: vi.fn() });

describe('what was clicked is what runs', () => {
    const targets: Array<[string, PlanTargetKind, MenuFact[]]> = [
        ['a file', 'file', [...MENU_FACTS]], ['several files', 'files', []], ['a folder', 'folder', []], ['an editor', 'editor', [...MENU_FACTS]],
    ];
    it.each(targets)('%s that is not the open note: nothing runs through the open note', (_n, kind, facts) => {
        const { p, runs } = ports({ kind, facts });
        const plan = planMenu(p);
        for (const a of all(plan)) void a.run();
        expect(runs.open).not.toHaveBeenCalled();
        expect(all(plan).length).toBeGreaterThan(0);
        const listed = new Set(ids(all(plan)));
        for (const id of [...withScope('aware'), ...withScope('item')]) expect(listed.has(id), id).toBe(false);
    });
    it('an action with a file handler runs on the clicked file', () => {
        const { p, runs } = ports({ facts: ['audio'], acceptsFile: (id) => id === 'transcribe-audio' });
        const plan = planMenu(p);
        expect(ids(group(plan, 'meetings')!.onItem)).toEqual(['transcribe-audio']);
        void plan.top[0].run();
        expect(runs.file).toHaveBeenCalledWith('transcribe-audio');
    });
    it('a provider\'s own binding wins, under the registry label in the group and its own title above', () => {
        const review = offer('review-meeting-actions');
        const { p, runs } = ports({ facts: ['meeting', 'actions-pending', 'note'], contributions: [review] });
        const plan = planMenu(p);
        expect(plan.top[0].title).toBe('provider review-meeting-actions');
        const inGroup = group(plan, 'meetings')!.onItem[0];
        expect(inGroup.title).toBe('review-meeting-actions');
        void inGroup.run();
        expect(review.run).toHaveBeenCalled();
        expect(runs.command).not.toHaveBeenCalled();
    });
    it('an action that needs its provider\'s binding is never run as a command, even on the open note', () => {
        const base = { facts: ['meeting', 'note'] as MenuFact[], isOpenFile: true };
        expect(ids(all(planMenu(ports(base).p)))).not.toContain('name-meeting-speakers');
        const name = offer('name-meeting-speakers');
        const { p, runs } = ports({ ...base, contributions: [name] });
        void group(planMenu(p), 'meetings')!.onItem.find((a) => a.id === 'name-meeting-speakers')!.run();
        expect(name.run).toHaveBeenCalled();
        expect(runs.open).not.toHaveBeenCalled();
    });
    it('the open note clicked: note actions run on it', () => {
        const { p, runs } = ports({ facts: ['note'], isOpenFile: true });
        const plan = planMenu(p);
        expect(ids(plan.top)).toEqual(['smart-summarize', 'enhance-note', 'chat-with-ai', 'find-related', 'make-google-task']);
        for (const a of plan.top) void a.run();
        expect(runs.open.mock.calls.map((c) => c[0])).toEqual(ids(plan.top));
        expect(ids(group(plan, 'find')!.onItem)).toContain('chat-with-ai');
    });
    it('in the text, the command sees the selection before the file handler is tried', () => {
        const base = { kind: 'editor' as const, facts: ['note'] as MenuFact[], isOpenFile: true, acceptsFile: () => true };
        const open = ports(base);
        for (const g of planMenu(open.p).groups) for (const a of g.onItem) void a.run();
        expect(open.runs.file).not.toHaveBeenCalled();
        const reading = ports({ ...base, commandReady: () => false });
        for (const g of planMenu(reading.p).groups) for (const a of g.onItem) void a.run();
        expect(reading.runs.file).toHaveBeenCalled();
        expect(reading.runs.open).not.toHaveBeenCalled();
    });
    it('only the ribbon with nothing open offers actions that would use the open note, and they refuse if one was opened', () => {
        const { p, runs } = ports({ kind: 'none' });
        const plan = planMenu(p);
        expect(plan.top).toEqual([]);
        const chat = group(plan, 'find')!.anywhere.find((a) => a.id === 'chat-with-ai')!;
        void chat.run();
        expect(runs.command).toHaveBeenCalledWith('chat-with-ai', true);
        void group(plan, 'find')!.anywhere.find((a) => a.id === 'semantic-search')!.run();
        expect(runs.command).toHaveBeenCalledWith('semantic-search', false);
    });
});

describe('what cannot run is not there', () => {
    it('a feature that is off contributes nothing, even through a provider, and an emptied group goes', () => {
        const off = new Set([...menus].filter(([, m]) => m.group === 'web').map(([id]) => id));
        const contributions = [offer('newsletter-mark-brief-read'), offer('web-reader')];
        const { p } = ports({ facts: ['note', 'brief'], isOpenFile: true, contributions, offered: (d) => !off.has(d.id) });
        const plan = planMenu(p);
        expect(group(plan, 'web')).toBeUndefined();
        expect(ids(all(plan)).filter((id) => off.has(id))).toEqual([]);
    });
    it('everything off: no groups and no items', () => {
        expect(planMenu(ports({ offered: () => false, facts: ['note'], isOpenFile: true }).p)).toEqual({ kind: 'note', next: [], elsewhere: [], offer: null, top: [], more: [], groups: [] });
    });
    it('a command that is not ready is left out', () => {
        const { p } = ports({ facts: ['note'], isOpenFile: true, commandReady: (id) => id !== 'record-audio' && id !== 'enhance-note' });
        const listed = ids(all(planMenu(p)));
        expect(listed).not.toContain('record-audio');
        expect(listed).not.toContain('enhance-note');
        expect(listed).toContain('smart-summarize');
    });
    it('an action for another kind of note is left out', () => {
        const listed = ids(all(planMenu(ports({ facts: ['note'], isOpenFile: true }).p)));
        for (const id of ['copy-meeting-actions', 'export-meeting-docx', 'export-minutes-docx', 'review-ai-handback', 'play-narration']) expect(listed).not.toContain(id);
    });
});

describe('the Meetings group on a meeting note', () => {
    const NEW = ['record-audio', 'import-plaud-meetings', 'import-meeting-transcript'];
    it('offers what starts a new meeting on every note, after what is about this one', () => {
        const plan = planMenu(ports({ facts: ['meeting', 'note'], isOpenFile: true, contributions: [offer('review-meeting-actions')] }).p);
        const mine = group(plan, 'meetings')!;
        for (const id of NEW) expect(ids(mine.anywhere), id).toContain(id);
        expect(ids(mine.onItem)).toContain('review-meeting-actions');
        // The open note is already minutes, so it is not offered to be made into them.
        expect(ids(all(plan))).not.toContain('create-meeting-minutes');
        for (const id of NEW) expect(ids(plan.top), id).not.toContain(id);
        const note = ids(group(planMenu(ports({ facts: ['note'], isOpenFile: true }).p), 'meetings')!.anywhere);
        expect(note).toContain('record-audio');
        expect(note).toContain('import-plaud-meetings');
    });
});

describe('order and limits', () => {
    const meeting = (facts: MenuFact[], offered: string[], over: Partial<Omit<MenuPorts, 'facts'>> = {}) =>
        planMenu(ports({ facts: ['meeting', 'adoptable', 'note', ...facts], isOpenFile: true, contributions: offered.map(offer), offered: (d) => d.id !== 'file-note' || offered.includes('file-note'), ...over }).p);
    it('a meeting note: the review leads while its actions wait, and the remake stands in for the update while that is off', () => {
        const cs = ['share-meeting', 'regenerate-meeting-summary', 'review-meeting-actions'];
        expect(ids(meeting(['actions-pending'], cs).top)).toEqual(['review-meeting-actions', 'regenerate-meeting-summary', 'share-meeting']);
        const done = meeting([], [...cs, 'update-meeting-note']);
        expect(ids(done.top)).toEqual(['update-meeting-note', 'share-meeting']);
        expect(ids(done.more).slice(0, 2)).toEqual(['regenerate-meeting-summary', 'review-meeting-actions']);
        expect(ids(group(done, 'meetings')!.onItem).slice(0, 3)).toEqual(['update-meeting-note', 'regenerate-meeting-summary', 'share-meeting']);
        expect(ids(group(done, 'tasks')!.onItem)).not.toContain('review-meeting-actions');
    });
    it('a meeting note in the inbox with everything waiting: five rows, and File this note is not the one that falls off', () => {
        const plan = meeting(['names-waiting', 'actions-pending', 'inbox'], ['file-note', 'share-meeting', 'add-to-meeting', 'update-meeting-note', 'review-meeting-actions', 'name-meeting-speakers']);
        expect(ids(plan.top)).toEqual(['name-meeting-speakers', 'review-meeting-actions', 'update-meeting-note', 'add-to-meeting', 'file-note']);
        expect(ids(plan.more)[0]).toBe('share-meeting');
        // The full window lists everything that is about this note, once
        const onNote = plan.groups.flatMap((g) => ids(g.onItem));
        expect([...ids(plan.top), ...ids(plan.more)].sort()).toEqual([...new Set([...onNote, ...ids(plan.top)])].sort());
    });
    it('what lies under the pointer comes before what the note is, and after the actions on marked text', () => {
        const cs = ['translate-selection', 'ask-ai-selection', 'digitise-image', 'edit-mermaid-diagram'].map(offer);
        const plain = planMenu(ports({ kind: 'editor', facts: ['note'], isOpenFile: true, contributions: cs.slice(2) }).p);
        expect(ids(plain.top)).toEqual(['digitise-image', 'edit-mermaid-diagram', 'smart-summarize', 'enhance-note', 'chat-with-ai']);
        const marked = planMenu(ports({ kind: 'editor', facts: ['note'], marked: true, contributions: cs }).p);
        expect(ids(marked.top)).toEqual(['ask-ai-selection', 'translate-selection', 'digitise-image', 'edit-mermaid-diagram']);
    });
    it('an empty note: starting something needs no note, but only the open one is offered it', () => {
        const at = (isOpenFile: boolean) => ids(planMenu(ports({ facts: ['note', 'empty'], isOpenFile, contributions: [offer('new-meeting-note')] }).p).top);
        expect(at(true)).toEqual(['new-meeting-note', 'new-sketch', 'record-audio', 'chat-with-ai']);
        expect(at(false)).toEqual(['new-meeting-note']);
    });
    it('a folder keeps its own items above the groups', () => {
        const plan = planMenu(ports({ kind: 'folder', contributions: [offer('protect-folder')] }).p);
        expect(ids(plan.top)).toEqual(['protect-folder']);
    });
    it('for every fact, alone and together: limits hold, groups keep their order, nothing is listed twice, and a second plan is the same', () => {
        for (const facts of [...MENU_FACTS.map((f) => [f]), [...MENU_FACTS]]) {
            const make = () => planMenu(ports({ facts, isOpenFile: true }).p);
            const plan = make();
            expect(plan.top.length).toBeLessThanOrEqual(MENU_TOP_MAX);
            expect(new Set(ids(plan.top)).size).toBe(plan.top.length);
            const order = MENU_GROUPS.map((g) => g.id).filter((id) => group(plan, id));
            expect(plan.groups.map((g) => g.id)).toEqual(order);
            for (const g of plan.groups) {
                const listed = ids([...g.onItem, ...g.anywhere]);
                expect(listed.length).toBeLessThanOrEqual(MENU_GROUP_MAX[g.id]);
                expect(new Set(listed).size).toBe(listed.length);
            }
            const shape = (x: MenuPlan) => [ids(x.top), x.groups.map((g) => [g.id, ids(g.onItem), ids(g.anywhere)])];
            expect(shape(make())).toEqual(shape(plan));
        }
    });
});
