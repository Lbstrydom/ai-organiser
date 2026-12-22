/**
 * The parts of a meeting: what the reading lists, how the note keeps the person's choices, and how a later reading finds them again.
 * Invented meetings only.
 */
import { describe, expect, it } from 'vitest';
import { briefOf, entryOf, partsOf, readParts, reconcile, storedOf, withParts, type MeetingPart, type StoredPart } from '../src/services/meetingPipeline/meetingParts';
import { getStyleSystemPrompt, PARTS_SECTION } from '../src/services/prompts/minutesPrompts';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { fitsWhole, partsRoom } from '../src/services/minutes/wholeReading';
import { MeetingRecords, type WorkFiles } from '../src/services/meetingPipeline/meetingRecord';
import { finishRemake, planLayout } from '../src/services/meetingPipeline/remakeActions';

const m = (min: number): number => min * 60;

describe('the parts the reading lists', () => {
    it('keeps checked parts, in their order, with their spans joined and sorted', () => {
        const parts = readParts([
            { id: 'T1', title: 'Opening', spans: [['00:00', '05:00']], brief: 'The chair opened the meeting.' },
            { id: 'T2', title: 'Budget', spans: [['1:10:00', '1:20:00'], ['05:00', '40:00'], ['30:00', '45:00']], brief: 'Costs rose. The plan was kept.' },
        ], m(90));
        expect(parts).toEqual([
            { id: 'T1', title: 'Opening', spans: [[0, 300]], brief: 'The chair opened the meeting.' },
            { id: 'T2', title: 'Budget', spans: [[300, 2700], [4200, 4800]], brief: 'Costs rose. The plan was kept.' },
        ]);
    });

    it('leaves out a part with a bad id, a twice-used id, no title, a long title or no usable span; none usable is none', () => {
        const ok = { title: 'A', spans: [['00:00', '01:00']], brief: 'Done.' };
        const parts = readParts([
            { ...ok, id: 'P1' }, { ...ok, id: 'T1' }, { ...ok, id: 'T1' }, { ...ok, id: 'T2', title: '' }, { ...ok, id: 'T3', title: 'x'.repeat(81) },
            { ...ok, id: 'T4', spans: [['02:00', '01:00']] }, { ...ok, id: 'T5', spans: [['00:00', '3:00:00']] }, { ...ok, id: 'T6', spans: [['soon', 'later']] },
        ], m(60));
        expect(parts?.map((p) => p.id)).toEqual(['T1']);
        expect(readParts([{ ...ok, id: 'X' }], m(60))).toBeUndefined();
        expect(readParts('parts', m(60))).toBeUndefined();
        expect(readParts(undefined, m(60))).toBeUndefined();
    });

    it('keeps at most 30 parts and three spans each', () => {
        const many = Array.from({ length: 40 }, (_, i) => ({ id: `T${i + 1}`, title: `Part ${i + 1}`, spans: [['00:00', '00:10'], ['00:20', '00:30'], ['00:40', '00:50'], ['01:00', '01:10']], brief: 'Done.' }));
        const parts = readParts(many, m(60))!;
        expect(parts).toHaveLength(30);
        expect(parts[0].spans).toHaveLength(3);
    });

    it('a short version is one or two whole sentences, never cut', () => {
        expect(briefOf('Costs rose. The plan was kept.')).toBe('Costs rose. The plan was kept.');
        expect(briefOf('About 5 people came, e.g. the team. They agreed.')).toBe('About 5 people came, e.g. the team. They agreed.');
        expect(briefOf('Approx. 5 people came. They agreed.')).toBe('Approx. 5 people came. They agreed.');
        // Sentences are counted whatever the case of the next word, and in languages that end them with 。
        expect(briefOf('costs rose. the plan was kept. nothing else.')).toBeNull();
        expect(briefOf('The answer was no. Budget is approved. Work starts.')).toBeNull();
        expect(briefOf('Is it vs. the plan? Yes. It is.')).toBeNull();
        expect(briefOf('费用上涨了。计划不变。没有别的。')).toBeNull();
        expect(briefOf('费用上涨了。计划不变。')).toBe('费用上涨了。计划不变。');
        expect(briefOf('One. Two. Three.')).toBeNull();
        expect(briefOf('No end to this')).toBeNull();
        expect(briefOf(`${'word '.repeat(80)}end.`)).toBeNull();
        expect(briefOf('')).toBeNull();
        expect(briefOf(5)).toBeNull();
    });
});

