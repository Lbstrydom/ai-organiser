import { describe, it, expect } from 'vitest';
import type { StoryboardSlide } from '../src/services/presentationIr/consultantStoryboard';
import { resolvePolicy } from '../src/services/presentationIr/featurePolicy';
import { slideItems } from '../src/services/presentationIr/designerItems';
import { buildSlideMenu } from '../src/services/presentationIr/designerMenu';
import type { MenuEntry } from '../src/services/presentationIr/designerMenu';
import { acceptPatternAnswer } from '../src/services/presentationIr/designerPatterns';
import { acceptAnswer, planSlides, slideNumbers } from '../src/services/presentationIr/designerPass';
import { normaliseTimelineBlock } from '../src/services/presentationIr/timelineBlocks';
import type { TimelineBlock } from '../src/services/presentationIr/timelineBlocks';
import { normaliseTreeBlock } from '../src/services/presentationIr/treeBlocks';
import type { TreeBlock } from '../src/services/presentationIr/treeBlocks';
import { buildIrSystemPrompt } from '../src/services/presentationIr/irPrompts';
import { DIRECT_PATTERNS, irPatternVocabulary } from '../src/services/presentationIr/patternBlocks';
import { irExhibitVocabulary } from '../src/services/presentationIr/timelineBlocks';

const resolve = (overrides: Record<string, boolean>) => resolvePolicy({ framework: true, overrides }, { planMode: 'storyline' }).policy;
const allOn = resolve({ timeline: true, tree: true });
const patternsOnly = resolve({ timeline: false, tree: false });
const noPatterns = resolve({ timeline: true, tree: true, patterns: false });
const treeOnly = resolve({ timeline: false, tree: true });
const timelineOnly = resolve({ timeline: true, tree: false });

const base = { evidence_span_ids: ['e1'], suggested_visual: 'table' as const };
const table = (columns: string[], rows: string[][]) => ({ type: 'table' as const, columns, rows: rows.map((r) => ({ cells: r.map((text) => ({ text })) })) });
const slide = (id: string, title: string, visual: StoryboardSlide['visual_data']): StoryboardSlide => (
    { ...base, id, role: 'context', action_title: title, core_message: 'The plan is set.', visual_data: visual });

const roadmap = slide('r1', 'Brightwell launches in three phases', table(['Phase', 'Milestone'], [
    ['Phase 1', 'Map the depots'], ['Phase 2', 'Pilot the northern depot'], ['Phase 3', 'Roll out to every region'],
]));
const dated = slide('r2', 'Brightwell launches by 2027', table(['When', 'Milestone'], [
    ['2027-03', 'Map the depots'], ['2026-11', 'Sign the lease'], ['2027-09', 'Go live'],
]));
const issue = slide('i1', 'Why is depot cost rising?', table(['Question', 'Driver', 'Cause'], [
    ['Why is depot cost rising?', 'Rent', 'New lease terms'],
    ['Why is depot cost rising?', 'Rent', 'Larger floor area'],
    ['Why is depot cost rising?', 'Labour', 'Overtime'],
    ['Why is depot cost rising?', 'Freight', '—'],
]));
const org = slide('o1', 'The depot team has one lead and two managers', table(['Name', 'Role', 'Reports to'], [
    ['Ines Marlowe', 'Depot lead', '—'], ['Tove Harker', 'Night manager', 'Ines Marlowe'], ['Odo Brandt', 'Day manager', 'Ines Marlowe'],
]));

const entryFor = (s: StoryboardSlide, id: string, policy = allOn): MenuEntry | undefined =>
    buildSlideMenu(s, slideItems(s), policy).find((m) => m.id === id);

function accept(s: StoryboardSlide, id: string, slots: Record<string, unknown> = {}) {
    const entry = entryFor(s, id);
    if (!entry) throw new Error(`no ${id} entry`);
    const items = slideItems(s);
    return acceptPatternAnswer({ slideId: s.id, outcome: 'pattern', entryId: id, slots }, entry, items, s);
}

