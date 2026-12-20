/**
 * The brief layout's contract (plan meeting-note-exec-layout, phases 2 and 3): one home per item, the Worth knowing cap and its
 * overflow, the agenda line, the code-only Bottom line, the stored validator, the call's bounds and the reply's grounding.
 */
import { describe, expect, it } from 'vitest';
import {
    BRIEF_BOUNDS, KIND_SECTION, buildBrief, codeBottomLine, codeOnlyBrief, isExecBrief, type BriefInput, type BriefReply, type Row,
} from '../src/services/meetingPipeline/execBrief';
import {
    BRIEF_OUTPUT_BUDGET, FULL_CAPS, REPLY_MAX_CHARS, briefRequest, evidenceWindows, fitBrief, itemsForPrompt, parseBriefReply,
} from '../src/services/meetingPipeline/execBriefParse';
import { MEETING_BRIEF_HEAD, buildMeetingBriefPrompt } from '../src/services/prompts/meetingBriefPrompts';
import { agendaSummary } from '../src/services/meetingPipeline/execBriefRender';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { generateBrief, generateMeetingContent, type GenerateMeetingPorts } from '../src/services/meetingPipeline/generateMeetingContent';
import { err, ok } from '../src/core/result';

const rows: Row[] = [
    { id: 'D1', kind: 'decision', text: 'Ship the pilot to Gabon in March', at: '04:10', agenda: 1 },
    { id: 'Q1', kind: 'question', text: 'Who signs off the budget', at: '09:30', agenda: 2 },
    { id: 'A1', kind: 'action', text: 'Draft the training plan', owner: 'Louis', agenda: 1 },
    { id: 'L1', kind: 'later', text: 'Pricing for phase two', agenda: 3 },
    { id: 'W1', kind: 'next', text: 'Next meeting on 12 Jan' },
    { id: 'T1', kind: 'told', text: 'Send the slides', owner: 'Anna', at: '10:00' },
    ...[1, 2, 3, 4, 5, 6].map((n): Row => ({ id: `N${n}`, kind: 'inform-point', text: `Point number ${n} about the plant`, at: `1${n}:00` })),
    { id: 'S1', kind: 'small', text: 'Book the room', owner: 'Ben' },
    { id: 'P1', kind: 'proposed', text: 'Move to a weekly call', twice: true },
];
const input = (over: Partial<BriefInput> = {}): BriefInput => ({
    rows, later: [], agenda: ['Pilot', 'Budget', 'Pricing'], header: { attendees: ['Louis', 'Anna'], apologies: [], documents: [] },
    checks: '', shape: '', reader: ['Louis'], ...over,
});
const reply = (over: Partial<BriefReply> = {}): BriefReply => ({ bullets: [], worth: [], figures: [], options: [], dropped: 0, ...over });