describe('the choices in the note', () => {
    const parts: StoredPart[] = [
        { id: 'T1', choice: 'full', title: 'Opening', spans: [[0, 300]] },
        { id: 'T2', choice: 'brief', title: 'Budget: "Q3" #2 [draft] \\ old', spans: [[300, 2700], [4200, 4800]] },
    ];

    it('are written as quoted lines and read back the same', () => {
        const note = withParts('---\naio-meeting-id: x\n---\n# Hello\n', parts);
        expect(note).toBe([
            '---', 'aio-meeting-id: x', 'aio-parts:', '  - "T1 full 00:00-05:00 Opening"',
            '  - "T2 brief 05:00-45:00,1:10:00-1:20:00 Budget: \\"Q3\\" #2 [draft] \\\\ old"', '---', '# Hello', '',
        ].join('\n'));
        expect(partsOf(note)).toEqual({ kind: 'valid', parts });
        // Written again in place, nothing else moves
        expect(withParts(note, parts)).toBe(note);
        expect(entryOf(parts[0])).toBe('T1 full 00:00-05:00 Opening');
    });

    it('reads plain and single-quoted lines too, as the property editor may write them', () => {
        expect(partsOf("---\naio-parts:\n- T1 full 00:00-05:00 Opening\n- 'T2 brief 05:00-06:00 It''s late'\n---\n")).toEqual({
            kind: 'valid', parts: [{ id: 'T1', choice: 'full', title: 'Opening', spans: [[0, 300]] }, { id: 'T2', choice: 'brief', title: "It's late", spans: [[300, 360]] }],
        });
    });

    it('is absent without the key or with an empty list', () => {
        expect(partsOf('# no frontmatter')).toEqual({ kind: 'absent' });
        expect(partsOf('---\ntitle: x\n---\n')).toEqual({ kind: 'absent' });
        expect(partsOf('---\naio-parts: []\n---\n')).toEqual({ kind: 'absent' });
    });

    it('is invalid as a whole when any line is wrong, never read in part', () => {
        for (const bad of [
            'aio-parts: T1 full 00:00-05:00 Opening',
            'aio-parts:\n  - "T1 half 00:00-05:00 Opening"',
            'aio-parts:\n  - "T1 full 05:00-00:00 Opening"',
            'aio-parts:\n  - "T1 full 00:00-05:00 Opening"\n  - "T1 full 05:00-06:00 Again"',
            'aio-parts:\n  - "T1 full 00:00-05:00 Opening"\n  - just words',
            'aio-parts:\n  - T1 full 00:00-05:00 Budget: costs',
            'aio-parts:\n  - "T1 full 00:00-05:00 Bad \\n escape"',
        ]) expect(partsOf(`---\n${bad}\n---\n`)).toEqual({ kind: 'invalid' });
    });
});