describe('roadmap builds a timeline block', () => {
    it('is built from the table rows in order, every milestone planned, and survives its own normaliser', () => {
        const r = accept(roadmap, 'roadmap');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const b = r.value.block as unknown as TimelineBlock;
        expect(b.kind).toBe('timeline');
        expect(b.scale).toBe('phases');
        expect(b.milestones.map((m) => [m.phase, m.label])).toEqual([['Phase 1', 'Map the depots'], ['Phase 2', 'Pilot the northern depot'], ['Phase 3', 'Roll out to every region']]);
        expect(b.milestones.every((m) => m.provenance.kind === 'planned')).toBe(true);
        expect(normaliseTimelineBlock(b).block).not.toBeNull();
        expect(r.value.consumesSentences).toBe(false);
    });
    it('uses a dates scale when every first cell is a date, in chronological order', () => {
        const r = accept(dated, 'roadmap');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const b = r.value.block as unknown as TimelineBlock;
        expect(b.scale).toBe('dates');
        expect(b.milestones.map((m) => m.date)).toEqual(['2026-11', '2027-03', '2027-09']);
    });
    it('is not offered over capacity (13 rows), with a blank phase, or with a label over its budget', () => {
        const rows = Array.from({ length: 13 }, (_, i) => [`Phase ${i + 1}`, `Step ${i + 1}`]);
        expect(entryFor(slide('r3', 'Many', table(['P', 'M'], rows)), 'roadmap')).toBeUndefined();
        expect(entryFor(slide('r4', 'Blank', table(['P', 'M'], [['Phase 1', 'A step'], ['—', 'Another step']])), 'roadmap')).toBeUndefined();
        expect(entryFor(slide('r5', 'Long', table(['P', 'M'], [['Phase 1', 'x '.repeat(40)], ['Phase 2', 'Short']])), 'roadmap')).toBeUndefined();
    });
    it('has no slots: what a designer writes there is never read, and never a refusal', () => {
        const plain = accept(roadmap, 'roadmap');
        const r = accept(roadmap, 'roadmap', { steps: [{ itemRef: 'r1.r1', label: 'Made up' }] });
        expect(r.ok).toBe(true);
        expect(r).toEqual(plain);
        expect(JSON.stringify(r)).not.toContain('Made up');
    });
});

describe('issue-tree builds a tree block of type issue', () => {
    it('merges shared path prefixes and keeps every cell as a node', () => {
        const r = accept(issue, 'issue-tree');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const b = r.value.block as unknown as TreeBlock;
        expect(b.kind).toBe('tree');
        expect(b.type).toBe('issue');
        expect(b.nodes.map((n) => n.label)).toEqual(['Why is depot cost rising?', 'Rent', 'New lease terms', 'Larger floor area', 'Labour', 'Overtime', 'Freight']);
        expect(b.nodes[0].role).toBe('root');
        expect(b.edges.every((e) => e.kind === 'decomposes')).toBe(true);
        expect(normaliseTreeBlock(b).tree).not.toBeNull();
    });
    it('is not offered with two roots, a gap in a path, a node over budget or more than 15 nodes', () => {
        expect(entryFor(slide('i2', 'Two', table(['Q', 'D'], [['One question', 'A'], ['Another question', 'B']])), 'issue-tree')).toBeUndefined();
        expect(entryFor(slide('i3', 'Gap', table(['Q', 'D', 'C'], [['Root', '—', 'Orphan'], ['Root', 'B', 'C']])), 'issue-tree')).toBeUndefined();
        expect(entryFor(slide('i4', 'Long', table(['Q', 'D'], [['Root', 'x '.repeat(40)]])), 'issue-tree')).toBeUndefined();
        const rows = Array.from({ length: 8 }, (_, i) => ['Root', `Branch ${i}`, `Leaf ${i}`]);
        expect(entryFor(slide('i5', 'Big', table(['Q', 'D', 'C'], rows)), 'issue-tree')).toBeUndefined();
    });
    it('is not offered deeper than three levels below the root', () => {
        expect(entryFor(slide('i6', 'Deep', table(['A', 'B', 'C', 'D', 'E'], [['Root', 'B', 'C', 'D', 'E']])), 'issue-tree')).toBeUndefined();
    });
});

