// @vitest-environment jsdom
// jsdom (not happy-dom): exercises sanitizePresentation()/DOMPurify — see
// https://github.com/capricorn86/happy-dom/issues/1810.
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { renderDeckToHtml } from '../src/services/presentationIr/irToHtml';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { sanitizePresentation } from '../src/services/chat/presentationSanitizer';
import { resolveTheme } from '../src/services/export/exportTheme';
import { validateDeckIr, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { POLICY_ALL_OFF, resolvePolicy, BUILT_MEMBERS } from '../src/services/presentationIr/featurePolicy';
import { buildIrSystemPrompt, parseIrFromResponse } from '../src/services/presentationIr/irPrompts';
import { irExhibitVocabulary } from '../src/services/presentationIr/timelineBlocks';
import { eligibleCapabilities, capabilityFor } from '../src/services/presentationIr/visualCapabilities';
import { coffeeDeckIr } from './fixtures/coffeeDeckIr';

const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const ON = { timeline: true, tree: true };

const TIMELINE = {
    kind: 'timeline', scale: 'dates', milestones: [
        { label: 'Harbor survey R&D <x>', date: '2025-01-15', status: 'done', provenance: { kind: 'planned' } },
        { label: 'Pilot berth opens', date: '2025-06', status: 'current', provenance: { kind: 'planned' } },
        { label: 'Full rollout', date: '2026-03', status: 'planned', provenance: { kind: 'planned' } },
        { label: 'Review', date: '2027', provenance: { kind: 'planned' } },
    ],
};
const TREE = {
    kind: 'tree', type: 'issue',
    nodes: [
        { id: 'r', label: 'Berth delays R&D', role: 'root' }, { id: 'a', label: 'Crane downtime', role: 'branch' },
        { id: 'b', label: 'Tide windows', role: 'leaf' }, { id: 'a1', label: 'Spare parts', role: 'leaf' }, { id: 'a2', label: 'Staffing', role: 'leaf' },
    ],
    edges: [{ from: 'r', to: 'a', kind: 'decomposes' }, { from: 'r', to: 'b', kind: 'decomposes' }, { from: 'a', to: 'a1', kind: 'decomposes' }, { from: 'a', to: 'a2', kind: 'decomposes' }],
};
const deckOf = (...blocks: unknown[]): unknown => ({ schemaVersion: 2, title: 'Harbor', slides: [{ id: 's1', type: 'content', title: 'Harbor plan', blocks }] });
const validated = (raw: unknown, policy: { timeline: boolean; tree: boolean } | null): SlideDeckIr => {
    const r = validateDeckIr(raw, { policy });
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
function htmlOf(deck: SlideDeckIr): string {
    const r = renderDeckToHtml(deck, theme);
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
}

interface Call { method: string; args: unknown[] }
async function pptx(deck: SlideDeckIr): Promise<{ calls: Call[]; notices: Array<{ blockKind: string; description: string }> }> {
    const calls: Call[] = [];
    class Slide {
        background: unknown;
        addText(...a: unknown[]) { calls.push({ method: 'addText', args: a }); }
        addShape(...a: unknown[]) { calls.push({ method: 'addShape', args: a }); }
        addTable(...a: unknown[]) { calls.push({ method: 'addTable', args: a }); }
        addChart() { /* unused */ }
        addImage(...a: unknown[]) { calls.push({ method: 'addImage', args: a }); }
        addNotes() { /* unused */ }
    }
    class Pptx { layout = ''; addSlide() { return new Slide(); } async write() { return new ArrayBuffer(8); } }
    const r = await renderDeckToPptx(deck, theme, { pptxModule: Pptx as unknown as never });
    if (!r.ok) throw new Error(r.error);
    return { calls, notices: r.value.notices };
}
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

describe('off path: byte-identical when the members are off', () => {
    it('members exist in the build but stay off with the framework on, unless overridden', () => {
        expect(BUILT_MEMBERS.has('timeline') && BUILT_MEMBERS.has('tree')).toBe(true);
        for (const planMode of ['storyline', 'direct'] as const) {
            const p = resolvePolicy({ framework: true }, { planMode }).policy;
            expect(p.timeline || p.tree).toBe(false);
        }
        const on = resolvePolicy({ framework: true, overrides: { timeline: true, tree: true } }, { planMode: 'direct' });
        expect(on.policy.timeline && on.policy.tree).toBe(true);
        expect(resolvePolicy({ framework: false, overrides: { timeline: true } }, { planMode: 'direct' }).policy.timeline).toBe(false);
    });

    it('an existing fixture deck renders the same bytes as before, validated with the all-off policy', () => {
        const again = validated(JSON.parse(JSON.stringify(coffeeDeckIr)), POLICY_ALL_OFF);
        expect(again).toEqual(validateDeckIr(coffeeDeckIr, { policy: null }).ok ? (validateDeckIr(coffeeDeckIr, { policy: null }) as { value: SlideDeckIr }).value : null);
        const html = htmlOf(again);
        // The same pin as the pattern renderers' off-path test (equal to HEAD before either landed).
        expect(sha(html)).toBe('252d6195773763bfd644b94527da5f02925109cfd0d625e23a3af1a00815ad7b');
        expect(html.length).toBe(15774);
        expect(html).not.toContain('data-type="timeline"');
        expect(html).not.toContain('data-type="tree"');
    });

    it('the PPTX calls for that deck are pinned', async () => {
        const { calls } = await pptx(validated(JSON.parse(JSON.stringify(coffeeDeckIr)), POLICY_ALL_OFF));
        const digest = sha(JSON.stringify(calls));
        expect(digest).toBe(PPTX_PIN);
    });

    it('a deck holding a timeline and a tree, members off: they degrade to plain blocks, the deck is accepted', () => {
        const deck = validated(deckOf(TIMELINE, TREE), POLICY_ALL_OFF);
        const kinds = deck.slides[0].blocks.map((b) => b.kind);
        expect(kinds).toEqual(['table', 'bullets']);
        const html = htmlOf(deck);
        expect(html).toContain('<table');
        expect(html).toContain('Harbor survey R&amp;D &lt;x&gt;');
        expect(html).toContain('Crane downtime');
        expect(html).not.toMatch(/data-type="(timeline|tree)"/);
    });

    it('the prompt and the registry offer neither while the members are off', () => {
        const off = buildIrSystemPrompt({});
        expect(off).not.toContain('"kind": "timeline"');
        expect(off).not.toContain('"kind": "tree"');
        expect(buildIrSystemPrompt({ exhibits: irExhibitVocabulary(ON) })).toContain('"kind": "timeline"');
        expect(buildIrSystemPrompt({ exhibits: irExhibitVocabulary(ON) })).toContain('"kind": "tree"');
        const ids = (p: typeof POLICY_ALL_OFF) => eligibleCapabilities(p).map((c) => c.id);
        expect(ids(POLICY_ALL_OFF)).not.toContain('timeline');
        expect(ids(POLICY_ALL_OFF)).not.toContain('tree');
        expect(ids({ ...POLICY_ALL_OFF, timeline: true })).toContain('timeline');
        expect(ids({ ...POLICY_ALL_OFF, tree: true })).toContain('tree');
        expect(capabilityFor('timeline')?.gate).toBe('timeline');
        expect(capabilityFor('tree')?.fallback).toBe('bullets');
    });

    it('parseIrFromResponse carries the policy: on keeps the block, off degrades it', () => {
        const raw = JSON.stringify(deckOf(TIMELINE));
        const on = parseIrFromResponse(raw, ON);
        const off = parseIrFromResponse(raw, null);
        expect(on.ok && on.value.slides[0].blocks[0].kind).toBe('timeline');
        expect(off.ok && off.value.slides[0].blocks[0].kind).toBe('table');
    });
});

describe('HTML: native timeline and tree picture', () => {
    it('a timeline is one fixed box of absolutely positioned items; every label present and escaped', () => {
        const html = htmlOf(validated(deckOf(TIMELINE), ON));
        expect(html).toContain('data-type="timeline"');
        for (const t of ['Pilot berth opens', 'Full rollout', '2025-01-15', '2027', 'Harbor survey R&amp;D &lt;x&gt;']) expect(html, t).toContain(t);
        expect(html).not.toContain('<x>');
        // Changed with the display-text fix: status is a legend word beside its marker shape, never "(done)" in a label.
        expect(html).not.toContain('(done)');
        expect(html).not.toContain('(planned)');
        expect(html).toContain('>Done<');
        expect((html.match(/<svg /g) ?? []).length).toBeGreaterThanOrEqual(4);   // one marker per milestone
    });

    it('survives the presentation sanitizer with all its text and positions', () => {
        const san = sanitizePresentation(htmlOf(validated(deckOf(TIMELINE, TREE), ON)));
        expect(san.hasSlides).toBe(true);
        const host = document.createElement('div');
        host.innerHTML = san.html;
        const box = host.querySelector('[data-type="timeline"]') as HTMLElement;
        expect(box).not.toBeNull();
        expect(box.style.position).toBe('relative');
        expect(box.textContent).toContain('Pilot berth opens');
        const kids = Array.from(box.children) as HTMLElement[];
        expect(kids.length).toBeGreaterThan(8);
        for (const k of kids) expect(k.style.position).toBe('absolute');
    });

    // Changed with the structural fix: the tree is the shared layout items (positioned boxes, text and
    // one SVG polyline per connector), the same geometry PowerPoint draws natively; no picture, no <title>.
    it('a tree is positioned boxes, text and polyline connectors that the sanitizer keeps', () => {
        const san = sanitizePresentation(htmlOf(validated(deckOf(TREE), ON)));
        const host = document.createElement('div');
        host.innerHTML = san.html;
        const box = host.querySelector('[data-type="tree"]') as HTMLElement;
        expect(box).not.toBeNull();
        expect(box.style.position).toBe('relative');
        expect(box.querySelectorAll('svg polyline').length).toBe(4);
        for (const k of Array.from(box.children) as HTMLElement[]) expect(k.style.position).toBe('absolute');
        expect(box.textContent).toContain('Crane downtime');
        expect(box.textContent).toContain('Berth delays R&D');
        expect(box.querySelector('title')).toBeNull();
    });

    it('a timeline with no room shows the table of every milestone (lossless)', () => {
        const many = { kind: 'timeline', scale: 'dates', milestones: Array.from({ length: 12 }, (_, i) => ({ label: `A quite long descriptive milestone label ${i + 1}`, date: `2025-${String(i + 1).padStart(2, '0')}-01`, provenance: { kind: 'planned' } })) };
        const html = htmlOf({ ...validated(deckOf(many), ON), slides: [{ id: 's', type: 'content', blocks: [{ kind: 'two-column', left: [many as never], right: [] }] }] } as SlideDeckIr);
        // A narrow column: lanes and the column both fail -> table with all 12 rows.
        expect(html).toContain('<table');
        expect(html).not.toContain('data-type="timeline"');
        expect((html.match(/A quite long descriptive milestone label/g) ?? []).length).toBe(12);
    });

    // Changed with the display-text fix: the notes are notices (the deck's checks), never slide text.
    it('an unparsable date shows phases; the notes are notices', () => {
        const bad = { kind: 'timeline', scale: 'dates', milestones: [{ label: 'One', date: 'Q3-ish' }, { label: 'Two', date: '2026' }] };
        const r = renderDeckToHtml(validated(deckOf(bad), ON), theme);
        if (!r.ok) throw new Error(r.error);
        expect(r.value.html).toContain('Q3-ish');
        expect(r.value.html).not.toContain('Dates not parsed');
        expect(r.value.html).not.toContain('evenly spaced');
        const notes = r.value.notices.map((n) => n.description).join(' | ');
        expect(notes).toContain('Dates not parsed');
        expect(notes).toContain('evenly spaced');
    });

    it('a milestone whose evidence disagrees shows as unverified, never silently corrected', () => {
        const raw = deckOf({ kind: 'timeline', scale: 'dates', milestones: [
            { label: 'Pilot', date: '2025-03-13', provenance: { kind: 'sourced', temporalRefId: 'd1' } }, { label: 'Next', date: '2026', provenance: { kind: 'planned' } },
        ] });
        (raw as { temporalRefs: unknown }).temporalRefs = { d1: { spanId: 'e1', token: '12 March 2025', locator: { start: 0, end: 13 }, precision: 'day', iso: '2025-03-12', state: 'verified' } };
        // Changed with the display-text fix: the slide keeps a mark (a small diamond), the reason is a notice.
        const r = renderDeckToHtml(validated(raw, ON), theme);
        if (!r.ok) throw new Error(r.error);
        expect(r.value.html).not.toContain('unverified');
        expect(r.value.html).toContain('2025-03-13');
        expect(r.value.notices.some((n) => n.blockKind === 'timeline' && /"Pilot" is unverified/.test(n.description))).toBe(true);
    });
});

describe('PPTX: a native timeline and a native tree', () => {
    it('the timeline is native shapes and text boxes, editable (no image)', async () => {
        const { calls } = await pptx(validated(deckOf(TIMELINE), ON));
        const shapes = calls.filter((c) => c.method === 'addShape').map((c) => c.args[0]);
        expect(shapes).toContain('rect');           // the axis and the leaders
        expect(shapes.filter((s) => s === 'ellipse').length).toBeGreaterThanOrEqual(4);   // markers
        const texts = calls.filter((c) => c.method === 'addText').map((c) => String(c.args[0]));
        for (const t of ['Pilot berth opens', 'Full rollout', '2025-01-15', '2027']) expect(texts.join('|'), t).toContain(t);
        expect(calls.some((c) => c.method === 'addImage')).toBe(false);
    });

    // Changed with the structural fix: the tree was one "(not editable)" SVG picture; it is now
    // native, editable rounded boxes, text boxes and line connectors from the shared layout.
    it('the tree is native boxes, text boxes and line connectors (no picture, no notice)', async () => {
        const { calls, notices } = await pptx(validated(deckOf(TREE), ON));
        expect(calls.some((c) => c.method === 'addImage')).toBe(false);
        expect(calls.filter((c) => c.method === 'addShape' && c.args[0] === 'roundRect')).toHaveLength(5);
        expect(calls.filter((c) => c.method === 'addShape' && c.args[0] === 'line').length).toBeGreaterThanOrEqual(4);
        const texts = calls.filter((c) => c.method === 'addText').map((c) => String(c.args[0])).join('|');
        expect(texts).toContain('Crane downtime');
        expect(notices.some((n) => n.blockKind === 'tree')).toBe(false);
    });

    it('an invalid tree and a degraded timeline export as plain blocks, never fail the deck', async () => {
        const cyc = { kind: 'tree', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] };
        const { calls } = await pptx(validated(deckOf(cyc, { kind: 'timeline', milestones: [{ label: 'Solo', date: '2025' }] }), ON));
        const texts = calls.filter((c) => c.method === 'addText').map((c) => JSON.stringify(c.args[0])).join('|');
        expect(texts).toContain('A');
        expect(texts).toContain('2025: Solo');   // a plain planned milestone stays a paragraph
        expect(calls.some((c) => c.method === 'addImage')).toBe(false);
    });
});

// Equal to the digest computed at HEAD before the exhibit renderers existed (checked in a detached
// worktree of HEAD), so the exhibit-free path is provably untouched.
const PPTX_PIN = '15a744e12f4f0b4200303970161b81ec1bd16c1c79dd3b02251d61a330ef767d';