describe('a new reading against the kept choices', () => {
    const read = (id: string, spans: Array<[number, number]>, brief: string | null = 'It was discussed.'): MeetingPart => ({ id, title: `Part ${id}`, spans, brief });
    const kept = (id: string, choice: 'full' | 'brief', spans: Array<[number, number]>): StoredPart => ({ id, choice, title: `Kept ${id}`, spans });
    const view = (stored: StoredPart[] | null, parts: MeetingPart[]) => reconcile(stored, parts).map((p) => [p.readId, p.id, p.choice, p.level]);

    it('without kept parts every part keeps its id and is full', () => {
        expect(view(null, [read('T1', [[0, 60]]), read('T2', [[60, 120]])])).toEqual([['T1', 'T1', 'full', 'full'], ['T2', 'T2', 'full', 'full']]);
    });

    it('finds the kept parts again when the times shift a little', () => {
        const stored = [kept('T1', 'full', [[0, 600]]), kept('T2', 'brief', [[600, 1800]])];
        expect(view(stored, [read('T1', [[0, 640]]), read('T2', [[640, 1800]])])).toEqual([['T1', 'T1', 'full', 'full'], ['T2', 'T2', 'brief', 'brief']]);
    });

    it('follows identity, not the reading ids: swapped ids keep their own choices', () => {
        const stored = [kept('T1', 'full', [[0, 600]]), kept('T2', 'brief', [[600, 1800]])];
        expect(view(stored, [read('T2', [[0, 600]]), read('T1', [[600, 1800]])])).toEqual([['T2', 'T1', 'full', 'full'], ['T1', 'T2', 'brief', 'brief']]);
    });

    it('a merge of full and brief content is full, also when the full part was short', () => {
        expect(view([kept('T1', 'full', [[0, 60]]), kept('T2', 'brief', [[60, 240]])], [read('T1', [[0, 240]])])).toEqual([['T1', 'T2', 'full', 'full']]);
        // A 20-second full part swallowed by a long brief one
        expect(view([kept('T1', 'full', [[600, 620]]), kept('T2', 'brief', [[0, 600]]), kept('T3', 'brief', [[620, 1200]])], [read('T1', [[0, 1200]])])[0].slice(2)).toEqual(['full', 'full']);
    });

    it('a split of a brief part stays brief (the larger piece keeps the id); new talk is full with a new id; a lost part is dropped', () => {
        const stored = [kept('T1', 'brief', [[0, 1200]]), kept('T2', 'full', [[1200, 1800]])];
        expect(view(stored, [read('T1', [[0, 500]]), read('T2', [[500, 1200]]), read('T3', [[1800, 2400]])])).toEqual([
            ['T1', 'T3', 'brief', 'brief'], ['T2', 'T1', 'brief', 'brief'], ['T3', 'T4', 'full', 'full'],
        ]);
        expect(view(stored, [read('T1', [[0, 1200]])])).toEqual([['T1', 'T1', 'brief', 'brief']]);
    });

    it('a boundary that moved by seconds does not make a brief part full', () => {
        expect(view([kept('T1', 'full', [[0, 600]]), kept('T2', 'brief', [[600, 1800]])], [read('T9', [[590, 1800]])])[0].slice(2)).toEqual(['brief', 'brief']);
    });

    it('a new part takes the lowest free number, so ids never leave T1…T999', () => {
        const stored = [kept('T999', 'full', [[0, 60]]), kept('T2', 'brief', [[60, 120]])];
        const parts = reconcile(stored, [read('T1', [[0, 60]]), read('T2', [[60, 120]]), read('T3', [[200, 300]]), read('T4', [[400, 500]])]);
        expect(parts.map((p) => p.id)).toEqual(['T999', 'T2', 'T1', 'T3']);
        const note = withParts('---\n---\n', storedOf(parts));
        expect(partsOf(note).kind).toBe('valid');
    });

    it('the same part shares half of the shorter one and at least 30 seconds, unless the shorter one is shorter', () => {
        // 40 of 100 seconds: not half of the shorter one, so a new id
        expect(view([kept('T1', 'full', [[0, 100]])], [read('T5', [[60, 160]])])[0][1]).toBe('T2');
        // 25 of a 50-second part shared with a 25-second part: the whole shorter part, the same part
        expect(view([kept('T1', 'brief', [[0, 50]])], [read('T5', [[25, 50]])])[0][1]).toBe('T1');
        // 29 seconds of two long parts: not the same part
        expect(view([kept('T1', 'full', [[0, 58]])], [read('T5', [[29, 87]])])[0][1]).toBe('T2');
    });

    it('ties go to the kept part that starts first', () => {
        expect(view([kept('T2', 'brief', [[100, 200]]), kept('T1', 'brief', [[0, 100]])], [read('T1', [[0, 200]])])[0][1]).toBe('T1');
    });

    it('a part without a short version is shown full, and its choice is kept for the next reading', () => {
        const parts = reconcile([kept('T1', 'brief', [[0, 600]])], [read('T1', [[0, 600]], null)]);
        expect(parts[0]).toMatchObject({ choice: 'brief', level: 'full', briefable: false });
        expect(storedOf(parts)[0].choice).toBe('brief');
    });
});

