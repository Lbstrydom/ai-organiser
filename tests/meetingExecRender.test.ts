/**
 * The brief layout rendered (plan meeting-note-exec-layout, phase 4): the fixed vocabulary and order, no times at the top, the
 * first write with its property and marker, and "Your move" made from the action lines at the write.
 */
import { describe, expect, it } from 'vitest';
import { codeOnlyBrief, isExecBrief, type BriefInput, type ExecBriefV1, type Row } from '../src/services/meetingPipeline/execBrief';
import { lintBrief, renderBriefBody } from '../src/services/meetingPipeline/execBriefRender';
import { finalizeBrief, yourMove } from '../src/services/meetingPipeline/execBriefFinish';
import { layoutGuard, layoutOf, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { lintMeetingNote, renderNoteBody, type BriefMeetingContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';
import { finishLayout, planLayout } from '../src/services/meetingPipeline/remakeActions';

const ID = 'meet-1';
/** finalizeBrief's note, for a Bottom line it accepts */
const fz = (note: string, names: readonly string[], b: unknown = brief()): string => { const r = finalizeBrief(note, b, names); if (!r.ok) throw new Error(r.error); return r.value; };
const rows: Row[] = [
    { id: 'D1', kind: 'decision', text: 'Ship the pilot in March', at: '04:10', agenda: 1 },
    { id: 'Q1', kind: 'question', text: 'Who signs off the budget', at: '09:30', agenda: 2 },
    { id: 'N1', kind: 'inform-point', text: 'The plant runs at 18 MW', at: '12:00' },
    { id: 'S1', kind: 'small', text: 'Book the room', owner: 'Ben', at: '20:00' },
];
const input: BriefInput = { rows, later: [], agenda: ['Pilot', 'Budget'], header: { attendees: ['Louis', 'Anna'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Louis'] };
const brief = (): ExecBriefV1 => { const b = codeOnlyBrief(input); if (!b.ok) throw new Error(b.error); return b.value; };
const content = (actions = [{ text: 'Draft the training plan', owner: 'Louis', due: '2026-12-19' }, { text: 'Send the price list', owner: 'Anna' }]): BriefMeetingContent =>
    ({ kind: 'meeting', layout: 'brief', brief: brief(), actions });
const fresh = `---\naio-meeting-id: ${ID}\n---\n# Meeting\n\nSome words of mine.\n`;

const written = (c: BriefMeetingContent = content(), note = fresh): string => {
    const plan = planWrite(note, { meetingId: ID, kind: 'meeting' }, c, { writeId: 'w1', myNames: ['Louis'] });
    if (plan.kind !== 'write') throw new Error(JSON.stringify(plan));
    return plan.text;
};

describe('the brief body', () => {
    it('has only the fixed headings, in the fixed order, each with something under it', () => {
        const body = renderBriefBody(content(), { writeId: 'w1', myNames: ['Louis'] });
        const headings = body.split('\n').filter((l) => l.startsWith('## '));
        // Without the model's picks a point is not Worth knowing: it stands in the detail, under Also discussed
        expect(headings).toEqual(['## Bottom line', '## Decided', '## Still open', '## Next steps', '## Agenda', '## Detailed minutes']);
        expect(body).toContain('### Also discussed\n- The plant runs at 18 MW (12:00)');
        expect(lintBrief(body)).toEqual([]);
        expect(lintMeetingNote(body, '## Next steps')).toEqual([]);
    });
    it('keeps times out of the top sections and in the detailed minutes', () => {
        const body = renderBriefBody(content(), { writeId: 'w1', myNames: ['Louis'] });
        const top = body.slice(0, body.indexOf('## Detailed minutes'));
        expect(top).not.toMatch(/\(\d{1,2}:\d{2}\)/);
        expect(body.slice(body.indexOf('## Detailed minutes'))).toContain('(20:00)');
        expect(body).toContain('- Agenda: 1 of 2 covered · Still to cover: Budget'.slice(2));
    });
    it('the self-check finds an empty section, a heading out of order and a time at the top', () => {
        expect(lintBrief('## Decided\n\n## Bottom line\n\n- x (01:00)\n').map((p) => p.code)).toEqual(['empty-section', 'order', 'time-at-top']);
        expect(lintBrief('## Bottom line\n\n- a\n- b\n- c\n- d\n').map((p) => p.code)).toEqual(['bottom-bullets']);
        expect(lintBrief('## At a glance\n\n- a\n').map((p) => p.code)).toEqual(['heading', 'missing-bottom']);
    });
    it('refuses a brief without its Bottom line: an empty note, actions only, or an empty stored Bottom line', () => {
        expect(lintBrief('').map((p) => p.code)).toEqual(['missing-bottom']);
        expect(lintBrief('## Next steps\n\n- [ ] Send the report\n').map((p) => p.code)).toEqual(['missing-bottom']);
        const empty: BriefMeetingContent = { ...content(), brief: { ...brief(), bottom: [] } };
        expect(lintBrief(renderBriefBody(empty, { writeId: 'w1', myNames: ['Louis'] })).map((p) => p.code)).toContain('missing-bottom');
        expect(planWrite(fresh, { meetingId: ID, kind: 'meeting' }, empty, { writeId: 'w1', myNames: ['Louis'] })).toEqual({ kind: 'refuse', code: 'plaud-process-render-invalid' });
        // Optional sections may be left out
        expect(lintBrief('## Bottom line\n\n- a\n\n## Next steps\n\n- [ ] b\n')).toEqual([]);
    });
});

describe('the first write of a brief note', () => {
    it('writes the property, the brief marker and Next steps, and the note reads as brief', () => {
        const note = written();
        expect(note).toMatch(/^---\n[\s\S]*aio-layout: brief\n[\s\S]*---\n/);
        expect(note).toContain('<!-- aio:meeting-glance layout=brief write=w1 -->');
        expect(layoutOf(note)).toBe('brief');
        expect(layoutGuard(note)).toEqual({ ok: true, value: 'brief' });
        expect(parseMeetingActions(note, ['Louis'], false).lines.map((l) => l.text)).toEqual(['Draft the training plan', 'Send the price list']);
    });
    it('puts the reader\'s move in the Bottom line', () => {
        const note = written();
        expect(note).toContain('## Bottom line\n\n- 1 decided · 1 still open\n- Your move: Draft the training plan\n');
    });
    it('refuses a note that has a Next steps heading of the person\'s own', () => {
        const plan = planWrite(`${fresh}\n## Next steps\n\n- mine\n`, { meetingId: ID, kind: 'meeting' }, content(), { writeId: 'w1', myNames: ['Louis'] });
        expect(plan).toEqual({ kind: 'refuse', code: 'plaud-process-note-changed' });
    });
    it('a classic render is unchanged by the brief layout existing', () => {
        const classic = renderNoteBody({ kind: 'meeting', glance: { keyFacts: [], options: [], nextSteps: [] }, actions: [], minutes: 'm' }, { writeId: 'w1', myNames: [] });
        expect(classic).toContain('<!-- aio:meeting-glance write=w1 -->');
        expect(classic).toContain('## Actions');
        expect(classic).not.toContain('layout=brief');
    });
});

describe('Your move', () => {
    it('counts several actions and names the first due day; ticked ones are done', () => {
        const note = written(content([
            { text: 'One', owner: 'Louis', due: '2026-12-22' }, { text: 'Two', owner: 'Louis', due: '2026-12-19' }, { text: 'Three', owner: 'Anna' },
        ]));
        expect(yourMove(note, ['Louis'])).toBe('- Your move: 2 actions, the first due 19 Dec');
        const ticked = note.replace('- [ ] One', '- [x] One');
        expect(yourMove(ticked, ['Louis'])).toBe('- Your move: Two');
        expect(fz(ticked, ['Louis'])).toContain('- Your move: Two\n');
        expect(fz(ticked, ['Louis']).match(/Your move/g)).toHaveLength(1);
    });
    it('never changes a fenced example, and refuses a brief block that is not whole or has no Bottom line of its own', () => {
        const note = written();
        const fence = '\`\`\`md\n## Bottom line\n\n- Your move: example\n\`\`\`';
        // The only Bottom line is inside a fenced example: refused, nothing written
        const fencedOnly = note.replace(/## Bottom line\n\n[\s\S]*?\n(?=<!-- \/aio:meeting-glance)/, `${fence}\n`);
        expect(finalizeBrief(fencedOnly, brief(), ['Louis'])).toEqual({ ok: false, error: 'plaud-process-render-invalid' });
        // A fenced example before the real one: the example stays as written, the real one gets the move
        const both = note.replace('## Bottom line', `${fence}\n\n## Bottom line`);
        const real = both.lastIndexOf('- Your move: ');
        const without = both.slice(0, real) + both.slice(both.indexOf('\n', real) + 1);
        const done = fz(without, ['Louis']);
        expect(done).toContain(fence);
        expect(done).toContain('- Your move: Draft the training plan\n');
        // No closing marker: refused
        const open = note.replace('<!-- /aio:meeting-glance -->', '');
        expect(finalizeBrief(open, brief(), ['Louis'])).toEqual({ ok: false, error: 'plaud-process-render-invalid' });
    });
    it('is left out when the reader owns nothing, and never touches a classic note', () => {
        const note = written(content([{ text: 'Three', owner: 'Anna' }]));
        expect(note).not.toContain('Your move');
        const classic = `---\naio-meeting-id: x\n---\n<!-- aio:meeting-glance write=w -->\n## Bottom line\n\n- a\n<!-- /aio:meeting-glance -->\n\n## Actions\n\n### Louis\n- [ ] Mine ^aio-aaaaaa\n`;
        expect(fz(classic, ['Louis'], null)).toBe(classic);
    });
});

describe('round 4: the write renders the whole Bottom line from the brief', () => {
    const ownOf = (b: ExecBriefV1): string[] => b.bottom.map((x) => `- ${x.text}`);
    /** The Bottom line section of a note: its heading up to the next heading or the glance block's end */
    const bottomOf = (note: string): string[] => {
        const lines = note.split('\n');
        const at = lines.indexOf('## Bottom line');
        const end = lines.findIndex((l, i) => i > at && (/^#{1,6} /.test(l) || l === '<!-- /aio:meeting-glance -->'));
        return lines.slice(at + 1, end);
    };
    const own = '- 1 decided · 1 still open\n';
    it('lint and the validator refuse three bullets of its own', () => {
        expect(lintBrief('## Bottom line\n\n- a\n- b\n- c\n').map((p) => p.code)).toEqual(['bottom-bullets']);
        expect(lintBrief('## Bottom line\n\n- one\n\n- two\n- three\n').map((p) => p.code)).toEqual(['bottom-bullets']);
        expect(lintBrief('## Bottom line\n\n- a\n- b\n- Your move: c\n')).toEqual([]);
        const three = [{ text: 'a', ids: [], by: 'code' as const }, { text: 'b', ids: [], by: 'code' as const }, { text: 'c', ids: [], by: 'code' as const }];
        expect(isExecBrief({ ...brief(), bottom: three })).toBe(false);
        const many: BriefMeetingContent = { ...content(), brief: { ...brief(), bottom: three } };
        expect(planWrite(fresh, { meetingId: ID, kind: 'meeting' }, many, { writeId: 'w1', myNames: ['Louis'] })).toEqual({ kind: 'refuse', code: 'plaud-process-render-invalid' });
    });
    it('a fence, an HTML comment or blank lines between bullets: exactly the brief\'s bullets and Your move', () => {
        const note = written();
        const expected = ['', ...ownOf(brief()), '- Your move: Draft the training plan', ''];
        for (const odd of [
            `- one\n\`\`\`\n- two\n\`\`\`\n- three\n`,
            `- one\n\`\`\`\n## not a heading\n- two\n\`\`\`\n- three\n`,
            '- one\n<!-- a comment -->\n- two\n- three\n',
            '- one\n\n\n- two\n\n- three\n\n',
        ]) {
            const done = fz(note.replace(own, odd), ['Louis']);
            expect(bottomOf(done)).toEqual(expected);
            expect(lintBrief(done)).toEqual([]);
        }
        // The same section as the fresh write's: the render of the brief and the move, byte for byte
        expect(fz(note.replace(own, '- one\n<!-- c -->\n- two\n'), ['Louis'])).toBe(note);
    });
    it('a hand-added third bullet inside the owned block is replaced, not kept', () => {
        const two: BriefMeetingContent = { ...content(), brief: { ...brief(), bottom: [{ text: 'one', ids: ['D1'], by: 'model' }, { text: 'two', ids: ['Q1'], by: 'model' }] } };
        expect(isExecBrief(two.brief)).toBe(true);
        const note = written(two);
        const hand = note.replace('- two\n', '- two\n\n- three by hand\n');
        const done = fz(hand, ['Louis'], two.brief);
        expect(done).toBe(note);
        expect(done).not.toContain('three by hand');
        // The remake too, from the brief it writes
        const plan = planLayout(hand, true);
        expect(finishLayout(hand, hand, plan, true, ['Louis'], two.brief)).toEqual({ ok: true, value: note });
    });
    it('keeps every line ending outside the rebuilt section, in a note of mixed endings (gate C1)', () => {
        const note = written();
        // CRLF everywhere (a sync client), then LF lines the person added at the end
        const mixed = `${note.replace(/\n/g, '\r\n')}My own line\nAnother\n`;
        const done = fz(mixed.replace('- 1 decided · 1 still open\r\n', '- stale\r\n'), ['Louis']);
        expect(done).toBe(mixed);
        expect(done.endsWith('\r\nMy own line\nAnother\n')).toBe(true);
    });
    it('no brief, or an invalid one: refused, nothing written', () => {
        const note = written();
        expect(finalizeBrief(note, undefined, ['Louis'])).toEqual({ ok: false, error: 'plaud-process-render-invalid' });
        expect(finalizeBrief(note, { ...brief(), bottom: [] }, ['Louis'])).toEqual({ ok: false, error: 'plaud-process-render-invalid' });
        const plan = planLayout(note, true);
        expect(finishLayout(note, note, plan, true, ['Louis'])).toEqual({ ok: false, error: 'plaud-process-render-invalid' });
    });
});

describe('the read-only consumers of a brief note (plan phase 6)', () => {
    it('team copy and the review button read its actions under Next steps; a note without the property shows none', async () => {
        const { buildTeamCopy } = await import('../src/services/meetingPipeline/teamCopy');
        const { reviewButtonLine } = await import('../src/ui/meetingActionsButton');
        const note = written();
        const copy = buildTeamCopy(note, ['Louis'], false);
        expect(copy.count).toBe(2);
        expect(copy.plain).toBe('Louis\n- Draft the training plan (due 19 Dec)\n\nAnna\n- Send the price list');
        expect(copy.plain).not.toMatch(/aio-|Your move|Bottom line/);
        // The button needs a real meeting note: a meeting id
        const real = note.replace(`aio-meeting-id: ${ID}`, 'aio-meeting-id: 00000000-0000-4000-8000-000000000001');
        expect(reviewButtonLine(real)).toBe(real.split('\n').indexOf('## Next steps') + 1);
        const lost = real.replace('aio-layout: brief\n', '');
        expect(buildTeamCopy(lost, ['Louis'], false).count).toBe(0);
        expect(reviewButtonLine(lost)).toBeNull();
    });
});
