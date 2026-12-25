// @vitest-environment happy-dom
/** The minor review items of the brief layout (PR 251 and 252): each rule at the seam that holds it. */
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Every toggle of a drawn settings section, by its name */
const drawn = vi.hoisted(() => ({ toggles: new Map<string, (v: boolean) => Promise<void> | void>() }));
vi.mock('obsidian', async (orig) => {
    /** A control that takes any builder call; a toggle keeps its handler under the setting's name */
    const control = (name: () => string, toggle: boolean): unknown => {
        const c: unknown = new Proxy({}, { get: (_t, k) => (k === 'onChange' ? (f: (v: boolean) => void) => { if (toggle) drawn.toggles.set(name(), f); return c; } : k === 'inputEl' || k === 'buttonEl' || k === 'selectEl' ? document.createElement('input') : () => c) });
        return c;
    };
    class Setting {
        name = '';
        settingEl: HTMLElement;
        constructor(el: HTMLElement) { this.settingEl = el.createDiv(); }
        setName(n: string): this { this.name = n; return this; }
        setDesc(): this { return this; }
        setHeading(): this { return this; }
        addToggle(cb: (t: unknown) => void): this { cb(control(() => this.name, true)); return this; }
        addText(cb: (t: unknown) => void): this { cb(control(() => this.name, false)); return this; }
        addTextArea(cb: (t: unknown) => void): this { cb(control(() => this.name, false)); return this; }
        addDropdown(cb: (t: unknown) => void): this { cb(control(() => this.name, true)); return this; }
        addButton(cb: (t: unknown) => void): this { cb(control(() => this.name, false)); return this; }
        addExtraButton(cb: (t: unknown) => void): this { cb(control(() => this.name, false)); return this; }
    }
    return { ...(await orig<object>()), Setting };
});

