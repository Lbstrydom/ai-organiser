import { describe, expect, it } from 'vitest';
import { leanMinutes } from '../src/services/meetingPipeline/leanMinutes';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { apartSections } from '../src/services/meetingPipeline/apartSections';
import { renderSectionsGlance } from '../src/services/meetingPipeline/meetingNoteFormat';
import {
    agendaLine, agendaOutcomes, FUNCTION_ORDER, KIND_FUNCTION, meetingFunctionsOn, orderFunctions, shapeLine, type Entry, type EntryKind,
} from '../src/services/meetingPipeline/meetingFunctions';
import { agendaPathOf, withAgendaPath } from '../src/services/meetingPipeline/agendaLink';
import { FUNCTIONS_SECTION, getStyleSystemPrompt } from '../src/services/prompts/minutesPrompts';
import { agendaPointsOf } from '../src/services/meetingPipeline/meetingDocs/agenda';
import { createHash } from 'node:crypto';
import type { ReadDocument } from '../src/services/meetingPipeline/meetingDocs/documentTypes';

const LINES = [
    { at: 10, speaker: 'Anna', text: 'Finance already approved the budget last week.' },
    { at: 40, speaker: 'Ben', text: 'We take the Nordic pump for 4200 euros, that is decided.' },
    { at: 70, speaker: 'Anna', text: 'I will stop using the old pump from tomorrow.' },
    { at: 100, speaker: 'Ben', text: 'Who pays for the garden fence?' },
    { at: 130, speaker: 'Cleo', text: 'I think a cheaper fence would do.' },
];
const RAW = {
    metadata: { title: 'Pump', date: '2026-12-16' },
    participants: [{ name: 'Anna' }, { name: 'Ben' }],
    agenda: [],
    decisions: [
        { text: 'The Nordic pump is bought for 4200 euros.', quote: 'We take the Nordic pump for 4200 euros', source_timecodes: ['00:40'], state: 'agreed', made: 'here', agenda_item_ref: 1 },
        { text: 'The budget is approved.', quote: 'Finance already approved the budget last week', source_timecodes: ['00:10'], state: 'agreed', made: 'elsewhere', agenda_item_ref: 2 },
    ],
    actions: [{ text: 'Stop using the old pump.', owner: 'Anna', due_date: '2026-12-17', quote: 'I will stop using the old pump from tomorrow', source_timecodes: ['01:10'], state: 'agreed', weight: 'main', agenda_item_ref: 1 }],
    risks: [{ text: 'The cellar may flood again.', agenda_item_ref: 1 }],
    notable_points: [{ text: 'Cleo thinks a cheaper fence would do.', function: 'consult', agenda_item_ref: 3 }, { text: 'Sixty bookings were lost.', function: 'inform' }],
    open_questions: [{ text: 'Who pays for the garden fence?', quote: 'Who pays for the garden fence?', source_timecodes: ['01:40'], agenda_item_ref: 3 }],
    deferred_items: [],
};
const settled = (raw: object = {}) => settleEvidence({ ...RAW, ...raw }, LINES, { day: '2026-12-16' });
const AGENDA = ['1. Pump replacement', '2. Budget', '3. Garden fence', '4. Parking'];
const on = { agenda: AGENDA, endSeconds: 140 };
const none = new Set<string>();

describe('every item kind has one function', () => {
    it('places each kind, and main actions only in follow-up', () => {
        const kinds = Object.keys(KIND_FUNCTION) as EntryKind[];
        expect(kinds.sort()).toEqual(['action', 'announced', 'consult-point', 'decision', 'dropped', 'inform-point', 'later', 'next', 'proposed', 'question', 'risk', 'small', 'told'].sort());
        expect(KIND_FUNCTION.announced).toBe('inform');
        expect(KIND_FUNCTION.told).toBe('inform');
        expect(KIND_FUNCTION.question).toBe('consult');
    });
    it('is on only with the whole reading', () => {
        expect(meetingFunctionsOn({ meetingReadWhole: true, meetingNoteFunctions: true })).toBe(true);
        expect(meetingFunctionsOn({ meetingReadWhole: false, meetingNoteFunctions: true })).toBe(false);
        expect(meetingFunctionsOn({ meetingReadWhole: true, meetingNoteFunctions: false })).toBe(false);
        expect(meetingFunctionsOn({})).toBe(false);
    });
});