describe('the reading asks for the parts only while they are on', () => {
    const base = { minutesStyle: 'standard' as const, outputLanguage: 'English', evidence: true as const, meaning: true as const };

    it('off: the prompt is as before; on: the section and the fields', () => {
        const off = getStyleSystemPrompt(base);
        expect(off).not.toContain('THE PARTS OF THE MEETING');
        expect(off).not.toContain('"part"');
        expect(getStyleSystemPrompt({ ...base, parts: undefined })).toBe(off);
        const on = getStyleSystemPrompt({ ...base, parts: true });
        expect(on).toContain(PARTS_SECTION);
        expect(on).toContain('"parts": [{ "id": "T1"');
        expect(on.match(/"part": "T1"/g)).toHaveLength(6);
        // Without the evidence (today's ways of reading) nothing is asked
        expect(getStyleSystemPrompt({ minutesStyle: 'standard', outputLanguage: 'English', parts: true })).toBe(getStyleSystemPrompt({ minutesStyle: 'standard', outputLanguage: 'English' }));
    });

    it('the reading keeps the parts and the part of every item only when they were asked', () => {
        const lines = [{ at: 0, speaker: 'Ben', text: 'We open the meeting and the budget is fine.' }, { at: 60, speaker: 'Ben', text: "I'll send the budget to the board by Friday." }];
        const raw = {
            parts: [{ id: 'T1', title: 'Budget', spans: [['00:00', '01:00']], brief: 'The budget is fine.' }],
            decisions: [{ text: 'Keep the budget', quote: 'the budget is fine', source_timecodes: ['00:00'], state: 'agreed', part: 'T1' }],
            actions: [{ text: 'Send the budget', owner: 'Ben', quote: "I'll send the budget to the board", source_timecodes: ['01:00'], state: 'agreed', part: 'T1' }],
            open_questions: [{ text: 'Who signs?', part: 'T1' }], deferred_items: [{ text: 'The fence', part: 'T1' }],
        };
        const off = settleEvidence(raw, lines);
        expect(off.parts).toBeUndefined();
        expect(off.json.actions[0]).not.toHaveProperty('part');
        expect(off.apart.open[0]).not.toHaveProperty('part');
        const on = settleEvidence(raw, lines, { parts: true });
        expect(on.parts).toEqual([{ id: 'T1', title: 'Budget', spans: [[0, 60]], brief: 'The budget is fine.' }]);
        expect([(on.json.actions[0] as { part?: string }).part, (on.json.decisions[0] as { part?: string }).part, on.apart.open[0].part, on.apart.later[0].part]).toEqual(['T1', 'T1', 'T1', 'T1']);
    });
});