import { err, ok } from '../src/core/result';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { WORTH_KNOWING_MAX, buildBrief, codeOnlyBrief, isExecBrief, type BriefInput, type ExecBriefV1, type Line, type Row } from '../src/services/meetingPipeline/execBrief';
import { finalizeBrief, isExecBriefStore, refreshYourMove, withStoredBrief } from '../src/services/meetingPipeline/execBriefFinish';
import { lintBrief } from '../src/services/meetingPipeline/execBriefRender';
import { generateBrief, type GenerateMeetingPorts, type LlmReply } from '../src/services/meetingPipeline/generateMeetingContent';
import { actionsForWrite, layoutGuard, repairLayout } from '../src/services/meetingPipeline/meetingActions';
import { planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';
import { isNoteContent } from '../src/services/meetingPipeline/processingRuntime';
import { planLayout } from '../src/services/meetingPipeline/remakeActions';
import type { Result } from '../src/core/result';
import { renderMeetingNoteLayout } from '../src/ui/settings/meetingNoteLayoutSetting';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { minutesSection } from './trials/legacyMinutes';

const ME = ['Louis'];
const ROWS: Row[] = [
    { id: 'D1', kind: 'decision', text: 'Ship the pilot in March', at: '04:10' },
    { id: 'Q1', kind: 'question', text: 'Who signs the supplier contract', at: '09:30' },
    { id: 'N1', kind: 'inform-point', text: 'The plant runs well', at: '12:00' },
];
const input = (over: Partial<BriefInput> = {}): BriefInput => ({ rows: ROWS, later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: ME, ...over });
const briefOf = (over: Partial<BriefInput> = {}): ExecBriefV1 => { const b = codeOnlyBrief(input(over)); if (!b.ok) throw new Error(b.error); return b.value; };
const noteOf = (brief: ExecBriefV1): string => {
    const plan = planWrite('---\naio-meeting-id: meet-1\n---\n# Meeting\n', { meetingId: 'meet-1', kind: 'meeting' }, { kind: 'meeting', layout: 'brief', brief, actions: [{ text: 'Draft the plan', owner: 'Louis' }] }, { writeId: 'w1', myNames: ME });
    if (plan.kind !== 'write') throw new Error(JSON.stringify(plan));
    return plan.text;
};

describe('a time that is no clock time (251 C1)', () => {
    it('is left out of the line, so the brief code makes alone never fails on it', () => {
        const rows = ROWS.map((r) => ({ ...r, at: 'around noon', agenda: 1 }));
        const made = codeOnlyBrief(input({ rows, agenda: ['Pilot'] }));
        expect(made.ok).toBe(true);
        expect(JSON.stringify(made)).not.toContain('around noon');
        expect(briefOf().sections.decided[0].at).toBe('04:10');
    });
});

describe('where a section ends (251 C2)', () => {
    it('an ordinary comment does not hide the bullets after it from the check', () => {
        expect(lintBrief('## Bottom line\n\n- a\n<!-- a remark -->\n- b\n- c\n').map((p) => p.code)).toEqual(['bottom-bullets']);
    });
    it('a smaller heading the person put in the Bottom line is their edit: left byte for byte', () => {
        const brief = briefOf();
        const note = noteOf(brief).replace(/^(- Your move: .*)$/m, '$1\n\n### My remark');
        expect(refreshYourMove(note, withStoredBrief(null, 'meet-1', 'w1', brief), ['Nobody'])).toEqual({ text: note, kept: 'edited' });
    });
});

describe('a time in the reader\'s own action (251 C3)', () => {
    it('does not fail the check in "Your move", and a moment behind a bullet of the brief still does', () => {
        const brief: ExecBriefV1 = { ...briefOf(), bottom: [{ text: 'a', ids: ['D1'], by: 'model' }] };
        expect(lintBrief('## Bottom line\n\n- a\n- Your move: Call the vendor (14:30)\n', brief)).toEqual([]);
        expect(lintBrief('## Bottom line\n\n- a (14:30)\n- Your move: Call the vendor\n', brief).map((p) => p.code)).toEqual(['time-at-top']);
    });
});

describe('the brief call (251 C4)', () => {
    const run = (reply: Result<LlmReply>, over: Partial<GenerateMeetingPorts> = {}): ReturnType<typeof generateBrief> => generateBrief(input(), [{ at: 250, text: 'We ship in March' }], {
        callLlm: async () => reply, minutes: async () => err('unused'), spokenTasks: () => [], language: 'English', inputBudgetChars: 50_000, log: () => undefined, layout: 'brief', ...over,
    }, new AbortController().signal);
    const byCode = (r: Awaited<ReturnType<typeof generateBrief>>): boolean => r.ok && r.value.brief.bottom[0].by === 'code';
    it('a failed call is an error with its own code, as in the classic layout', async () => {
        for (const code of ['plaud-process-generate-failed', 'plaud-process-consent-stale', 'plaud-process-consent-needed']) expect(await run(err(code))).toEqual({ ok: false, error: code });
    });
    it('an answer that cannot be used leaves the brief code makes alone', async () => {
        expect(byCode(await run(ok({ text: 'no json', truncated: false })))).toBe(true);
        expect(byCode(await run(ok({ text: '{"bullets":[', truncated: true })))).toBe(true);
    });
    it('on the last try a failed call ends in that brief too, but a code that asks the person something never does', async () => {
        expect(byCode(await run(err('plaud-process-generate-failed'), { briefLastTry: true }))).toBe(true);
        expect(await run(err('plaud-process-consent-stale'), { briefLastTry: true })).toEqual({ ok: false, error: 'plaud-process-consent-stale' });
    });
});

describe('two Next steps headings (251 C5)', () => {
    it('are refused for a write and a send, as an unclear layout; one in fenced code does not count', () => {
        const note = noteOf(briefOf());
        const two = `${note}\n## Next steps\n\n- [ ] My own list\n`;
        expect(layoutGuard(two)).toEqual(err('meeting-note-layout-unclear'));
        expect(actionsForWrite(two, ME, false)).toEqual(err('meeting-note-layout-unclear'));
        expect(repairLayout(two.replace('aio-layout: brief\n', ''))).toBeNull();
        expect(layoutGuard(`${note}\n\`\`\`\n## Next steps\n\`\`\`\n`)).toEqual(ok('brief'));
        // The classic layout is as it was
        expect(layoutGuard('# M\n\n## Actions\n\n- [ ] a\n\n## Actions\n')).toEqual(ok('classic'));
    });
});

describe('the heading of a remake (251 C8)', () => {
    it('is found as the actions are: spaces around it do not count', () => {
        const classic = '# M\n\n## Actions  \n\n### Louis\n- [ ] Draft the plan ^aio-aaaaaa\n';
        expect(planLayout(classic, 'brief')).toMatchObject({ target: 'brief', edit: { firstId: 'aio-aaaaaa' } });
        expect(planLayout(`${classic}\n## Next steps \n`, 'brief')).toMatchObject({ target: 'classic', refused: 'heading-twice' });
    });
});

describe('a line of inline code in stored minutes (251 C10)', () => {
    it('opens no fence, so the section after it is still found', () => {
        const md = '## Summary\n\n```a``` is inline code\n\n## Decisions\n\n- one\n\n````\n```\n## Not a heading\n````\n- two\n';
        expect(minutesSection(md, /^decisions$/i).filter((l) => l.startsWith('- '))).toEqual(['- one', '- two']);
        expect(minutesSection(md, /^not a heading$/i)).toEqual([]);
    });
});

describe('a later note and what it is about (252 C2)', () => {
    const later = { text: 'Anna signs the supplier contract', day: '2026-12-18' };
    it('stands under the question it answers only when it names nothing', () => {
        expect(briefOf({ later: [later] }).sections.open[0].under?.map((l) => l.text)).toEqual([later.text]);
        for (const n of [{ ...later, about: 'Q9' }, { ...later, aboutUnknown: true as const }]) {
            const b = briefOf({ later: [n] });
            expect(b.sections.open[0].under).toBeUndefined();
            expect(b.sections.added.map((l) => l.text)).toEqual([later.text]);
        }
    });
});

describe('a brief on file with more than five lines of Worth knowing (252 C4)', () => {
    const nine = (): ExecBriefV1 => {
        const worth: Line[] = [...Array.from({ length: 5 }, (_, i): Line => ({ id: `N${i + 1}`, text: `Point ${i + 1}` })), ...Array.from({ length: 4 }, (_, i): Line => ({ label: `Figure ${i + 1}`, text: `${i + 1} MW` }))];
        const b = briefOf({ rows: ROWS.slice(0, 2) });
        return { ...b, sections: { ...b.sections, worth } };
    };
    it('is never made now, and is still read, written and compared', () => {
        const brief = nine();
        expect(isExecBrief(brief)).toBe(false);
        expect(isExecBrief({ ...brief, sections: { ...brief.sections, worth: brief.sections.worth.slice(0, WORTH_KNOWING_MAX) } })).toBe(true);
        // Content made and paid for before, not yet written
        expect(isNoteContent({ kind: 'meeting', layout: 'brief', brief, actions: [] })).toBe(true);
        const note = noteOf(brief);
        expect(finalizeBrief(note, brief, ME)).toEqual(ok(note));
        const store = withStoredBrief(null, 'meet-1', 'w1', brief);
        expect(isExecBriefStore(JSON.parse(JSON.stringify(store)))).toBe(true);
        // The note as that brief rendered it is no hand edit
        expect(refreshYourMove(note, store, ['Nobody']).kept).toBeUndefined();
    });
    it('the builder makes at most five', () => {
        const figures = Array.from({ length: 4 }, (_, i) => ({ label: `Output of plant ${'ABCD'[i]}`, value: `${i + 11} MW`, at: '12:00' }));
        const rows = [...ROWS.slice(0, 2), ...Array.from({ length: 5 }, (_, i): Row => ({ id: `N${i + 1}`, kind: 'inform-point', text: `Point ${i + 1}` }))];
        const made = buildBrief(input({ rows }), { bullets: [], worth: rows.map((r) => r.id), figures, options: [], dropped: 0 });
        expect(made.ok && made.value.brief.sections.worth).toHaveLength(WORTH_KNOWING_MAX);
    });
});

describe('the layout setting says when it has no effect (251 C9)', () => {
    afterEach(() => { document.body.replaceChildren(); drawn.toggles.clear(); });
    const mp = en.meetingPipeline;
    let again = (): void => {};
    const settingsOf = (over: Partial<AIOrganiserSettings>): AIOrganiserSettings => ({ ...DEFAULT_SETTINGS, ...over });
    const draw = (settings: AIOrganiserSettings): HTMLElement => {
        installObsidianDomShims();
        const el = document.createElement('div');
        renderMeetingNoteLayout(el, { settings, t: en, saveSettings: async () => undefined } as never, { watch: (_: unknown, draw: () => void) => { again = draw; }, changed: () => again() } as never);
        return el;
    };
    const says = (el: HTMLElement): string | undefined => Array.from(el.querySelectorAll('p')).map((p) => p.textContent ?? '').find((x) => x.startsWith('This has no effect yet'));
    it('says it again when another setting of the page changes what a layout needs', () => {
        installObsidianDomShims();
        const el = document.createElement('div');
        const settings = settingsOf({ meetingExecLayout: true, meetingReadWhole: true, meetingNoteFunctions: true });
        renderMeetingNoteLayout(el, { settings, t: en, saveSettings: async () => undefined } as never, { watch: (_: unknown, draw: () => void) => { again = draw; } } as never);
        expect(says(el)).toBeUndefined();
        settings.minutesStyle = 'detailed';
        again();
        expect(says(el)).toBe(`This has no effect yet. It needs: ${mp.execLayoutNeedsStyle}.`);
    });
    it('one choice writes the two switches, and names the settings a layout still needs', async () => {
        const settings = settingsOf({});
        const el = draw(settings);
        expect(says(el)).toBeUndefined();
        const choose = drawn.toggles.get(mp.layoutChoiceName) as unknown as (v: string) => Promise<void>;
        await choose('brief');
        expect([settings.meetingExecLayout, settings.meetingLevelsLayout]).toEqual([true, false]);
        expect(says(el)).toBe(`This has no effect yet. It needs: ${mp.readWholeName}, ${mp.functionsName}.`);
        await choose('levels');
        expect([settings.meetingExecLayout, settings.meetingLevelsLayout]).toEqual([false, true]);
        await choose('classic');
        expect([settings.meetingExecLayout, settings.meetingLevelsLayout]).toEqual([false, false]);
        expect(says(el)).toBeUndefined();
        expect(says(draw(settingsOf({ meetingExecLayout: true, meetingReadWhole: true, meetingNoteFunctions: true, minutesStyle: 'detailed' })))).toBe(`This has no effect yet. It needs: ${mp.execLayoutNeedsStyle}.`);
    });
});