describe('every item has one home', () => {
    it('every kind has a section in the table', () => {
        for (const kind of ['decision', 'announced', 'question', 'risk', 'proposed', 'later', 'action', 'next', 'told', 'inform-point', 'consult-point', 'small', 'dropped'] as const) {
            expect(KIND_SECTION[kind]).toBeDefined();
        }
    });
    it('places each row exactly once and leaves out a twice-told one', () => {
        const made = codeOnlyBrief(input());
        expect(made.ok).toBe(true);
        if (!made.ok) return;
        const b = made.value;
        const ids = [...b.sections.decided, ...b.sections.open, ...b.sections.worth, ...b.detail.alsoDiscussed, ...b.detail.small, ...b.detail.dropped]
            .flatMap((l) => (l.id ? [l.id] : []));
        expect(ids.sort()).toEqual(['D1', 'L1', 'N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'Q1', 'S1', 'T1', 'W1'].sort());
        expect(new Set(ids).size).toBe(ids.length);
        expect(isExecBrief(b)).toBe(true);
    });
});

describe('Worth knowing', () => {
    it('shows the next meeting, what was said for others, then the picks, at most five; the rest go to Also discussed', () => {
        const made = buildBrief(input(), reply({ worth: ['N4', 'N2', 'N1', 'N3', 'N5'] }));
        expect(made.ok).toBe(true);
        if (!made.ok) return;
        const b = made.value.brief;
        expect(b.sections.worth.map((l) => l.id)).toEqual(['W1', 'T1', 'N4', 'N2', 'N1']);
        expect(b.sections.worth.length).toBe(BRIEF_BOUNDS.worth);
        expect(b.detail.alsoDiscussed.map((l) => l.id)).toEqual(['N3', 'N5', 'N6']);
        expect(b.sections.worth[1].label).toBe('For Anna');
    });
});

describe('the agenda line', () => {
    it('a point that tells a Still open line in other words is not also Worth knowing: it moves to Also discussed', () => {
        const made = buildBrief(input({ rows: [
            { id: 'Q1', kind: 'question', text: 'Whether the supplier contract covers shipping insurance costs', agenda: 1 },
            { id: 'N1', kind: 'inform-point', text: 'Shipping insurance costs are possibly covered by the supplier contract' },
            { id: 'N2', kind: 'inform-point', text: 'The warehouse reopens after the holiday closure' },
        ] }), reply({ worth: ['N1', 'N2'] }));
        expect(made.ok).toBe(true);
        if (!made.ok) return;
        const b = made.value.brief;
        expect(b.sections.open.map((l) => l.id)).toEqual(['Q1']);
        expect(b.sections.worth.map((l) => l.id)).not.toContain('N1');
        expect(b.detail.alsoDiscussed.map((l) => l.id)).toContain('N1');
        const ids = [...b.sections.decided, ...b.sections.open, ...b.sections.worth, ...b.detail.alsoDiscussed].flatMap((l) => (l.id ? [l.id] : []));
        expect(ids.sort()).toEqual(['N1', 'N2', 'Q1']);
        expect(b.sections.worth.map((l) => l.id)).toEqual(['N2']);
    });
    it('counts only a decision or an action as covered; what was put off is still to cover', () => {
        const made = codeOnlyBrief(input());
        expect(made.ok && made.value.agenda).toEqual({ covered: 1, total: 3, none: ['Budget', 'Pricing'] });
        if (made.ok && made.value.agenda) expect(agendaSummary(made.value.agenda)).toBe('Agenda: 1 of 3 covered · Still to cover: Budget, Pricing');
    });
    it('says all covered when all are', () => {
        expect(agendaSummary({ covered: 2, total: 2, none: [] })).toBe('Agenda: all 2 covered');
    });
    it('no agenda, no line', () => {
        const made = codeOnlyBrief(input({ agenda: [] }));
        expect(made.ok && made.value.agenda).toBeUndefined();
    });
});

describe('the Bottom line', () => {
    it('without a reply, the counts', () => {
        const made = codeOnlyBrief(input());
        expect(made.ok && made.value.bottom).toEqual([{ text: '1 decided · 2 still open', ids: [], by: 'code' }]);
        expect(codeBottomLine(0, 0)).toBe('Nothing decided or left open');
    });
    it('keeps a model bullet only when its ids stand at the top, and never one on an action', () => {
        const made = buildBrief(input(), reply({ bullets: [
            { kind: 'upshot', text: 'The pilot goes ahead in March', ids: ['D1'] },
            { kind: 'blocking', text: 'Nobody owns the training plan', ids: ['A1'] },
        ] }));
        expect(made.ok && made.value.brief.bottom).toEqual([{ text: 'The pilot goes ahead in March', ids: ['D1'], by: 'model' }]);
        expect(made.ok && made.value.dropped).toBe(1);
    });
});

describe('later notes', () => {
    it('stand under their item, and one about an action is named in Added since the meeting', () => {
        const made = codeOnlyBrief(input({ later: [{ text: 'Board agreed too', day: '2026-12-18', about: 'D1' }, { text: 'Started on it', day: '2026-12-18', about: 'A1' }, { text: 'Call the vendor', day: '' }] }));
        expect(made.ok).toBe(true);
        if (!made.ok) return;
        expect(made.value.sections.decided[0].under).toEqual([{ label: 'Added 18 Dec', text: 'Board agreed too' }]);
        expect(made.value.aboutActions).toEqual([{ action: 'Draft the training plan', later: { label: 'Added 18 Dec', text: 'Started on it' } }]);
        expect(made.value.sections.added).toEqual([{ label: 'Added by you', text: 'Call the vendor' }]);
    });
});

describe('the stored validator', () => {
    it('round-trips through JSON', () => {
        const made = buildBrief(input(), reply({ figures: [{ label: 'Output', at: '12:00', value: '18 MW' }], options: [{ name: 'Diesel', pros: ['Cheap'], cons: [] }, { name: 'Gas', pros: [], cons: ['Late'] }] }));
        expect(made.ok).toBe(true);
        if (!made.ok) return;
        expect(isExecBrief(JSON.parse(JSON.stringify(made.value.brief)))).toBe(true);
    });
    it('refuses a brief with an id twice, a sixth Worth knowing line, a marker in a line or another version', () => {
        const made = codeOnlyBrief(input());
        if (!made.ok) throw new Error('no brief');
        const b = made.value;
        expect(isExecBrief({ ...b, v: 2 })).toBe(false);
        expect(isExecBrief({ ...b, sections: { ...b.sections, open: [...b.sections.open, b.sections.decided[0]] } })).toBe(false);
        const six = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `N${n}`, text: 'x' }));
        expect(isExecBrief({ ...b, sections: { ...b.sections, worth: six }, detail: { ...b.detail, alsoDiscussed: [] } })).toBe(false);
        expect(isExecBrief({ ...b, sections: { ...b.sections, decided: [{ id: 'D1', text: 'x <!-- /aio:meeting-glance -->' }] } })).toBe(false);
    });
});

