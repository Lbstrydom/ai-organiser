/**
 * The layout at every write (plan meeting-note-exec-layout, phase 5): the remake's plan and its refusals, the fixed-order conversion in
 * both directions, the guard at the write and send boundaries, and Repair.
 */
import { describe, expect, it, vi } from 'vitest';
import { codeOnlyBrief, type BriefInput } from '../src/services/meetingPipeline/execBrief';
import { actionsForWrite, layoutGuard, parseMeetingActions, repairLayout } from '../src/services/meetingPipeline/meetingActions';
import { MINUTES_OPEN, renderNoteBody, withLayoutKey, type MeetingAction, type NoteContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { planWrite, replaceOwnedBlocks } from '../src/services/meetingPipeline/meetingNoteWriter';
import { finishLayout, planLayout, remadeNote, renderRemake } from '../src/services/meetingPipeline/remakeActions';
import { applyActionChanges } from '../src/services/meetingPipeline/noteChanges/applyActionChanges';
import { correctActions, correctNoteText } from '../src/services/meetingPipeline/noteSpelling';
import { buildReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { MeetingActionsService } from '../src/services/meetingPipeline/meetingActionsService';
import { DEFAULT_SETTINGS } from '../src/core/settings';

const ID = 'meet-1';
const ME = ['Louis'];
const actions: MeetingAction[] = [{ text: 'Draft the training plan', owner: 'Louis' }, { text: 'Send the price list', owner: 'Anna' }];
const input: BriefInput = {
    rows: [{ id: 'D1', kind: 'decision', text: 'Ship the pilot in March' }], later: [], agenda: [],
    header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: ME,
};
const briefOf = (): NoteContent => { const b = codeOnlyBrief(input); if (!b.ok) throw new Error(b.error); return { kind: 'meeting', layout: 'brief', brief: b.value, actions }; };
const briefData = (): unknown => { const c = briefOf(); return c.kind === 'meeting' && c.layout === 'brief' ? c.brief : undefined; };
const classicOf = (): NoteContent => ({ kind: 'meeting', glance: { keyFacts: [], options: [], nextSteps: [] }, actions, minutes: 'The minutes.', lean: true });
const fresh = `---\naio-meeting-id: ${ID}\n---\n# Meeting\n`;
const first = (c: NoteContent): string => {
    const plan = planWrite(fresh, { meetingId: ID, kind: 'meeting' }, c, { writeId: 'w1', myNames: ME });
    if (plan.kind !== 'write') throw new Error(JSON.stringify(plan));
    return plan.text;
};
const classicNote = (): string => first(classicOf());
const briefNote = (): string => first(briefOf());
const set = (note: string): unknown => parseMeetingActions(note, ME, false).lines.map((l) => [l.blockId, l.text, l.ticked, l.heading]);

/** A remake of a note whose actions the person keeps, through the very steps the runtime takes inside its one edit. */
function remake(current: string, settingOn: boolean, content: NoteContent): ReturnType<typeof finishLayout> & { plan: ReturnType<typeof planLayout> } {
    const wanted = settingOn ? 'brief' : 'classic';
    const plan = planLayout(current, wanted);
    const brief = content.kind === 'meeting' && content.layout === 'brief' ? { brief: content.brief } : {};
    const rendered = renderRemake(content, plan, { writeId: 'w2', myNames: ME });
    return { ...remadeNote(current, rendered, { layout: { plan, wanted, ...brief }, lean: true, untouched: null }, ME), plan };
}

describe('the plan of a remake', () => {
    it('stays when the wanted layout is the note\'s own', () => {
        expect(planLayout(classicNote(), 'classic')).toEqual({ current: 'classic', target: 'classic', edit: null });
        expect(planLayout(briefNote(), 'brief')).toEqual({ current: 'brief', target: 'brief', edit: null });
    });
    it('converts by the one heading line and the first action under it', () => {
        const note = classicNote();
        const id = parseMeetingActions(note, ME, false).lines[0].blockId!;
        expect(planLayout(note, 'brief')).toEqual({ current: 'classic', target: 'brief', edit: { from: '## Actions', to: '## Next steps', firstId: id } });
    });
    it('keeps the layout when the person renamed the heading or wrote the other one', () => {
        expect(planLayout(classicNote().replace('## Actions', '## Our actions'), 'brief')).toMatchObject({ target: 'classic', refused: 'heading-edited' });
        expect(planLayout(`${classicNote()}\n## Next steps\n\n- mine\n`, 'brief')).toMatchObject({ target: 'classic', refused: 'heading-twice' });
        // A brief note with the heading twice does not say which one holds its actions: refused before any plan
        expect(planLayout(`${briefNote()}\n## Next steps\n`, 'classic')).toMatchObject({ target: 'brief', refused: 'layout-unknown' });
    });
    it('refuses a note whose layout is unclear', () => {
        const lost = briefNote().replace('aio-layout: brief\n', '');
        expect(planLayout(lost, 'brief')).toMatchObject({ refused: 'layout-unknown' });
        expect(planLayout(lost, 'classic')).toMatchObject({ refused: 'layout-unknown' });
    });
});

describe('a classic write on a note that names a layout (253 gate C3)', () => {
    const classic: NoteContent = { kind: 'meeting', glance: { keyFacts: [], options: [], nextSteps: [] }, actions, minutes: 'm' };
    const voice: NoteContent = { kind: 'voice', summary: 'A thought', ideas: [], actions: [{ text: 'Draft the training plan', owner: '' }] };
    const plan = (line: string, content: NoteContent = classic) => planWrite(`---\naio-meeting-id: ${ID}\n${line}tags: [a]\n---\n# Meeting\n`, { meetingId: ID, kind: content.kind }, content, { writeId: 'w1', myNames: ME, newId: ids() });
    const ids = (): (() => string) => { let n = 0; return () => `aaaaa${n++}`; };
    it.each(['aio-layout: brief\n', '"aio-layout": brief\n', 'aio-layout: >-\n  brief\n', 'aio-layout: wide\n'])('takes the property out, and nothing else differs: %j', (line) => {
        for (const content of [classic, voice]) {
            const made = plan(line, content);
            // The same bytes as for a note that never had the property
            expect(made).toEqual(plan('', content));
            if (made.kind !== 'write') throw new Error(JSON.stringify(made));
            expect(layoutGuard(made.text)).toEqual({ ok: true, value: 'classic' });
            expect(parseMeetingActions(made.text, ME, content.kind === 'voice').lines[0]?.text).toBe('Draft the training plan');
        }
    });
    it('refuses when the property cannot be taken out, as a brief write does', () => {
        expect(plan('aio-layout: brief\naio-layout: brief\n')).toEqual({ kind: 'refuse', code: 'plaud-process-note-changed' });
    });
    it('a note that names the classic layout itself keeps its line', () => {
        const made = plan('aio-layout: classic\n');
        expect(made.kind === 'write' && made.text).toContain('\naio-layout: classic\n');
    });
});

describe('gate C3: the layout property only through withLayoutKey', () => {
    const fm = (note: string): string => note.slice(0, note.indexOf('\n---\n', 4) + 5);
    it('a first brief write over a quoted key gives one property, read as brief', () => {
        const quoted = `---\naio-meeting-id: ${ID}\n"aio-layout": classic\n---\n# Meeting\n`;
        const plan = planWrite(quoted, { meetingId: ID, kind: 'meeting' }, briefOf(), { writeId: 'w1', myNames: ME });
        if (plan.kind !== 'write') throw new Error(JSON.stringify(plan));
        expect(fm(plan.text).match(/aio-layout/g)).toHaveLength(1);
        expect(layoutGuard(plan.text)).toEqual({ ok: true, value: 'brief' });
    });
    it('brief to classic removes a folded or quoted property whole', () => {
        for (const key of ['aio-layout: >-\n  brief', '"aio-layout": brief', "'aio-layout': |\n  brief"]) {
            const before = briefNote().replace('aio-layout: brief', key);
            expect(layoutGuard(before)).toEqual({ ok: true, value: 'brief' });
            const done = remake(before, false, classicOf());
            if (!done.ok) throw new Error(done.error);
            expect(fm(done.value)).not.toContain('aio-layout');
            expect(fm(done.value)).not.toMatch(/^\s+brief$/m);
            expect(layoutGuard(done.value)).toEqual({ ok: true, value: 'classic' });
            expect(set(done.value)).toEqual(set(before));
        }
    });
    it('classic to brief replaces a folded or quoted classic property: one property, brief', () => {
        for (const key of ['aio-layout: >-\n  classic', '"aio-layout": classic']) {
            const before = classicNote().replace(`aio-meeting-id: ${ID}\n`, `aio-meeting-id: ${ID}\n${key}\n`);
            expect(layoutGuard(before)).toEqual({ ok: true, value: 'classic' });
            const done = remake(before, true, briefOf());
            if (!done.ok) throw new Error(done.error);
            expect(fm(done.value).match(/aio-layout/g)).toHaveLength(1);
            expect(fm(done.value)).not.toMatch(/^\s+classic$/m);
            expect(layoutGuard(done.value)).toEqual({ ok: true, value: 'brief' });
            expect(set(done.value)).toEqual(set(before));
        }
    });
});

describe('the conversion', () => {
    it('classic to brief: heading renamed, property set, every action kept as it was', () => {
        const before = classicNote().replace('- [ ] Send the price list', '- [x] Send the price list');
        const done = remake(before, true, briefOf());
        expect(done.ok).toBe(true);
        if (!done.ok) return;
        expect(done.value).toContain('aio-layout: brief');
        expect(done.value).toContain('\n## Next steps\n');
        expect(done.value).not.toMatch(/^## Actions$/m);
        expect(layoutGuard(done.value)).toEqual({ ok: true, value: 'brief' });
        expect(set(done.value)).toEqual(set(before));
        expect(done.value).toContain('- Your move: Draft the training plan');
    });
    it('a heading with spaces after it converts like any other, and keeps one heading', () => {
        const before = classicNote().replace('\n## Actions\n', '\n## Actions  \n');
        const done = remake(before, true, briefOf());
        if (!done.ok) throw new Error(done.error);
        expect(done.plan.target).toBe('brief');
        expect(done.value.match(/^ *## Next steps *$/gm)).toHaveLength(1);
        expect(done.value).not.toMatch(/^ *## Actions *$/m);
        expect(set(done.value)).toEqual(set(before));
    });
    it('an untouched list is replaced by the new one under the renamed heading, in the same edit', () => {
        const before = classicNote();
        const plan = planLayout(before, 'brief');
        const content = briefOf();
        if (content.kind !== 'meeting' || content.layout !== 'brief') throw new Error('not a brief');
        const rendered = renderRemake({ ...content, actions: [{ text: 'Book the hall', owner: 'Anna' }] }, plan, { writeId: 'w2', myNames: ME });
        const span = before.slice(before.indexOf('## Actions'), before.indexOf(MINUTES_OPEN));
        const done = remadeNote(before, rendered, { layout: { plan, wanted: 'brief', brief: content.brief }, lean: true, untouched: span }, ME);
        if (!done.ok) throw new Error(done.error);
        expect(parseMeetingActions(done.value, ME, false).lines.map((l) => l.text)).toEqual(['Book the hall']);
        expect(done.value).not.toContain('Your move');
        expect(layoutGuard(done.value)).toEqual({ ok: true, value: 'brief' });
    });
    it('brief to classic: heading renamed back, property removed, every action kept', () => {
        const before = briefNote();
        const done = remake(before, false, classicOf());
        expect(done.ok).toBe(true);
        if (!done.ok) return;
        expect(done.value).not.toContain('aio-layout');
        expect(done.value).toMatch(/^## Actions$/m);
        expect(done.value).not.toContain('Your move');
        expect(layoutGuard(done.value)).toEqual({ ok: true, value: 'classic' });
        expect(set(done.value)).toEqual(set(before));
    });
    it('writes nothing when the note changed after the plan was made', () => {
        const before = classicNote();
        const plan = planLayout(before, 'brief');
        const moved = before.replace('## Actions', '## Our actions');
        const rendered = renderNoteBody(briefOf(), { writeId: 'w2', myNames: ME, actionsHeading: '## Actions' });
        const blocks = replaceOwnedBlocks(moved, rendered)!;
        expect(finishLayout(moved, blocks, plan, 'brief', ME, briefData())).toEqual({ ok: false, error: 'plaud-process-note-changed' });
    });
    it('writes nothing when a heading of the other layout appeared after the plan was made', () => {
        const before = classicNote();
        const plan = planLayout(before, 'brief');
        const now = `${before}\n## Next steps\n\n- [ ] My own list\n`;
        const blocks = replaceOwnedBlocks(now, renderNoteBody(briefOf(), { writeId: 'w2', myNames: ME, actionsHeading: '## Actions' }))!;
        expect(finishLayout(now, blocks, plan, 'brief', ME, briefData())).toEqual({ ok: false, error: 'plaud-process-note-changed' });
    });
    it('writes nothing when the actions read under the new heading are not the ones decided', () => {
        // A plan for a note with no actions, applied to one that has some: the anchor (no first action) does not hold
        const before = classicNote();
        const plan = planLayout(before, 'brief');
        const forged = plan.edit ? { ...plan, edit: { ...plan.edit, firstId: null } } : plan;
        const blocks = replaceOwnedBlocks(before, renderNoteBody(briefOf(), { writeId: 'w2', myNames: ME, actionsHeading: '## Actions' }))!;
        const lost = blocks.replace(/^- \[ \] Send the price list.*\n/m, '');
        expect(finishLayout(before, lost, forged, 'brief', ME, briefData()).ok).toBe(false);
    });
    it('writes nothing when the new heading would read other actions than the old one', () => {
        const before = classicNote();
        const plan = planLayout(before, 'brief');
        const blocks = replaceOwnedBlocks(before, renderNoteBody(briefOf(), { writeId: 'w2', myNames: ME, actionsHeading: '## Actions' }))!;
        // A line of the new heading above the section, inside the owned block: the renamed note would read its actions there
        const odd = blocks.replace('## Bottom line', '## Next steps');
        expect(finishLayout(before, odd, plan, 'brief', ME, briefData())).toEqual({ ok: false, error: 'plaud-process-note-changed' });
    });
    it('writes nothing when the first action under the heading is another one', () => {
        const before = classicNote();
        const plan = planLayout(before, 'brief');
        const lines = before.split('\n');
        const a = lines.findIndex((l) => l.includes('Draft the training plan'));
        const b = lines.findIndex((l) => l.includes('Send the price list'));
        const swapped = [...lines];
        [swapped[a], swapped[b]] = [lines[b], lines[a]];
        const now = swapped.join('\n');
        const blocks = replaceOwnedBlocks(now, renderNoteBody(briefOf(), { writeId: 'w2', myNames: ME, actionsHeading: '## Actions' }))!;
        expect(finishLayout(now, blocks, plan, 'brief', ME, briefData()).ok).toBe(false);
    });
});

describe('the guard at every write and send', () => {
    const lost = (): string => briefNote().replace('aio-layout: brief\n', '');
    it('reading never refuses; writing and sending do', () => {
        expect(parseMeetingActions(lost(), ME, false).lines.length).toBe(0);
        expect(actionsForWrite(lost(), ME, false)).toEqual({ ok: false, error: 'meeting-note-layout-unclear' });
        expect(actionsForWrite(briefNote(), ME, false).ok).toBe(true);
    });
    it('action edits and spelling fixes leave such a note alone', () => {
        expect(applyActionChanges(lost(), [], [], ME)).toEqual({ ok: false, error: 'meeting-note-layout-unclear' });
        // A rule that does change the action lines (gate C10): the intact note is corrected, the one without its property is not
        const rules = [{ from: 'Draft', to: 'Write' }];
        const fixed = correctActions(briefNote(), rules, new Set());
        expect(fixed?.text).toContain('Write the training plan');
        expect(fixed?.actions).toBeGreaterThan(0);
        expect(correctActions(lost(), rules, new Set())).toBeNull();
    });
});

describe('Repair', () => {
    it('puts the property back on a note that plainly is a brief note, and nothing else', () => {
        const note = briefNote();
        const lost = note.replace('aio-layout: brief\n', '');
        const repaired = repairLayout(lost)!;
        expect(repaired.split('\n').filter((l) => l !== 'aio-layout: brief')).toEqual(lost.split('\n'));
        expect(repaired.slice(0, repaired.indexOf('\n---\n'))).toContain('aio-layout: brief');
        expect(layoutGuard(repairLayout(lost)!)).toEqual({ ok: true, value: 'brief' });
    });
    it('does nothing when the note does not say so plainly', () => {
        const lost = briefNote().replace('aio-layout: brief\n', '');
        expect(repairLayout(briefNote())).toBeNull();
        expect(repairLayout(classicNote())).toBeNull();
        expect(repairLayout(`${lost}\n## Actions\n`)).toBeNull();
        expect(repairLayout(lost.replace('## Next steps', '## Steps'))).toBeNull();
        expect(repairLayout(briefNote().replace('aio-layout: brief', 'aio-layout: wide'))).toBeNull();
    });
    it('does nothing when two actions carry the same block id (gate C4)', () => {
        const lost = briefNote().replace('aio-layout: brief\n', '');
        const id = /\^aio-([a-z0-9]{6})/.exec(lost.slice(lost.indexOf('## Next steps')))![1];
        const twice = lost.replace(/(- \[ \] Send the price list.*?)\^aio-[a-z0-9]{6}/, `$1^aio-${id}`);
        expect(parseMeetingActions(withLayoutKey(twice, 'brief')!, [], false).duplicateIds.size).toBe(1);
        expect(repairLayout(twice)).toBeNull();
        expect(repairLayout(lost)).not.toBeNull();
    });
    it('the property helper adds or removes one line of the frontmatter only', () => {
        const note = classicNote();
        expect(withLayoutKey(withLayoutKey(note, 'brief')!, 'classic')).toBe(note);
        expect(withLayoutKey('no frontmatter', 'brief')).toBeNull();
    });
});

describe('the review of meeting actions', () => {
    const scanOf = async (text: string) => {
        const file = { path: 'Meetings/n.md', basename: 'n', stat: { ctime: 0 } };
        const plugin = {
            settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true }, meetingMyNames: ME },
            app: { vault: { getMarkdownFiles: () => [file], cachedRead: async () => text }, metadataCache: { getFileCache: () => ({ frontmatter: { 'aio-meeting-id': ID } }) } },
        };
        const [scanned] = await new MeetingActionsService(plugin as never).scan();
        return scanned;
    };
    it('offers the actions of a brief note to send, and none of a note whose layout is unclear', async () => {
        expect((await scanOf(briefNote())).parsed.lines.map((l) => l.text)).toEqual(['Draft the training plan', 'Send the price list']);
        const blocked = await scanOf(briefNote().replace('aio-layout: brief\n', ''));
        expect(blocked.parsed.lines).toEqual([]);
        expect(blocked.blocked).toBe('meeting-note-layout-unclear');
    });
});

describe('audit round 1: the property rewrite', () => {
    const fm = (lines: string[]): string => `---\n${lines.join('\n')}\n---\n# Body\n`;
    const props = (note: string): unknown => {
        const m = /^---\n([\s\S]*?)\n?---/.exec(note)!;
        return m[1];
    };
    it('removes a folded, literal or nested value whole, leaving every other property as it was', () => {
        for (const value of [['aio-layout: >-', '  brief'], ['aio-layout: |', '  brief'], ['aio-layout:', '  nested: brief'], ['"aio-layout": brief'], ["'aio-layout': brief"]]) {
            const note = fm(['title: Weekly', ...value, 'tags: [a]']);
            const out = withLayoutKey(note, 'classic');
            expect(out).toBe(fm(['title: Weekly', 'tags: [a]']));
            const brief = withLayoutKey(note, 'brief');
            expect(brief).toBe(fm(['title: Weekly', 'tags: [a]', 'aio-layout: brief']));
        }
    });
    it('a folded value after a title never becomes part of the title', () => {
        const out = withLayoutKey(fm(['title: Weekly', 'aio-layout: >-', '  brief']), 'brief')!;
        expect(props(out)).toBe('title: Weekly\naio-layout: brief');
    });
    it('works on empty frontmatter, and refuses frontmatter that does not read', () => {
        expect(withLayoutKey('---\n---\n# Body\n', 'brief')).toBe('---\naio-layout: brief\n---\n# Body\n');
        expect(withLayoutKey('---\naio-layout: brief\n---\n# Body\n', 'classic')).toBe('---\n---\n# Body\n');
        expect(withLayoutKey(fm(['title: [unclosed']), 'brief')).toBeNull();
        expect(withLayoutKey(fm(['- a list']), 'brief')).toBeNull();
        // The property in a form the line edit does not see (an explicit key) is refused, never left standing
        expect(withLayoutKey(fm(['? aio-layout', ': brief']), 'classic')).toBeNull();
        // A blank line inside the value goes with it; the next property stays whole
        expect(withLayoutKey(fm(['title: Weekly', 'aio-layout: >-', '', '  brief', 'x: |', '  y']), 'classic')).toBe(fm(['title: Weekly', 'x: |', '  y']));
    });
});

describe('audit round 1: spelling and the review', () => {
    const lost = (): string => briefNote().replace('aio-layout: brief\n', '');
    it('the note text is not corrected while its layout is unclear', () => {
        expect(correctNoteText(lost(), [{ from: 'plan', to: 'plan' }] as never, new Set())).toEqual({ ok: false, error: 'meeting-note-layout-unclear' });
        expect(correctNoteText(briefNote().replace('aio-layout: brief', 'aio-layout: [x'), [{ from: 'plan', to: 'plan' }] as never, new Set())).toEqual({ ok: false, error: 'meeting-note-layout-unclear' });
    });
    it('a note whose actions cannot be read is reported as blocked, with its reason, not as one without actions', async () => {
        const file = { path: 'Meetings/n.md', basename: 'n', stat: { ctime: 0 } };
        const plugin = {
            settings: { ...DEFAULT_SETTINGS, featureFlags: { 'plaud-import': true }, meetingMyNames: ME },
            app: { vault: { getMarkdownFiles: () => [file], cachedRead: async () => lost() }, metadataCache: { getFileCache: () => ({ frontmatter: { 'aio-meeting-id': ID } }) } },
        };
        const [scanned] = await new MeetingActionsService(plugin as never).scan();
        expect(scanned.blocked).toBe('meeting-note-layout-unclear');
        const model = await buildReviewModel([scanned], emptyLedger(), []);
        expect(model.meetings).toHaveLength(1);
        expect(model.meetings[0]).toMatchObject({ blocked: 'meeting-note-layout-unclear', rows: [], pending: 0 });
        const fine = await buildReviewModel([{ ...scanned, blocked: undefined, parsed: parseMeetingActions(briefNote(), ME, false) }], emptyLedger(), []);
        expect(fine.meetings[0].blocked).toBeUndefined();
    });
});

describe('audit round 2: the property rewrite', () => {
    it('removes a long value in one pass', () => {
        // Blank lines between the value's lines: the old edit looked ahead from every one of them
        const noteOf = (n: number): string => {
            const value = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? '  brief' : ''));
            return `---\ntitle: x\naio-layout: |\n${[...value, '', ''].join('\n')}\nother: y\n---\n# Body\n`;
        };
        // The blank lines after the value's last line stay
        const without = '---\ntitle: x\n\n\n\nother: y\n---\n# Body\n';
        // The work counted, not timed: twice the lines take about twice the looks at a line. Looking ahead from every line would take four times as many.
        const looks = (n: number): number => {
            const note = noteOf(n);
            const test = vi.spyOn(RegExp.prototype, 'test');
            const trim = vi.spyOn(String.prototype, 'trim');
            try {
                const out = withLayoutKey(note, 'classic');
                const count = test.mock.calls.length + trim.mock.calls.length;
                if (out !== without) throw new Error('the property was not removed as it should be');
                return count;
            } finally { test.mockRestore(); trim.mockRestore(); }
        };
        const small = looks(500);
        expect(small).toBeGreaterThanOrEqual(500);
        expect(looks(1_000) / small).toBeLessThan(2.5);
    });
    it('refuses, never throws on, aliases that make a value refer to itself', () => {
        const note = '---\nloop: &a\n  self: *a\naio-layout: classic\n---\n# Body\n';
        expect(() => withLayoutKey(note, 'brief')).not.toThrow();
        expect(withLayoutKey(note, 'brief')).toBeNull();
    });
});