describe('the order follows what the meeting did', () => {
    const e = (kind: EntryKind, n: number): Entry[] => Array.from({ length: n }, (_, i) => ({ kind, text: `${kind} ${i}` }));
    it('opens a decision meeting with decisions, however many actions it had', () => {
        expect(orderFunctions([...e('action', 8), ...e('decision', 3), ...e('inform-point', 1)])[0]).toBe('decide');
    });
    it('opens a briefing with what was told', () => {
        expect(orderFunctions([...e('inform-point', 4), ...e('question', 1)])[0]).toBe('inform');
    });
    it('keeps the default order on a tie', () => {
        expect(orderFunctions([])).toEqual([...FUNCTION_ORDER]);
    });
});

describe('the minutes by function', () => {
    const lean = leanMinutes(settled(), apartSections(settled(), { myNames: [], again: false, appendix: true, functions: true }), on);
    const text = lean.render(none);
    it('has a heading for each function used, and none for the rest', () => {
        expect(text).toContain('### Decided\n- The Nordic pump is bought for 4200 euros. (00:40)');
        expect(text).toContain('### Consulted');
        expect(text).toContain('### Informed');
        expect(text).not.toContain('### Follow-up');
        expect(text).not.toMatch(/### (Decisions|Open questions|Discussion|Risks)\b/);
    });
    it('tells a decision made elsewhere as information', () => {
        expect(text).toMatch(/### Informed[\s\S]*- Already decided: The budget is approved\. \(00:10\)/);
        expect(text.split('### Informed')[0]).not.toContain('The budget is approved');
    });
    it('puts the open question and the view under consulted', () => {
        expect(text).toMatch(/### Consulted\n(- .*\n)*- Who pays for the garden fence\? \(01:40\)/);
        expect(text).toMatch(/### Consulted[\s\S]*Cleo thinks a cheaper fence would do\./);
    });
    it('never lists a main action in the body', () => {
        expect(text).not.toContain('Stop using the old pump');
    });
    it('leaves out what a card shows, and drops a heading that is then empty', () => {
        const ids = lean.items.filter((i) => i.kind === 'decision' && i.text.includes('Nordic')).map((i) => i.id);
        expect(lean.render(new Set(ids))).not.toContain('Nordic pump');
        expect(lean.render(new Set(ids))).toContain('Already decided');
    });
    it('lists a small follow-up under follow-up with its owner', () => {
        const small = settled({ actions: [...RAW.actions, { text: 'Send the slides.', owner: 'Ben', quote: 'We take the Nordic pump for 4200 euros', source_timecodes: ['00:40'], state: 'agreed', weight: 'small', serves: [] }] });
        const out = leanMinutes(small, apartSections(small, { myNames: [], again: false, appendix: true, functions: true }), on).render(none);
        expect(out).toContain('### Follow-up\n- Ben: Send the slides. (00:40)');
        expect(out).not.toContain('### Smaller follow-ups');
    });
    it('is unchanged without functions', () => {
        const plain = leanMinutes(settled(), '').render(none);
        expect(plain).toContain('### Decisions');
        expect(leanMinutes(settled(), '').outline).toEqual([]);
    });
});

describe('the agenda line', () => {
    const lean = leanMinutes(settled(), '', on);
    it('says what became of each point, from the items, strongest first', () => {
        expect(lean.outline[0]).toBe('**Agenda:** Pump replacement: decided (00:40) · Budget: discussed (00:10) · Garden fence: open (01:40) · Parking: no record');
    });
    it('never says a point was not discussed', () => {
        expect(lean.outline.join(' ')).not.toMatch(/not discussed/i);
    });
    it('ignores a number outside the agenda', () => {
        const out = agendaOutcomes(['A point'], [{ kind: 'decision', text: 'x', agenda: 7 }]);
        expect(out).toEqual([{ point: 'A point', status: 'none' }]);
        expect(agendaLine([])).toBe('');
    });
    it('is under the subtitle, on one line, without block markers', () => {
        const g = renderSectionsGlance({ schemaVersion: 2, subtitle: 'Pump chosen.', sections: [] } as never, 'w1', true, ['**Agenda:** A: open\n<!-- x -->']);
        expect(g).toContain('Pump chosen.\n\n**Agenda:** A: open  x \n\n');
    });
});

describe('the agenda line counts what the body leaves out', () => {
    it('keeps a point linked to its own agenda item when another line holds its words', () => {
        const s = settled({ notable_points: [{ text: 'The Nordic pump is bought', agenda_item_ref: 4 }], open_questions: [], risks: [] });
        const lean = leanMinutes(s, '', on);
        expect(lean.render(none)).not.toMatch(/- The Nordic pump is bought\n/);
        expect(lean.outline[0]).toContain('Parking: discussed');
    });
});

describe('how the meeting went', () => {
    const at = (m: number): string => `${m}:00`;
    /** Four items spread over the minutes `from`..`to` */
    const run = (kind: EntryKind, from: number, to: number, n = 4): Entry[] => Array.from({ length: n }, (_, i) => ({ kind, text: 'x', at: at(from + Math.floor(((to - from) * i) / n)) }));
    it('names the parts of a meeting that has a clear shape', () => {
        const entries = [...run('inform-point', 1, 14), ...run('question', 16, 29), ...run('decision', 31, 44)];
        expect(shapeLine(entries, 45 * 60)).toBe('**How it went:** updates 0–15 min · discussion 15–30 min · decisions 30–45 min');
    });
    it('says nothing about a short meeting, one with few timed items, or one thing throughout', () => {
        expect(shapeLine(run('decision', 1, 9), 10 * 60)).toBe('');
        expect(shapeLine([...run('inform-point', 1, 29, 3), ...run('question', 31, 59, 2)], 60 * 60)).toBe('');
        expect(shapeLine(run('inform-point', 1, 58, 12), 60 * 60)).toBe('');
    });
    it('calls a stretch that is not clearly one thing mixed, and does not drop the line', () => {
        // Four parts; the third holds two updates and two next steps, and neither neighbour would make it clearly one thing
        const entries = [...run('inform-point', 1, 14), ...run('question', 16, 29), ...run('inform-point', 31, 44, 2), ...run('next', 31, 44, 2), ...run('decision', 46, 59)];
        expect(shapeLine(entries, 60 * 60)).toBe('**How it went:** updates 0–15 min · discussion 15–30 min · mixed 30–45 min · decisions 45–60 min');
    });
    it('joins an unclear stretch to a neighbour only when the joined stretch is clearly one thing', () => {
        // The second part has no item at all and has updates on both sides: the three parts are one stretch of updates
        const entries = [...run('inform-point', 1, 14), ...run('inform-point', 31, 44), ...run('question', 46, 59)];
        expect(shapeLine(entries, 60 * 60)).toBe('**How it went:** updates 0–45 min · discussion 45–60 min');
        // A part of one update and one question next to updates: the update agrees with its neighbour, the stretch is still mostly updates
        const lean = [...run('inform-point', 1, 29, 8), ...run('inform-point', 31, 44, 1), ...run('question', 31, 44, 1), ...run('question', 46, 59)];
        expect(shapeLine(lean, 60 * 60)).toBe('**How it went:** updates 0–45 min · discussion 45–60 min');
    });
    it('does not give an unclear stretch the name of a neighbour that outweighs it', () => {
        const entries = [...run('inform-point', 1, 29, 8), ...run('question', 31, 59, 2), ...run('decision', 31, 59, 2)];
        expect(shapeLine(entries, 60 * 60)).toBe('**How it went:** updates 0–30 min · mixed 30–60 min');
    });
    it('does not name a stretch from a single item', () => {
        const entries = [...run('inform-point', 1, 29, 8), ...run('question', 31, 44, 1), ...run('decision', 46, 59, 1)];
        expect(shapeLine(entries, 60 * 60)).toBe('**How it went:** updates 0–30 min · mixed 30–60 min');
    });
    it('does not name a stretch in which nothing was said', () => {
        const entries = [...run('inform-point', 1, 29, 8), ...run('question', 46, 59)];
        expect(shapeLine(entries, 60 * 60)).toBe('**How it went:** updates 0–30 min · discussion 45–60 min');
    });
    it('leaves the line out when little of the meeting would be clear', () => {
        const mixed = [...run('inform-point', 1, 58), ...run('decision', 1, 58), ...run('question', 1, 58)];
        expect(shapeLine(mixed, 60 * 60)).toBe('');
        // Only the first quarter is clear
        expect(shapeLine([...run('inform-point', 1, 14), ...run('inform-point', 16, 59, 3), ...run('decision', 16, 59, 3), ...run('question', 16, 59, 3)], 60 * 60)).toBe('');
    });
    it('does not count main actions, which are always timed', () => {
        const entries = [...run('inform-point', 1, 29, 8), ...run('action', 31, 59, 8)];
        expect(shapeLine(entries, 60 * 60)).toBe('');
    });
    it('says nothing when fewer than half of the items could be placed', () => {
        const unplaced: Entry[] = Array.from({ length: 10 }, () => ({ kind: 'inform-point', text: 'x' }));
        const entries = [...run('inform-point', 1, 14), ...run('question', 31, 44), ...unplaced];
        expect(shapeLine(entries, 45 * 60)).toBe('');
        expect(shapeLine(entries.slice(0, 8).concat(unplaced.slice(0, 4)), 45 * 60)).not.toBe('');
    });
    it('rounds the minutes so the line does not look more exact than it is', () => {
        const entries = [...run('inform-point', 1, 15, 6), ...run('question', 17, 31, 6), ...run('decision', 33, 47, 6), ...run('question', 49, 62, 6)];
        const line = shapeLine(entries, 63 * 60);
        expect(line).toMatch(/^\*\*How it went:\*\* /);
        for (const m of line.matchAll(/(\d+)–(\d+) min/g)) { expect(Number(m[1]) % 5).toBe(0); expect(Number(m[2]) % 5).toBe(0); }
    });
});

describe('the prompt asks what the meeting did only when on', () => {
    const base = { minutesStyle: 'standard' as const, outputLanguage: 'English', evidence: true as const, meaning: true as const };
    it('adds the section and the fields', () => {
        const p = getStyleSystemPrompt({ ...base, functions: true });
        expect(p).toContain(FUNCTIONS_SECTION);
        expect(p).toContain('"made": "here | elsewhere"');
        expect(p).toContain('"function": "inform | consult"');
        expect(p).toContain('{ "id": "Q1", "agenda_item_ref": null,');
    });
    // Fingerprints of the prompt as main built it before this feature (2026-12-18, taken from origin/main's own code).
    // A change here changes what every meeting sends: update them only on purpose.
    const BEFORE: Array<[string, object, string]> = [
        ['smart-brevity', {}, '9056321cff927bcf'], ['smart-brevity', { evidence: true }, '48d9de6a21ea540e'], ['smart-brevity', { evidence: true, meaning: true }, '5e8137d6f6d6b160'], ['smart-brevity', { useGTD: true, dualOutput: true }, 'bb794ee871358122'],
        ['standard', {}, '7d89514ff9497ecd'], ['standard', { evidence: true }, 'e19ba6758814a994'], ['standard', { evidence: true, meaning: true }, 'dc9a5b9d764c359e'], ['standard', { useGTD: true, dualOutput: true }, '9fe942bdb5e21cf4'],
        ['detailed', {}, '0514f58855fca544'], ['detailed', { evidence: true }, 'bbc1a31dd50a5567'], ['detailed', { evidence: true, meaning: true }, '770d2c300d787f24'], ['detailed', { useGTD: true, dualOutput: true }, '51a639ec8e808314'],
        ['guided', {}, '48911d00a540b6bf'], ['guided', { evidence: true }, '56fade5076948f1d'], ['guided', { evidence: true, meaning: true }, '034fd1a56efbfbd4'], ['guided', { useGTD: true, dualOutput: true }, '3be192447a07bfe8'],
    ];
    it.each(BEFORE)('is byte for byte what it was without it: %s %j', (minutesStyle, extra, hash) => {
        for (const functions of [undefined, false]) {
            const prompt = getStyleSystemPrompt({ minutesStyle, outputLanguage: 'English', ...extra, ...(functions === undefined ? {} : { functions }) } as never);
            expect(createHash('sha256').update(prompt).digest('hex').slice(0, 16)).toBe(hash);
        }
    });
    it('asks every field in every style, in the schema itself', () => {
        for (const minutesStyle of ['smart-brevity', 'standard', 'detailed', 'guided'] as const) {
            const p = getStyleSystemPrompt({ ...base, minutesStyle, functions: true });
            for (const field of [FUNCTIONS_SECTION, '"made": "here | elsewhere"', '"function": "inform | consult"', '{ "id": "R1", "agenda_item_ref": null,', '{ "id": "Q1", "agenda_item_ref": null,']) expect(p).toContain(field);
        }
        expect(getStyleSystemPrompt({ ...base, evidence: undefined, functions: true } as never)).not.toContain('WHAT THE MEETING DID');
    });
});

describe('the agenda file named in the note', () => {
    it('is set in the opening frontmatter and read back', () => {
        const note = '---\naio-meeting-id: m1\n---\n# Talk\n';
        const named = withAgendaPath(note, 'Meetings/Agenda 2026.pdf')!;
        expect(named).toBe('---\naio-meeting-id: m1\naio-agenda: "[[Meetings/Agenda 2026.pdf]]"\n---\n# Talk\n');
        expect(agendaPathOf(named)).toBe('Meetings/Agenda 2026.pdf');
        expect(agendaPathOf(withAgendaPath(named, 'Other.docx')!)).toBe('Other.docx');
        expect(withAgendaPath(named, 'Other.docx')!.match(/aio-agenda/g)).toHaveLength(1);
    });
    it('keeps every other value and every file name as it is', () => {
        const note = '---\ntitle: "A---B"\naio-agenda: "[[Old.md]]"\ntags: [x]\n---\nBody ---\n';
        for (const path of ['Meetings/$& Budget.md', "Plans/$' and $$.pdf", 'Meetings/2026..2027.md']) {
            const named = withAgendaPath(note, path);
            expect(named).toBe(`---\ntitle: "A---B"\naio-agenda: "[[${path}]]"\ntags: [x]\n---\nBody ---\n`);
            expect(agendaPathOf(named!)).toBe(path);
        }
    });
    it('stores no path it could not read back', () => {
        for (const path of ['../x.pdf', 'a/../b.pdf', 'a]]b.pdf', 'a|b.pdf', ' a.pdf', '']) expect(withAgendaPath('---\nx: 1\n---\n', path)).toBeNull();
    });
    it('reads nothing outside the frontmatter, or a path that leaves the vault', () => {
        expect(agendaPathOf('# Talk\naio-agenda: "[[x.pdf]]"\n')).toBeNull();
        expect(agendaPathOf('---\naio-agenda: "[[../x.pdf]]"\n---\n')).toBeNull();
    });
    it('takes one point per line of the agenda, and refuses a file that is no agenda', () => {
        const doc = (lines: string[]): ReadDocument => ({ kind: 'docx', places: [{ n: 1, title: 'Agenda', parts: lines.map((text) => ({ kind: 'text', text })) }] } as unknown as ReadDocument);
        const points = agendaPointsOf(doc(['1. Budget', '2. Roles']));
        expect(points.ok && points.value.length).toBeGreaterThanOrEqual(2);
        const long = agendaPointsOf(doc(Array.from({ length: 60 }, (_, i) => `${i + 1}. Point ${i}`)));
        expect(long.ok).toBe(false);
    });
    it('takes the numbered points of an agenda, not its notes, the bullets under a point or a table', () => {
        const text = [
            'Team meeting agenda', 'Purpose', 'Agree what is needed before the release. Other work is listed for awareness.',
            '1. Release scope', '• Confirm which changes are needed.', '• Name who approves', 'them.', '2.', 'Access',
            '• All access is by group.', '3. Support', '• Confirm who owns support.', 'Other team', '• Validate the workflow.',
            ...Array.from({ length: 40 }, (_, i) => `Topic ${i}  Owner  TBD`),
        ].join('\n');
        const pdf = { kind: 'pdf', places: [{ n: 1, title: '', parts: [{ kind: 'text', text }] }] } as unknown as ReadDocument;
        expect(agendaPointsOf(pdf)).toEqual({ ok: true, value: ['Release scope', 'Access', 'Support', 'Validate the workflow.'] });
        const docx = (text: string): ReadDocument => ({ kind: 'docx', places: [{ n: 1, title: 'Agenda', parts: [{ kind: 'text', text }] }] } as unknown as ReadDocument);
        expect(agendaPointsOf(docx('• Budget\n• Roles'))).toEqual({ ok: true, value: ['Budget', 'Roles'] });
        const table = Array.from({ length: 40 }, (_, i) => `Topic ${i}  Owner  TBD`).join('\n');
        expect(agendaPointsOf(docx(`Purpose\nAgree the release.\n1. Budget\n2. Roles\n${table}`))).toEqual({ ok: true, value: ['Budget', 'Roles'] });
        expect(agendaPointsOf(docx('Budget\nRoles'))).toEqual({ ok: true, value: ['Agenda', 'Budget', 'Roles'] });
        expect(agendaPointsOf(docx('• Budget\n1. Revenue\n2. Costs\n• Hiring'))).toEqual({ ok: true, value: ['Budget', 'Hiring'] });
        // Where the text does not show that a list is inside another, every item may be a point and is kept.
        expect(agendaPointsOf(docx('1. Budget\n2. Roles\n• Any other business'))).toEqual({ ok: true, value: ['Budget', 'Roles', 'Any other business'] });
        expect(agendaPointsOf(docx('Notes\n1. Release\n• Who signs off\n• When'))).toEqual({ ok: true, value: ['Release', 'Who signs off', 'When'] });
        // Details under the last point, once the pattern is set; a list after a heading of its own is kept.
        expect(agendaPointsOf(docx('1. A\n• a1\n2. B\n• b1\nOther team\n• Validate'))).toEqual({ ok: true, value: ['A', 'B', 'Validate'] });
    });
});

describe('a risk keeps its agenda point', () => {
    it('whatever id the model gave it', () => {
        const s = settled({ decisions: [], actions: [], notable_points: [], open_questions: [], risks: [{ id: 'RISK-9', text: 'Parking may run out.', agenda_item_ref: 4 }] });
        expect(leanMinutes(s, '', on).outline[0]).toContain('Parking: discussed');
    });
});