describe('the call', () => {
    it('asks for everything when the model can write the whole reply', () => {
        expect(fitBrief(100_000)).toEqual({ maxTokens: BRIEF_OUTPUT_BUDGET, caps: FULL_CAPS });
        expect(REPLY_MAX_CHARS).toBeGreaterThan(3000);
    });
    it('shrinks options, then figures, then Worth knowing, never below one bullet, and asks nothing below that', () => {
        const small = fitBrief(900);
        expect(small).not.toBeNull();
        expect(small!.caps.options).toBe(0);
        expect(small!.caps.bullets).toBeGreaterThanOrEqual(1);
        expect(fitBrief(50)).toBeNull();
    });
    it('the head is the same for every meeting and language; the volatile parts are in the tail', () => {
        const a = buildMeetingBriefPrompt('English', ['D1: x'], '[00:01] a', FULL_CAPS);
        const b = buildMeetingBriefPrompt('French', ['Q9: y'], '[00:02] b', { bullets: 1, worth: 0, figures: 0, options: 0 });
        expect(a.stablePrefix).toBe(MEETING_BRIEF_HEAD);
        expect(b.stablePrefix).toBe(MEETING_BRIEF_HEAD);
        expect(MEETING_BRIEF_HEAD).not.toMatch(/English|French|D1: x/);
        expect(a.prompt).toContain('D1: x');
    });
    it('sends items cut at a whole word, and leaves the twice-told out', () => {
        const items = itemsForPrompt([...rows, { id: 'N9', kind: 'inform-point', text: 'word '.repeat(80) }]);
        expect(items.some((i) => i.startsWith('P1'))).toBe(false);
        expect(items.find((i) => i.startsWith('N9'))!.length).toBeLessThanOrEqual(4 + 200);
    });
    it('reads the transcript in windows around the items, then the opening and closing minutes, within the budget', () => {
        const lines: TranscriptLine[] = Array.from({ length: 400 }, (_, i) => ({ at: i * 10, text: `line ${i}` }));
        const w = evidenceWindows(lines, [{ id: 'D1', kind: 'decision', text: 'x', at: '30:00' }], 100_000);
        expect(w.lines.some((l) => l.at === 1800)).toBe(true);
        expect(w.lines.some((l) => l.at === 0)).toBe(true);
        expect(w.lines.some((l) => l.at === 3990)).toBe(true);
        expect(w.lines.some((l) => l.at === 1200)).toBe(false);
        const tight = evidenceWindows(lines, [{ id: 'D1', kind: 'decision', text: 'x', at: '30:00' }], 200);
        expect(tight.lines.map((l) => `[${l.at}] ${l.text}`).join('\n').length).toBeLessThanOrEqual(200);
    });
    it('makes no call when the items alone do not fit', () => {
        expect(briefRequest(input(), [], 'English', 10, 100_000)).toEqual({ call: false, reason: 'items' });
        expect(briefRequest(input(), [], 'English', 100_000, 10)).toEqual({ call: false, reason: 'output' });
    });
});