describe('room for the parts in the answer', () => {
    const model = { windowTokens: 1_000_000, maxOutputTokens: 128_000 };
    const req = { system: 's', user: 'u', transcriptChars: 50_000 };
    it('absent, the room is what it was; with it, larger by exactly the parts room', () => {
        expect(fitsWhole(req, model)).toEqual({ first: 18_000, second: 36_000 });
        const extra = partsRoom(50_000);
        expect(extra).toBe(6_000 + Math.ceil(0.15 * 18_000));
        expect(fitsWhole({ ...req, extraRoom: extra }, model)).toEqual({ first: 18_000 + extra, second: Math.min(2 * (18_000 + extra), 49_152 + extra) });
    });
    it('the parts room never makes a meeting that fits today not fit: it takes what the model allows', () => {
        const small = { windowTokens: 1_000_000, maxOutputTokens: 20_000 };
        expect(fitsWhole(req, small)?.first).toBe(18_000);
        expect(fitsWhole({ ...req, extraRoom: partsRoom(50_000) }, small)?.first).toBe(20_000);
    });
    it('a given first room is raised by the parts room too', () => {
        expect(fitsWhole({ ...req, firstRoom: 8_000 }, model)?.first).toBe(8_000);
        expect(fitsWhole({ ...req, firstRoom: 8_000, extraRoom: 6_000 }, model)?.first).toBe(14_000);
    });
    it('a long meeting at today\'s ceiling still gets the room', () => {
        const long = { ...req, transcriptChars: 300_000 };
        expect(fitsWhole(long, model)?.first).toBe(49_152);
        expect(fitsWhole({ ...long, extraRoom: partsRoom(300_000) }, model)?.first).toBe(49_152 + partsRoom(300_000));
    });
});

describe('the remake writes the parts back only for the choices it was made for', () => {
    const KEPT: StoredPart[] = [{ id: 'T1', choice: 'brief', title: 'Budget', spans: [[0, 60]] }];
    const note = (parts: StoredPart[]): string => withParts('---\naio-meeting-id: x\n---\n# Hello\n', parts);
    const finish = (current: string, to: StoredPart[]) => finishRemake(current, current.replace('# Hello', '# Remade'), { plan: planLayout(current, 'classic'), wanted: 'classic', parts: { from: KEPT, to } }, []);
    it('writes the new spans, or nothing new when they are the same', () => {
        const to = [{ ...KEPT[0], spans: [[0, 65]] as Array<[number, number]> }];
        const done = finish(note(KEPT), to);
        expect(done.ok && partsOf(done.value)).toEqual({ kind: 'valid', parts: to });
        expect(finish(note(KEPT), KEPT)).toEqual({ ok: true, value: note(KEPT).replace('# Hello', '# Remade') });
    });
    it('refuses the whole remake when the choices changed or became unreadable meanwhile', () => {
        expect(finish(note([{ ...KEPT[0], choice: 'full' }]), KEPT)).toEqual({ ok: false, error: 'plaud-process-note-changed' });
        expect(finish('---\naio-parts: soon\n---\n# Hello\n', KEPT)).toEqual({ ok: false, error: 'plaud-process-note-changed' });
    });
});

describe('the record of a reading', () => {
    const files = (): WorkFiles & { store: Map<string, string> } => {
        const store = new Map<string, string>();
        return { store, list: async () => [...store.keys()], read: async (n) => store.get(n) ?? null, write: async (n, t) => { store.set(n, t); }, rename: async (a, b) => { store.set(b, store.get(a)!); store.delete(a); }, remove: async (n) => { store.delete(n); } };
    };
    const sha = async (t: string): Promise<string> => `h${t.length}:${[...t].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 1e9, 7)}`;
    it('a closed record is taken only when asked for, and gives its parts', async () => {
        const f = files();
        const rec = new MeetingRecords({ files: f, sha, now: () => new Date(0), log: () => undefined });
        const settled = settleEvidence({ parts: [{ id: 'T1', title: 'Budget', spans: [['00:00', '01:00']], brief: 'Fine.' }], actions: [], decisions: [], notable_points: [] }, [{ at: 0, text: 'x' }, { at: 60, text: 'y' }], { parts: true });
        await rec.keep('m', 'input', settled);
        await rec.done('m');
        expect(await rec.take('m', 'input')).toBeNull();
        expect(await rec.take('m', 'input', { done: true })).toEqual(settled);
        expect(await rec.take('m', 'other', { done: true })).toBeNull();
        expect(await rec.readingParts('m')).toEqual([{ id: 'T1', title: 'Budget', spans: [[0, 60]], brief: 'Fine.' }]);
        expect(await rec.readingParts('none')).toBeNull();
    });
});
