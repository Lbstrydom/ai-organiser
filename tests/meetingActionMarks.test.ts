// @vitest-environment happy-dom
/** The states at the end of a meeting note's action lines: the rules, the words, and both ways of showing a note. */
import { describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField } from 'obsidian';
import { en } from '../src/i18n/en';
import { noteMarks, type NoteMarks } from '../src/services/meetingPipeline/actionMarks';
import { actionFingerprint, lineKey, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { appendRevision, emptyLedger, type MeetingActionsLedger, type Revision } from '../src/services/meetingPipeline/meetingActionsLedger';
import type { ScannedMeeting } from '../src/services/meetingPipeline/reviewModel';
import { meetingActionsButtonExtension, meetingActionsButtonPostProcessor, type ActionsButtonDeps } from '../src/ui/meetingActionsButton';
import { ActionMarks } from '../src/ui/meetingActionMarks';
import { lineBlockId, markWords } from '../src/ui/meetingActionMarkView';
import { flush } from './helpers/testUtils';

const MEETING = '11111111-2222-4333-8444-555555555555';
const FM = `---\naio-meeting-id: ${MEETING}\naio-note-type: meeting\naio-actions: reviewed\n---\n`;
const NOTE = `${FM}\n## Actions\n\n### Owen\n- [ ] Call the bank ^aio-aaaaaa\n- [ ] Book the hall ^aio-bbbbbb\n`;
const scanned = (text = NOTE): ScannedMeeting => ({ notePath: 'M.md', title: 'M', recorded: '2027-01-02', meetingId: MEETING, voice: false, parsed: parseMeetingActions(text, ['Owen'], false), actionsStatus: 'reviewed' });

async function ledgerWith(states: Array<[string, Partial<Revision>]>): Promise<MeetingActionsLedger> {
    let ledger = emptyLedger();
    for (const line of scanned().parsed.lines) {
        const wanted = states.find(([id]) => id === line.blockId)?.[1];
        if (!wanted) continue;
        const kind = wanted.kind ?? 'next_action';
        ledger = appendRevision(ledger, lineKey(MEETING, line.blockId!), { fingerprint: await actionFingerprint(line, kind, false), text: line.text, decision: 'send', state: 'sent', kind, at: '2027-01-02T00:00:00.000Z', ...wanted }, ledger.lastSeq + 1);
    }
    return ledger;
}
const of = async (ledger: MeetingActionsLedger, certain = true, text = NOTE): Promise<[boolean, Record<string, string>]> => {
    const m = await noteMarks(text, scanned(text), ledger, [], () => false, certain);
    return [m.reviewed, Object.fromEntries([...m.lines].map(([k, v]) => [k, v.state]))];
};

describe('where an action stands', () => {
    it('tells finished decisions apart', async () => {
        for (const [wanted, shown] of [
            [{ state: 'sent' }, 'sent'], [{ state: 'sent', kind: 'waiting_for' }, 'waiting'],
            [{ state: 'dismissed', decision: 'dismiss' }, 'dismissed'], [{ state: 'not-mine', decision: 'not-mine' }, 'not-mine'],
        ] as const) {
            expect(await of(await ledgerWith([['aio-aaaaaa', wanted]]))).toEqual([false, { 'aio-aaaaaa': shown }]);
            expect(await of(await ledgerWith([['aio-aaaaaa', wanted], ['aio-bbbbbb', wanted]]))).toEqual([true, { 'aio-aaaaaa': shown, 'aio-bbbbbb': shown }]);
        }
    });
    it('never says a queued, failed or edited action is in Google Tasks', async () => {
        const queued = await ledgerWith([['aio-aaaaaa', { state: 'queued', exportId: 'e1' }]]);
        expect((await of(queued))[1]).toEqual({ 'aio-aaaaaa': 'queued' });
        const failed = await ledgerWith([['aio-aaaaaa', { state: 'failed', exportId: 'e1' }]]);
        expect(await of(failed)).toEqual([false, { 'aio-aaaaaa': 'failed' }]);
        const sent = await ledgerWith([['aio-aaaaaa', { state: 'sent' }]]);
        expect(await of(sent, true, NOTE.replace('Call the bank', 'Call the broker'))).toEqual([false, { 'aio-aaaaaa': 'changed' }]);
    });
    it('where not every decision is known, says only what was finished', async () => {
        const queued = await ledgerWith([['aio-aaaaaa', { state: 'queued', exportId: 'e1' }], ['aio-bbbbbb', { state: 'sent' }]]);
        expect((await of(queued, false))[1]).toEqual({ 'aio-bbbbbb': 'sent' });
        expect(await of(emptyLedger(), false)).toEqual([true, {}]);
    });
});

const words = markWords(en);
const MARKS: NoteMarks = { reviewed: true, lines: new Map([['aio-aaaaaa', { line: '- [ ] Call the bank ^aio-aaaaaa', state: 'sent' as const }]]) };
function deps(marks: NoteMarks | null = MARKS) {
    const changed = vi.fn();
    const cache = new ActionMarks({ load: async () => marks, changed, shown: () => new Set(['M.md']) });
    const d: ActionsButtonDeps = { active: () => true, label: () => 'Review actions', open: vi.fn(), marks: { cache, words: () => words } };
    return { d, cache, changed };
}
const button = (el: ParentNode): HTMLButtonElement => el.querySelector<HTMLButtonElement>('.ai-organiser-meeting-review-button')!;
const texts = (el: ParentNode): string[] => Array.from(el.querySelectorAll('.ai-organiser-action-mark'), (e) => e.textContent!);

describe('the note in Reading view', () => {
    it('puts the state after its own line and calls a finished note reviewed', async () => {
        const { d } = deps();
        const el = document.createElement('div');
        el.innerHTML = '<h2>Actions</h2><ul><li class="task-list-item" data-line="3">Call the bank<ul><li>detail</li></ul></li><li class="task-list-item" data-line="4">Book the hall</li></ul>';
        const lineStart = NOTE.split('\n').findIndex((l) => l === '- [ ] Call the bank ^aio-aaaaaa') - 3;
        await meetingActionsButtonPostProcessor(d)(el, { sourcePath: 'M.md', getSectionInfo: () => ({ text: NOTE, lineStart, lineEnd: lineStart + 6 }) } as never);
        expect(texts(el)).toEqual(['In Google Tasks']);
        expect(el.querySelector('li')!.childNodes[1]).toBe(el.querySelector('.ai-organiser-action-mark'));
    });
    it('puts the state on the action\'s own line in a loose or continued list', async () => {
        const lineStart = NOTE.split('\n').findIndex((l) => l === '- [ ] Call the bank ^aio-aaaaaa') - 3;
        for (const [html, before] of [['<p>Call the bank</p><p>more</p>', 'Call the bank'], ['Call the bank<br>more', 'Call the bank']]) {
            const { d } = deps();
            const el = document.createElement('div');
            el.innerHTML = `<ul><li class="task-list-item" data-line="3">${html}</li></ul>`;
            await meetingActionsButtonPostProcessor(d)(el, { sourcePath: 'M.md', getSectionInfo: () => ({ text: NOTE, lineStart, lineEnd: lineStart + 6 }) } as never);
            const span = el.querySelector('.ai-organiser-action-mark')!;
            expect(span.previousSibling!.textContent).toBe(before);
        }
    });
    it('leaves the note\'s marks alone when only a section of it is embedded', async () => {
        const { d, cache } = deps();
        const load = vi.spyOn(cache, 'load');
        const el = document.createElement('div');
        el.innerHTML = '<ul><li class="task-list-item" data-line="0">Call the bank</li></ul>';
        await meetingActionsButtonPostProcessor(d)(el, { sourcePath: 'M.md', getSectionInfo: () => ({ text: '- [ ] Call the bank ^aio-aaaaaa', lineStart: 0, lineEnd: 0 }) } as never);
        expect(load).not.toHaveBeenCalled();
    });
    it('keeps the button as a job to do while something waits', async () => {
        for (const [marks, label] of [[MARKS, 'Reviewed'], [{ reviewed: false, lines: new Map() }, 'Review actions'], [null, 'Review actions']] as const) {
            const { d } = deps(marks);
            const el = document.createElement('div');
            el.innerHTML = '<h2>Actions</h2>';
            const at = NOTE.split('\n').indexOf('## Actions');
            await meetingActionsButtonPostProcessor(d)(el, { sourcePath: 'M.md', getSectionInfo: () => ({ text: NOTE, lineStart: at, lineEnd: at }) } as never);
            expect(button(el).textContent).toBe(label);
            button(el).click();
            expect(d.open).toHaveBeenCalledWith('M.md');
        }
    });
});

describe('the note in Live Preview', () => {
    const editor = (d: ActionsButtonDeps): EditorView => new EditorView({
        parent: document.body,
        state: EditorState.create({ doc: NOTE, extensions: [
            (editorInfoField as any).init(() => ({ file: { path: 'M.md' } })), (editorLivePreviewField as any).init(() => true), meetingActionsButtonExtension(d),
        ] }),
    });
    it('draws the same once it is known, without touching the text, and drops a mark when its line is edited', async () => {
        const made = deps();
        const v = editor(made.d);
        expect(texts(v.dom)).toEqual([]);
        await flush();
        expect(made.changed).toHaveBeenCalled();
        // What refreshActionButtons sends: any change makes the editor look again
        v.dispatch({ changes: { from: v.state.doc.length, insert: '\n' } });
        await flush();
        v.dispatch({ changes: { from: v.state.doc.length, insert: '\n' } });
        expect(texts(v.dom)).toEqual(['In Google Tasks']);
        expect(button(v.dom).textContent).toBe('Reviewed');
        // Words added in front keep the old words inside them: still not the line that was sent
        const at = v.state.doc.toString().indexOf('Call the bank');
        v.dispatch({ changes: { from: at, insert: 'Do not ' } });
        expect(texts(v.dom)).toEqual([]);
        v.destroy();
    });
});

it('asks again for a note that had nothing to show', async () => {
    let answer: NoteMarks | null = null;
    const changed = vi.fn();
    const cache = new ActionMarks({ load: async () => answer, changed, shown: () => new Set() });
    await cache.load('M.md', NOTE);
    answer = MARKS;
    cache.retry('M.md');
    await flush();
    expect(cache.get('M.md', NOTE)).toBe(MARKS);
    expect(changed).toHaveBeenCalledTimes(1);
});

it('reads the block id at the end of a line', () => {
    expect(lineBlockId('- [ ] a ^aio-aaaaaa')).toBe('aio-aaaaaa');
    expect(lineBlockId('^aio-aaaaaa in the middle')).toBeNull();
});