describe('the reply', () => {
    const lines: TranscriptLine[] = [{ at: 250, text: 'We ship the pilot in March, 18 MW' }, { at: 720, text: 'The output is 18 MW today' }];
    it('keeps a grounded bullet and drops one with a number nobody said, an unknown id, or an action id', () => {
        const r = parseBriefReply(JSON.stringify({
            title: 'Gabon pilot review',
            bullets: [
                { kind: 'upshot', text: 'The 18 MW pilot ships in March', ids: ['D1'] },
                { kind: 'blocking', text: 'Budget of 40 million unsigned', ids: ['Q1'] },
                { kind: 'upshot', text: 'Plan drafted', ids: ['A1'] },
                { kind: 'upshot', text: 'Something', ids: ['Z9'] },
            ],
            worth: ['N2', 'D1', 'N2'],
        }), lines, rows);
        expect(r).not.toBeNull();
        expect(r!.title).toBe('Gabon pilot review');
        expect(r!.bullets).toEqual([{ kind: 'upshot', text: 'The 18 MW pilot ships in March', ids: ['D1'] }]);
        expect(r!.worth).toEqual(['N2']);
        expect(r!.dropped).toBe(5);
    });
    it('keeps a figure only where the transcript says it, and options only two or more', () => {
        const r = parseBriefReply(JSON.stringify({
            figures: [{ label: 'Output', value: '18 MW', at: '12:00' }, { label: 'Output', value: '25 MW', at: '12:00' }, { label: 'No time', value: '18 MW' }],
            options: [{ name: 'Diesel', pros: [], cons: [] }],
        }), lines, rows);
        expect(r!.figures.map((f) => f.value)).toEqual(['18 MW']);
        expect(r!.options).toEqual([]);
    });
    it('a reply that is no JSON object is no reply', () => {
        expect(parseBriefReply('not json', lines, rows)).toBeNull();
    });
});