describe('team-org builds a tree block of type org', () => {
    it('reads reporting lines from the table, labels from its cells', () => {
        const r = accept(org, 'team-org');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const b = r.value.block as unknown as TreeBlock;
        expect(b.type).toBe('org');
        expect(b.nodes.map((n) => n.label)).toEqual(['Ines Marlowe \u2014 Depot lead', 'Tove Harker \u2014 Night manager', 'Odo Brandt \u2014 Day manager']);
        expect(b.edges).toEqual([
            { from: 'n2', to: 'n1', kind: 'reports-to' }, { from: 'n3', to: 'n1', kind: 'reports-to' },
        ]);
        expect(b.nodes.find((n) => n.role === 'root')?.label).toContain('Ines Marlowe');
    });
    it('is not offered for a manager the table does not list (nothing invented)', () => {
        const s = slide('o2', 'Team', table(['Name', 'Reports to'], [['Ines Marlowe', '—'], ['Tove Harker', 'Quill Fenwick']]));
        expect(entryFor(s, 'team-org')).toBeUndefined();
    });
    it('is not offered for a cycle, two roots, a duplicate name or a table without a reports-to column', () => {
        expect(entryFor(slide('o3', 'Cycle', table(['Name', 'Reports to'], [['Ines Marlowe', 'Tove Harker'], ['Tove Harker', 'Ines Marlowe']])), 'team-org')).toBeUndefined();
        expect(entryFor(slide('o4', 'Roots', table(['Name', 'Reports to'], [['Ines Marlowe', '—'], ['Tove Harker', '—']])), 'team-org')).toBeUndefined();
        expect(entryFor(slide('o5', 'Dup', table(['Name', 'Reports to'], [['Ines Marlowe', '—'], ['Ines Marlowe', 'Ines Marlowe']])), 'team-org')).toBeUndefined();
        expect(entryFor(slide('o6', 'Plain', table(['Name', 'City'], [['Ines Marlowe', 'Oslo'], ['Tove Harker', 'Bergen']])), 'team-org')).toBeUndefined();
    });
    it('is not offered over twelve people', () => {
        const rows = [['Boss 0', '—'], ...Array.from({ length: 12 }, (_, i) => [`Person ${i}`, 'Boss 0'])];
        expect(entryFor(slide('o7', 'Big', table(['Name', 'Reports to'], rows)), 'team-org')).toBeUndefined();
    });
});

describe('gating', () => {
    it('roadmap needs timeline and patterns; issue-tree and team-org need tree and patterns', () => {
        expect(entryFor(roadmap, 'roadmap', allOn)).toBeDefined();
        expect(entryFor(roadmap, 'roadmap', patternsOnly)).toBeUndefined();
        expect(entryFor(roadmap, 'roadmap', treeOnly)).toBeUndefined();
        expect(entryFor(roadmap, 'roadmap', noPatterns)).toBeUndefined();
        for (const [s, id] of [[issue, 'issue-tree'], [org, 'team-org']] as const) {
            expect(entryFor(s, id, allOn)).toBeDefined();
            expect(entryFor(s, id, patternsOnly)).toBeUndefined();
            expect(entryFor(s, id, timelineOnly)).toBeUndefined();
            expect(entryFor(s, id, noPatterns)).toBeUndefined();
        }
    });
    it('a designer answer for an entry that is off the menu is refused and the slide keeps its visual', () => {
        const plans = planSlides({ slides: [roadmap] } as never, patternsOnly);
        const res = acceptAnswer({ slideId: 'r1', outcome: 'pattern', entryId: 'roadmap', slots: {} } as never, plans[0]);
        expect(res.decision.kind).toBe('keep');
        expect(res.refused).toBe('off-menu');
    });
    it('on the menu, the answer is accepted as a pattern decision', () => {
        const plans = planSlides({ slides: [roadmap] } as never, allOn);
        const res = acceptAnswer({ slideId: 'r1', outcome: 'pattern', entryId: 'roadmap', slots: {} } as never, plans[0]);
        expect(res.decision.kind).toBe('pattern');
    });
    it('the Straight-to-slides vocabulary is unchanged: the three are the timeline and tree blocks already offered there', () => {
        const direct = resolvePolicy({ framework: true, overrides: { timeline: true, tree: true } }, { planMode: 'direct' }).policy;
        expect(irPatternVocabulary(direct)).toEqual(DIRECT_PATTERNS);
        for (const id of ['roadmap', 'issue-tree', 'team-org']) expect(irPatternVocabulary(direct)).not.toContain(id);
        const ex = irExhibitVocabulary(direct);
        expect(ex).toEqual(['timeline', 'tree']);
        const prompt = buildIrSystemPrompt({ patterns: irPatternVocabulary(direct), exhibits: ex });
        expect(prompt).toContain('"kind": "timeline"');
        expect(prompt).toContain('"kind": "tree"');
        for (const id of ['roadmap', 'issue-tree', 'team-org']) expect(prompt).not.toContain(`"pattern": "${id}"`);
    });
});