describe('the brief in the generation', () => {
    const lines: TranscriptLine[] = [{ at: 250, text: 'We ship the pilot in March' }];
    const ports = (seen: { calls: number; prompt?: string }, text: string | null, brief: BriefInput | undefined, over: Partial<GenerateMeetingPorts> = {}): GenerateMeetingPorts => ({
        callLlm: async (prompt) => { seen.calls++; seen.prompt = prompt; return text === null ? err('plaud-process-generate-failed') : ok({ text, truncated: false }); },
        minutes: async () => ok({ actions: [{ text: 'Draft the plan', owner: 'Louis' }], markdown: 'm', ...(brief ? { brief } : {}) }),
        spokenTasks: () => [], language: 'English', inputBudgetChars: 50_000, log: () => undefined, layout: 'brief', ...over,
    });
    it('makes a brief from one call, with the reply\'s bullets', async () => {
        const seen = { calls: 0 };
        const made = await generateMeetingContent(lines, ports(seen, JSON.stringify({ title: 'Pilot review', bullets: [{ kind: 'upshot', text: 'The pilot ships in March', ids: ['D1'] }] }), input()), new AbortController().signal);
        expect(seen.calls).toBe(1);
        expect(made.ok && made.value.layout).toBe('brief');
        if (!made.ok || made.value.layout !== 'brief') return;
        expect(made.value.title).toBe('Pilot review');
        expect(made.value.brief.bottom).toEqual([{ text: 'The pilot ships in March', ids: ['D1'], by: 'model' }]);
        expect(made.value.actions).toEqual([{ text: 'Draft the plan', owner: 'Louis' }]);
    });
    it('an unusable reply leaves the brief code makes alone; a failed call fails the making, except on the last try', async () => {
        const by = async (text: string | null, over: Partial<GenerateMeetingPorts> = {}): Promise<unknown> => {
            const made = await generateMeetingContent(lines, ports({ calls: 0 }, text, input(), over), new AbortController().signal);
            return made.ok ? made.value.layout === 'brief' && made.value.brief.bottom[0].by : made.error;
        };
        expect(await by('no json')).toBe('code');
        expect(await by(null)).toBe('plaud-process-generate-failed');
        expect(await by(null, { briefLastTry: true })).toBe('code');
    });
    it('a model that writes too little is not asked', async () => {
        const seen = { calls: 0 };
        const made = await generateMeetingContent(lines, ports(seen, '{}', input(), { outputLimit: 10 }), new AbortController().signal);
        expect(seen.calls).toBe(0);
        expect(made.ok && made.value.layout).toBe('brief');
    });
    it('a remake for a brief note without its input is refused; a first write falls back to the classic note', async () => {
        expect(await generateMeetingContent(lines, ports({ calls: 0 }, '{"key_facts":[],"options":[],"next_steps":[]}', undefined), new AbortController().signal))
            .toEqual({ ok: false, error: 'meeting-brief-input-missing' });
        const made = await generateMeetingContent(lines, ports({ calls: 0 }, '{"key_facts":[],"options":[],"next_steps":[]}', undefined, { briefFallback: true }), new AbortController().signal);
        expect(made.ok && made.value.layout).toBeUndefined();
    });
});

describe('audit round 1', () => {
    it('the stored validator refuses a Bottom line resting on an id not shown at the top', () => {
        const made = buildBrief(input(), reply({ bullets: [{ kind: 'upshot', text: 'The pilot goes ahead', ids: ['D1'] }] }));
        if (!made.ok) throw new Error(made.error);
        const b = made.value.brief;
        expect(isExecBrief(b)).toBe(true);
        expect(isExecBrief({ ...b, bottom: [{ text: 'x', ids: ['D999'], by: 'model' }] })).toBe(false);
        // N6 stands only in Also discussed
        expect(b.detail.alsoDiscussed.some((l) => l.id === 'N6')).toBe(true);
        expect(isExecBrief({ ...b, bottom: [{ text: 'x', ids: ['N6'], by: 'model' }] })).toBe(false);
    });
    it('every brief the builder makes is one the validator accepts, however many items there are', () => {
        const many: Row[] = [
            ...Array.from({ length: 30 }, (_, i): Row => ({ id: `N${i + 1}`, kind: 'inform-point', text: `Point ${i + 1}` })),
            ...Array.from({ length: 8 }, (_, i): Row => ({ id: `T${i + 1}`, kind: 'told', text: `Told ${i + 1}`, owner: 'Anna' })),
            ...Array.from({ length: 3 }, (_, i): Row => ({ id: `W${i + 1}`, kind: 'next', text: `Next ${i + 1}` })),
        ];
        const made = buildBrief(input({ rows: many }), reply({ worth: many.filter((r) => r.kind === 'inform-point').map((r) => r.id) }));
        expect(made.ok && isExecBrief(made.value.brief)).toBe(true);
    });
    it('counts everything the reply gave past its caps, a zero cap included', () => {
        const r = parseBriefReply(JSON.stringify({ worth: ['N1', 'N2', 'N3'], bullets: Array.from({ length: 10 }, () => ({ kind: 'upshot', text: 'x', ids: ['D1'] })), figures: 'none' }), [], rows, { bullets: 1, worth: 0, figures: 0, options: 0 });
        // 3 worth past a zero cap; 10 bullets: 1 kept, 3 inspected and refused, 6 past the inspection bound; figures not a list
        expect(r!.worth).toEqual([]);
        expect(r!.bullets).toHaveLength(1);
        expect(r!.dropped).toBe(3 + 9 + 1);
    });
    it('the windows stay cheap and bounded on a long meeting, and nothing is read with no room', () => {
        const lines: TranscriptLine[] = Array.from({ length: 10_000 }, (_, i) => ({ at: i * 3, text: `l${i}` }));
        const timed: Row[] = Array.from({ length: 1_000 }, (_, i) => ({ id: `N${i + 1}`, kind: 'inform-point', text: 'x', at: `${Math.floor((i * 7) / 60)}:${String((i * 7) % 60).padStart(2, '0')}` }));
        // The work counted, not timed: each item time and each line time is read a bounded number of times (gate C7), never once per pair
        let rowReads = 0;
        let lineReads = 0;
        const counted = <T extends object>(o: T, bump: () => void): T => new Proxy(o, { get: (t, k, r) => { if (k === 'at') bump(); return Reflect.get(t, k, r) as unknown; } });
        const w = evidenceWindows(lines.map((l) => counted(l, () => { lineReads++; })), timed.map((r) => counted(r, () => { rowReads++; })), 2_000);
        expect(rowReads).toBeLessThanOrEqual(2 * 500);
        expect(lineReads).toBeLessThanOrEqual(10 * lines.length);
        expect(w.lines.map((l) => `[${l.at}] ${l.text}`).join('\n').length).toBeLessThanOrEqual(2_000);
        expect(evidenceWindows(lines, timed, 0)).toEqual({ lines: [], windows: 0, ends: 0 });
        // Sorted windows: a line between two windows is not taken
        const two = evidenceWindows(lines, [{ id: 'A', kind: 'decision', text: 'x', at: '50:00' }, { id: 'B', kind: 'decision', text: 'x', at: '10:00' }], 100_000);
        expect(two.lines.some((l) => l.at === 1800)).toBe(false);
        expect(two.lines.some((l) => l.at === 600)).toBe(true);
    });
    it('a cancelled generation never returns a brief, on the call path or the code-only one', async () => {
        const stop = new AbortController();
        stop.abort();
        const seen = { calls: 0 };
        const base = (over: Partial<GenerateMeetingPorts>): GenerateMeetingPorts => ({
            callLlm: async () => { seen.calls++; return ok({ text: '{}', truncated: false }); },
            minutes: async () => ok({ actions: [], markdown: 'm', brief: input() }),
            spokenTasks: () => [], language: 'English', inputBudgetChars: 50_000, log: () => undefined, layout: 'brief', ...over,
        });
        for (const over of [{}, { outputLimit: 10 }, { inputBudgetChars: 10 }] as Array<Partial<GenerateMeetingPorts>>) {
            expect(await generateMeetingContent([], base(over), stop.signal)).toEqual({ ok: false, error: 'plaud-cancelled' });
            expect(await generateBrief(input(), [], base(over), stop.signal)).toEqual({ ok: false, error: 'plaud-cancelled' });
        }
        expect(seen.calls).toBe(0);
        // Cancelled while the minutes ran, with a request that makes no call
        const during = new AbortController();
        const made = await generateMeetingContent([], base({ outputLimit: 10, minutes: async () => { during.abort(); return ok({ actions: [], markdown: 'm', brief: input() }); } }), during.signal);
        expect(made).toEqual({ ok: false, error: 'plaud-cancelled' });
        // Cancelled while the minutes ran, with no brief input on a first write: not the classic note either
        const first = new AbortController();
        const classic = await generateMeetingContent([], base({ briefFallback: true, minutes: async () => { first.abort(); return ok({ actions: [], markdown: 'm' }); } }), first.signal);
        expect(classic).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(seen.calls).toBe(0);
    });
});

describe('gate C2: the builder makes only what the stored validator accepts', () => {
    const hostile = ['Supplier A --> B by Friday', 'See <!-- here', 'Keep this^aio-abc123 line', '<!<!---->-- joined', 'x'.repeat(5000)];
    it('later notes, rows and agenda points with markers, block ids or 5000 characters still validate', async () => {
        const { isNoteContent } = await import('../src/services/meetingPipeline/processingRuntime');
        const later = hostile.flatMap((text, i) => [
            { text, day: '2026-12-18' }, { text, day: '', about: 'D1' }, { text: `${text} ${i}`, day: '', about: 'A1' },
        ]);
        const odd: Row[] = [...rows.filter((r) => r.id !== 'N1'), { id: 'N1', kind: 'inform-point', text: hostile[0], mark: ' -->' }, { id: 'N7', kind: 'inform-point', text: hostile[4] }];
        const made = buildBrief(input({ rows: odd, later, agenda: ['Pilot <!--', 'Budget', 'Pricing'] }), null);
        if (!made.ok) throw new Error(made.error);
        expect(isExecBrief(made.value.brief)).toBe(true);
        const stored = { kind: 'meeting', layout: 'brief', brief: made.value.brief, actions: [{ text: 'x', owner: 'Anna' }] };
        expect(isNoteContent(JSON.parse(JSON.stringify(stored)))).toBe(true);
        const json = JSON.stringify(made.value.brief);
        expect(json).not.toMatch(/<!--|-->|\^aio-/);
        expect(json).toContain('Supplier A B by Friday');
    }, 30_000);
    it('debt C1: an agenda point or a row that is only markers is left out and counted, and the rest is built', () => {
        const empty: Row[] = [
            ...rows, { id: 'N9', kind: 'inform-point', text: '<!---->' }, { id: 'R1', kind: 'risk', text: '-->' },
            { id: 'A9', kind: 'action', text: '<!-- -->', owner: 'Anna' },
        ];
        const later = [{ text: 'About the empty action', day: '2026-12-18', about: 'A9' }];
        const made = buildBrief(input({ rows: empty, later, agenda: ['Pilot', '<!<!---->--', 'Budget', 'Pricing'] }), null);
        if (!made.ok) throw new Error(made.error);
        const b = made.value.brief;
        expect(isExecBrief(b)).toBe(true);
        // Two rows and one agenda point had no words
        expect(made.value.dropped).toBe(3);
        const ids = JSON.stringify(b);
        expect(ids).not.toContain('"N9"');
        expect(ids).not.toContain('"R1"');
        expect(b.agenda?.total).toBe(3);
        expect(b.detail.byPoint.map((l) => l.label)).toEqual(['Pilot', 'Budget', 'Pricing']);
        // A later note about an action with no words stands alone in Added since the meeting
        expect(b.aboutActions).toEqual([]);
        expect(b.sections.added.map((l) => l.text)).toEqual(['About the empty action']);
        expect(b.bottom[0].by).toBe('code');
        // The fallback the generation uses never fails on them either
        expect(codeOnlyBrief(input({ rows: empty, later, agenda: ['<!<!---->--', 'Pilot'] })).ok).toBe(true);
    });
});
