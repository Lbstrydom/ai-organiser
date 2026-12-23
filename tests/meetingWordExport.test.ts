/**
 * Word export of meeting and voice notes: what is in the file, what is left out and named, how it is saved, and that nothing is offered
 * while the feature is off. The file is checked by unzipping it and reading the XML Word reads.
 */
import type { TFile } from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { MarkdownView, Platform, createTFile, mockNotices } from './mocks/obsidian';

const desktop = vi.hoisted(() => ({ dialog: null as null | ((o: { defaultPath: string }) => Promise<{ canceled: boolean; filePath?: string }>), written: [] as string[], writeFails: false, links: {} as Record<string, string> }));
vi.mock('../src/utils/desktopRequire', async () => {
    const path = (await import('path')).win32;
    return {
        getPath: () => path,
        getFs: () => ({ realpathSync: { native: (p: string) => { const to = desktop.links[p]; if (!to) throw new Error('ENOENT'); return to; } }, writeFileSync: (p: string) => { if (desktop.writeFails) throw new Error('EBUSY'); desktop.written.push(p); } }),
        desktopRequire: () => (desktop.dialog ? { dialog: { showSaveDialog: desktop.dialog } } : undefined),
    };
});

/** The window of these tests: it takes nothing out, asks for the details and saves at once */
const share = vi.hoisted(() => ({ leftOut: '', main: '', opened: 0, done: Promise.resolve(false) }));
vi.mock('../src/ui/modals/ShareMeetingModal', () => ({
    ShareMeetingModal: class {
        constructor(_app: unknown, private readonly o: ShareMeetingOptions) {}
        open(): void {
            share.leftOut = this.o.leftOut;
            share.main = this.o.main;
            share.opened++;
            share.done = this.o.run('word', selected(this.o.snapshot, { details: true, out: new Set() }));
        }
    },
}));

import { currentNoteText, documentSizes, leftOutText, shareLabels } from '../src/commands/meetingWordExport';
import { openShareMeeting } from '../src/commands/shareMeetingCommand';
import type { ShareMeetingOptions } from '../src/ui/modals/ShareMeetingModal';
import { registerMinutesCommands } from '../src/commands/minutesCommands';
import { setActiveProtection } from '../src/core/protectedPaths';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { selected, shareSnapshot, type ShareLabels } from '../src/services/meetingPipeline/shareVersion';
import type AIOrganiserPlugin from '../src/main';
import { columnWidths, generateMeetingDocx, xmlSafe } from '../src/services/export/meetingDocxGenerator';
import { inlineRuns, parseMeetingDocument, plainText, MAX_NOTE_CHARS, type MeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { renderNoteBody, ACTIONS_GUIDANCE, type BriefMeetingContent, type NoteContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import { buildBrief, type BriefInput, type Row } from '../src/services/meetingPipeline/execBrief';
import { planWrite } from '../src/services/meetingPipeline/meetingNoteWriter';

const ID = '00000000-0000-4000-8000-000000000001';
const front = (kind: 'meeting' | 'voice', recorded = '2026-12-10'): string => `---\naio-meeting-id: ${ID}\naio-note-type: ${kind}\nsource: plaud\nrecorded: ${recorded}\n---\n`;
let n = 0;
const note = (c: NoteContent, over: { above?: string; end?: string } = {}): string => `${front(c.kind)}\n# Budget review\n\n${over.above ?? ''}![[Recordings/x.mp3]]\n\n${renderNoteBody(c, {
    writeId: 'w1', myNames: ['Louis Strydom'], newId: () => `a${String(n++).padStart(5, '0')}`, transcriptPath: 'AI Organiser/Transcripts/x.md',
})}${over.end ?? ''}`;

const ACTIONS = [
    { text: 'Send the revised numbers', owner: 'Louis', due: '2026-12-15', at: '02:10' },
    { text: 'Check the tariff', owner: 'Anna' },
    { text: 'Book a room', owner: '' },
];
const MINUTES = '## Discussion\n\nThe **budget** was discussed (14:30).\n\nLunch was at (12:30)\n\n- First point\n    - Nested point\n- Second point\n\n1. One\n2. Two\n\nBetween\n\n1. Again\n\n| Item | Cost |\n|---|---|\n| Pump \\| valve | **12** |\n\n### Risk\n\nLate delivery.';
const CLASSIC: NoteContent = { kind: 'meeting', minutes: MINUTES, actions: ACTIONS, glance: { purpose: 'Agree the budget', coreIssue: 'Costs rose', keyFacts: [{ text: 'Costs rose by 5%', at: '01:20' }], options: ['Wait'], nextSteps: ['Decide on Friday'] } };
const CARDS: NoteContent = {
    kind: 'meeting', minutes: MINUTES, actions: ACTIONS,
    glance: {
        schemaVersion: 2, subtitle: 'A tight year', sections: [
            { kind: 'decision', heading: 'Go with two phases', tag: 'Decision', at: '03:00', points: ['Phase one in May'] },
            { kind: 'figures', heading: 'Numbers', at: '04:00', figures: [{ label: 'capex', value: '12 MEUR', at: '04:01' }, { label: 'opex', from: '3', to: '4', at: '1:04:02' }] },
            { kind: 'options', heading: 'Ways forward', at: '05:00', options: [{ name: 'Wait', pros: ['Cheap'], cons: ['Slow'] }, { name: 'Buy', pros: ['Fast'], cons: [] }] },
            { kind: 'sequence', heading: 'Plan', at: '06:00', steps: [{ title: 'Design', detail: 'in March' }, { title: 'Build' }] },
            { kind: 'quote', at: '07:00', text: 'We cannot wait', speaker: 'Anna' },
        ],
    },
};
const VOICE: NoteContent = { kind: 'voice', summary: 'Thoughts on the pilot', ideas: ['Try it in Vaasa'], actions: [{ text: 'Call Bob', owner: '' }] };

const read = (text: string, kind: 'meeting' | 'voice' = 'meeting'): MeetingDocument => {
    const r = parseMeetingDocument(text, { kind, basename: '2026-12-10 Budget review', myNames: ['Louis Strydom'] });
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
const t = en.meetingPipeline;
const LABELS: ShareLabels = {
    ...shareLabels({ t: en } as never),
    formatDate: (iso) => `<${iso}>`,
};
/** All of the note, topics and details included, as it goes out */
const whole = (doc: MeetingDocument): MeetingDocument => selected(shareSnapshot(doc, LABELS), { details: true, out: new Set() });
const unzip = async (bytes: ArrayBuffer | Uint8Array, part = 'word/document.xml'): Promise<string> => (await (await JSZip.loadAsync(bytes)).file(part)!.async('string'));
const xmlOf = async (text: string, kind: 'meeting' | 'voice' = 'meeting'): Promise<string> => {
    const r = await generateMeetingDocx(whole(read(text, kind)), { labels: LABELS });
    if (!r.ok) throw new Error(r.error);
    return unzip(r.value);
};
/** The text a reader sees, one paragraph per line */
const visible = (xml: string): string => xml.split('</w:p>').map((p) => [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('')).join('\n').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const MARKUP = [/\^aio-/, /\[due::/, /\[at::/, /\[!/, /<!--/, /\[\[/, /\*\*/, /\[ \]/, /Full transcript/, /x\.mp3/, new RegExp(ACTIONS_GUIDANCE.slice(0, 15))];

describe('what is in the file', () => {
    it('a classic meeting note: every section, no markup, no recording times', async () => {
        const seen = visible(await xmlOf(note(CLASSIC)));
        for (const s of ['Budget review', '<2026-12-10>', 'At a glance', 'Purpose', 'Agree the budget', 'Costs rose by 5%', 'Decide on Friday', 'Actions', 'Send the revised numbers', 'Louis Strydom', 'Anna', 'Needs an owner', '(due <2026-12-15>)', 'Detailed minutes', 'Discussion', 'Nested point', 'Pump | valve', 'Risk']) expect(seen).toContain(s);
        for (const m of MARKUP) expect(seen).not.toMatch(m);
        expect(seen).not.toContain('(01:20)');
        // A time of day in the minutes is the meeting's, not the recording's.
        expect(seen).toContain('discussed (14:30).');
        expect(seen).toContain('Lunch was at (12:30)');
    });

    it('topic cards: boxes, nested options, steps and the quote, without times', async () => {
        const doc = read(note(CARDS));
        const glance = doc.sections[0];
        expect(glance.id === 'glance' && glance.blocks.filter((b) => b.type === 'box').map((b) => b.type === 'box' && b.tone)).toEqual(['aio-decision', 'aio-figures', 'aio-options', 'aio-sequence', 'aio-quote']);
        const seen = visible(await xmlOf(note(CARDS)));
        for (const s of ['A tight year', 'Go with two phases · Decision', 'Phase one in May', '12 MEUR · capex', '3 → 4 · opex', 'Wait', 'Pro: Cheap', 'Con: Slow', 'Design — in March', '"We cannot wait"', '— Anna']) expect(seen).toContain(s);
        for (const m of [...MARKUP, /\(0\d:\d\d\)|\(1:04/]) expect(seen).not.toMatch(m);
    });

    it('a voice note: summary, ideas and actions without a person', async () => {
        const seen = visible(await xmlOf(note(VOICE), 'voice'));
        for (const s of ['Summary', 'Thoughts on the pilot', 'Ideas and points', 'Try it in Vaasa', 'Call Bob']) expect(seen).toContain(s);
        expect(seen).not.toContain('Needs an owner');
    });

    it('the person\'s edits count: ticked, moved and changed actions, and "done" only then', async () => {
        const plain = note(CLASSIC);
        expect(visible(await xmlOf(plain))).not.toContain('done');
        const edited = plain.replace('- [ ] Check the tariff', '- [x] Check the new tariff').replace('### Anna', '### Bob');
        const doc = read(edited);
        const actions = doc.sections.find((s) => s.id === 'actions');
        expect(actions?.id === 'actions' && actions.actions.map((a) => [a.owner, plainText(a.runs), a.done])).toEqual([['Louis Strydom', 'Send the revised numbers', false], ['Bob', 'Check the new tariff', true], ['Unassigned', 'Book a room', false]]);
        const seen = visible(await xmlOf(edited));
        expect(seen).toContain('Bob\nCheck the new tariff (done)');
    });

    it('sections keep the note\'s order', () => {
        const text = `${front('meeting')}# T\n\n## Detailed minutes\n\nText\n\n## Actions\n\n### Anna\n- [ ] Do it\n\n## At a glance\n\nShort\n`;
        expect(read(text).sections.map((s) => s.id)).toEqual(['minutes', 'actions', 'glance']);
    });

    it('a line of inline code between three backticks opens no code block, so what follows is still read', () => {
        const text = `${front('meeting')}# T\n\n## At a glance\n\n\`\`\`npm test\`\`\` is how to try it\n\n## Actions\n\n### Anna\n- [ ] Do it\n\n## Detailed minutes\n\n\`\`\`\n## Actions\n\`\`\`\n`;
        const doc = read(text);
        expect(doc.sections.map((s) => s.id)).toEqual(['glance', 'actions', 'minutes']);
        const glance = doc.sections[0];
        expect(glance.id === 'glance' && glance.blocks.map((b) => b.type)).toEqual(['paragraph']);
        const minutes = doc.sections[2];
        expect(minutes.id === 'minutes' && minutes.blocks).toEqual([{ type: 'code', lines: ['## Actions'] }]);
    });

    it('lists: levels are kept, every numbered list starts at its own first number', async () => {
        const minutes = read(note(CLASSIC)).sections.find((s) => s.id === 'minutes');
        const items = minutes?.id === 'minutes' ? minutes.blocks.flatMap((b) => (b.type === 'item' ? [b] : [])) : [];
        expect(items.map((i) => [plainText(i.runs), i.level, i.ordered])).toEqual([['First point', 0, false], ['Nested point', 1, false], ['Second point', 0, false], ['One', 0, true], ['Two', 0, true], ['Again', 0, true]]);
        expect(items[3].list).toBe(items[4].list);
        expect(items[5].list).not.toBe(items[3].list);
        const r = await generateMeetingDocx(whole(read(`${front('meeting')}# T\n\n## Detailed minutes\n\n1. a\n\ntext\n\n4. b\n`)), { labels: LABELS });
        const numbering = r.ok ? await unzip(r.value, 'word/numbering.xml') : '';
        expect(numbering).toContain('<w:start w:val="4"/>');
    });

    it('a date that is not one is not shown, and the file name gives the title when the heading is gone', () => {
        const doc = read(`${front('meeting', '2026-02-31')}## Detailed minutes\n\nText\n`);
        expect(doc.date).toBeUndefined();
        expect(doc.title).toBe('Budget review');
    });

    it('characters Word cannot read are dropped, real emoji are kept', async () => {
        expect(xmlSafe('a\u0000b\u000Bc\uD83D d\uDE00 \uD83D\uDE00\tend\uFFFF')).toBe('abc d \uD83D\uDE00\tend');
        const xml = await xmlOf(note({ ...CLASSIC, minutes: 'Bad \u0001 text \uD83D and <tag> & "more"' }));
        // eslint-disable-next-line no-control-regex -- looking for exactly these
        expect(xml).not.toMatch(/[\u0000-\u0008]/);
        expect(visible(xml)).toContain('and <tag> & "more"');
    });
});

describe('how it looks', () => {
    const sizes = (xml: string): Set<string> => new Set([...xml.matchAll(/<w:sz w:val="(\d+)"/g)].map((m) => m[1]));

    it('the untouched slide size becomes a document size; a chosen size and a brand are kept', () => {
        const floor = { table: 12 };
        expect(documentSizes({ exportFontSize: DEFAULT_SETTINGS.exportFontSize, onBrandByDefault: false }, { fontSize: 14, minFont: floor })).toEqual({ fontSize: 11 });
        expect(documentSizes({ exportFontSize: 16, onBrandByDefault: false }, { fontSize: 16, minFont: floor })).toEqual({ fontSize: 16 });
        expect(documentSizes({ exportFontSize: 14, onBrandByDefault: true }, { fontSize: 14, minFont: floor })).toEqual({ fontSize: 14, tableMinFont: 12 });
    });

    it('tables are one point under the body, never under a brand minimum', async () => {
        expect([...sizes(await xmlOf(note(CLASSIC)))]).toEqual(['20']);
        const r = await generateMeetingDocx(whole(read(note(CLASSIC))), { labels: LABELS, fontSize: 11, tableMinFont: 12 });
        expect([...sizes(r.ok ? await unzip(r.value) : '')]).toEqual(['24']);
    });

    it('columns follow their text and always fill the page width', () => {
        const row = (...cells: string[]) => cells.map((text) => [{ text }]);
        const w = columnWidths([row('ID', 'Decision', 'Owner'), row('D1', 'Team members volunteer for the packages on a voluntary basis and say so', 'Louis')], 9638, 110);
        expect(w.reduce((a, b) => a + b, 0)).toBe(9638);
        expect(w[0]).toBeLessThan(900);
        expect(w[1]).toBeGreaterThan(6000);
        const many = columnWidths([Array.from({ length: 12 }, () => [{ text: 'Averyveryverylongword' }])], 9638, 110);
        expect(many.reduce((a, b) => a + b, 0)).toBe(9638);
        expect(Math.min(...many)).toBeGreaterThan(0);
        expect(columnWidths([row('', '')], 100, 110).reduce((a, b) => a + b, 0)).toBe(100);
        // A cell with far more words than a call can take arguments
        expect(columnWidths([row('x '.repeat(300_000), 'y')], 1000, 110).reduce((a, b) => a + b, 0)).toBe(1000);
    });

    it('a day in the minutes reads like the other dates; what is not a real day stays as written', async () => {
        const text = visible(await xmlOf(`${front('meeting')}# T\n\n## Detailed minutes\n\n**Date:** 2026-12-15\n\n**Chair:** Anna\n\n| What | Due |\n|---|---|\n| a | 2027-01-05 |\n| b | 2026-02-31 |\n| c | by 2027-01-05 |\n`));
        expect(text).toContain('Date: <2026-12-15>');
        expect(text).toContain('<2027-01-05>');
        expect(text).toContain('\n2026-02-31');
        expect(text).toContain('by 2027-01-05');
    });

    it('has page numbers', async () => {
        const r = await generateMeetingDocx(whole(read(note(CLASSIC))), { labels: LABELS });
        const footer = r.ok ? await unzip(r.value, 'word/footer1.xml') : '';
        expect(footer).toContain('PAGE');
        expect(footer).toContain('NUMPAGES');
    });
});

describe('what is left out, and said', () => {
    it('the person\'s own sections, text above, text under Actions and text after the minutes block', async () => {
        const text = note(CLASSIC, { above: 'PRIVATE-above\n\n', end: '\nPRIVATE-after the block\n\n## My notes\n\nPRIVATE-section\n- [ ] PRIVATE-task\n\n# Other\n\nPRIVATE-other\n' })
            .replace('### Anna\n', '### Anna\nPRIVATE-under\n').replace('<!-- /aio:meeting-glance -->\n', '<!-- /aio:meeting-glance -->\nPRIVATE-glance\n');
        const doc = read(text);
        expect(doc.leftOut).toEqual([
            { where: 'above', heading: '' }, { where: 'under', heading: 'At a glance' }, { where: 'under', heading: 'Actions' },
            { where: 'under', heading: 'Detailed minutes' }, { where: 'section', heading: 'My notes' }, { where: 'section', heading: 'Other' },
        ]);
        expect(visible(await xmlOf(text))).not.toContain('PRIVATE');
        expect(leftOutText({ t: en } as AIOrganiserPlugin, doc.leftOut)).toBe('Left out, as it is not part of the meeting sections: the text above the summary, your own text under "At a glance", your own text under "Actions", and 3 more.');
    });

    it('an untouched note leaves nothing out', () => {
        for (const c of [CLASSIC, CARDS]) expect(read(note(c)).leftOut).toEqual([]);
        expect(read(note(VOICE), 'voice').leftOut).toEqual([]);
    });

    it('a second Actions section, a task in another section and a task in code never become actions', () => {
        const doc = read(`${front('meeting')}# T\n\n## Actions\n\n- [ ] Real\n\`\`\`\n- [ ] In code\n## Actions\n\`\`\`\n\n## Mine\n- [ ] Not this\n\n## Actions\n- [ ] Nor this\n`);
        const s = doc.sections[0];
        expect(doc.sections).toHaveLength(1);
        expect(s.id === 'actions' && s.actions.map((a) => plainText(a.runs))).toEqual(['Real']);
        expect(doc.leftOut).toEqual([{ where: 'under', heading: 'Actions' }, { where: 'section', heading: 'Mine' }, { where: 'section', heading: 'Actions' }]);
    });

    it('comments are private: closed ones go, one that never closes hides the rest and is reported', () => {
        const closed = read(`${front('meeting')}# T\n\n## Detailed minutes\n\nSeen %%secret%% text <!-- more\nsecret\n\`\`\`\n## Actions --> end\n`);
        expect(JSON.stringify(closed.sections)).not.toContain('secret');
        expect(JSON.stringify(closed.sections)).toContain('end');
        const open = read(`${front('meeting')}# T\n\n## Detailed minutes\n\nSeen\n\n%% secret\n\n## Actions\n- [ ] hidden\n`);
        expect(open.sections).toHaveLength(1);
        expect(open.leftOut).toEqual([{ where: 'hidden', heading: '' }]);
    });

    it('comment marks in code and escaped ones are text', () => {
        const doc = read(`${front('meeting')}# T\n\n## Detailed minutes\n\nUse \`%%keep%%\` and \`<!--\` here\n\nAlso \\%% this\n`);
        expect(doc.sections[0].id === 'minutes' && doc.sections[0].blocks.map((b) => b.type === 'paragraph' && plainText(b.runs))).toEqual(['Use %%keep%% and <!-- here', 'Also %% this']);
        expect(doc.leftOut).toEqual([]);
    });

    it('a heading moved above its opening marker changes nothing: text outside the markers stays out', () => {
        const doc = read(`${front('meeting')}# T\n\n## At a glance\n\n<!-- aio:meeting-glance write=w -->\nShort (12:03) ^aio-abc123\n<!-- /aio:meeting-glance -->\nPRIVATE\n`);
        expect(doc.sections).toEqual([{ id: 'glance', blocks: [{ type: 'paragraph', runs: [{ text: 'Short' }] }] }]);
        expect(doc.leftOut).toEqual([{ where: 'under', heading: 'At a glance' }]);
    });

    it('a heading typed inside the minutes block: what follows stays out, and the cut section is named', () => {
        const doc = read(note(CLASSIC).replace('### Risk', '## My thoughts'));
        expect(JSON.stringify(doc.sections)).not.toContain('Late delivery');
        expect(doc.leftOut).toEqual([{ where: 'section', heading: 'My thoughts' }, { where: 'under', heading: 'Detailed minutes' }]);
    });

    it('an emptied block is still a block: text after its closing marker stays out', () => {
        for (const inside of ['', '\n<!-- a comment -->']) {
            const doc = read(`${front('meeting')}# T\n\n## At a glance\n\n<!-- aio:meeting-glance write=w -->${inside}\n<!-- /aio:meeting-glance -->\nPRIVATE\n\n## Detailed minutes\n\nText\n`);
            expect(doc.sections.map((s) => s.id)).toEqual(['minutes']);
            expect(doc.leftOut).toEqual([{ where: 'under', heading: 'At a glance' }]);
        }
    });

    it('a callout of any name gets a colour Word can read', async () => {
        const xml = await xmlOf(`${front('meeting')}# T\n\n## Detailed minutes\n\n> [!constructor] One\n> a\n\ntext\n\n> [!__proto__] Two\n> b\n`);
        expect(visible(xml)).toContain('Two');
        expect([...xml.matchAll(/w:color="([^"]*)"|<w:color w:val="([^"]*)"/g)].map((m) => m[1] ?? m[2]).filter((c) => !/^([0-9A-F]{6}|auto)$/i.test(c))).toEqual([]);
        expect(xml).toContain('5F6368');
    });

    it('without its markers a section runs to the next heading', () => {
        const doc = read(`${front('meeting')}# T\n\n## Detailed minutes\n\nText\n\nMore\n`);
        expect(doc.sections[0].id === 'minutes' && doc.sections[0].blocks).toHaveLength(2);
        expect(doc.leftOut).toEqual([]);
    });

    it('nothing to export yet, and a note that is too long, say so', () => {
        const at = { kind: 'meeting' as const, basename: 'x', myNames: [] };
        expect(parseMeetingDocument(`${front('meeting')}# T\n\n![[a.mp3]]\n`, at)).toEqual({ ok: false, error: 'meeting-word-empty' });
        expect(parseMeetingDocument('x'.repeat(MAX_NOTE_CHARS + 1), at)).toEqual({ ok: false, error: 'meeting-word-too-long' });
    });
});

describe('inline text', () => {
    it.each([
        ['a **bold** and *italic* b', [{ text: 'a ' }, { text: 'bold', bold: true }, { text: ' and ' }, { text: 'italic', italic: true }, { text: ' b' }]],
        ['***both***', [{ text: 'both', bold: true, italic: true }]],
        ['**a *b* c**', [{ text: 'a ', bold: true }, { text: 'b', bold: true, italic: true }, { text: ' c', bold: true }]],
        ['5 * 3 and 2*', [{ text: '5 * 3 and 2*' }]],
        ['snake_case_name and _it_', [{ text: 'snake_case_name and ' }, { text: 'it', italic: true }]],
        ['~~gone~~ ==kept==', [{ text: 'gone', strike: true }, { text: ' kept' }]],
        ['[[Folder/Note|Shown]] [[Folder/Note]] [site](https://x.y/a_(b)) ![alt](p.png)![[q.png]]', [{ text: 'Shown Note site' }]],
        ['`a*b*` \\*not\\* [x] a <b>c</b><br>d a < b', [{ text: 'a*b* *not* [x] a c d a < b' }]],
    ])('%s', (text, runs) => { expect(inlineRuns(text)).toEqual(runs); });

    it('costs grow with the length, not its square, whatever marker is never closed', () => {
        // The cost of one parse, from batches long enough for the clock; every input has to be accepted, or a refusal would look fast.
        const cost = (s: string): number => {
            const text = `## Detailed minutes\n\nstart ${s}`;
            const run = (times: number): number => {
                const from = performance.now();
                for (let i = 0; i < times; i++) {
                    const r = parseMeetingDocument(text, { kind: 'meeting', basename: 'x', myNames: [] });
                    if (!r.ok || r.value.sections.length !== 1) throw new Error('not parsed');
                }
                return performance.now() - from;
            };
            let times = 1;
            while (run(times) < 10) times *= 2;
            return Math.min(run(times), run(times), run(times)) / times;
        };
        for (const m of ['*a ', '_a ', '[a ', '[[a ', '`a ', '<a ', '(a ', '[a](b ', '==a ', ' ^a', '%%a%% ', '<!--a--> ', '%% a <!-- ', '<!-- a %% ', '`%%` ', '\\% ']) {
            const unit = Math.ceil(20_000 / m.length);
            expect(cost(m.repeat(unit * 8)) / cost(m.repeat(unit)), m).toBeLessThan(24);
        }
        // Own sections, every one named once.
        const own = (count: number): string => Array.from({ length: count }, (_, i) => `\n## Mine ${i}`).join('');
        expect(read(`## Detailed minutes\n\nText${own(3)}${own(2)}`).leftOut).toEqual([0, 1, 2].map((i) => ({ where: 'section', heading: `Mine ${i}` })));
        expect(cost(own(32_000)) / cost(own(4_000))).toBeLessThan(24);
    }, 60_000);

    it('deep nesting is drawn at a bounded depth', async () => {
        const list = Array.from({ length: 200 }, (_, i) => `${' '.repeat(i * 2)}- level ${i}`).join('\n');
        const quote = Array.from({ length: 200 }, (_, i) => `${'> '.repeat(i + 1)}[!note] deep ${i}`).join('\n');
        const text = `${front('meeting')}# T\n\n## Detailed minutes\n\n${list}\n\n${quote}\n`;
        const section = read(text).sections[0];
        const outer = section.id === 'minutes' ? section.blocks.find((b) => b.type === 'box') : undefined;
        const inner = outer?.type === 'box' ? outer.blocks.find((b) => b.type === 'box') : undefined;
        expect(inner?.type === 'box' && inner.blocks.every((b) => b.type === 'paragraph')).toBe(true);
        const seen = visible(await xmlOf(text));
        expect(seen).toContain('level 199');
        expect(seen).toContain('deep 199');
    });
});

// ---- the command --------------------------------------------------------------------------------------------------------------

interface World { plugin: AIOrganiserPlugin; created: string[]; path: string; commands: Map<string, { checkCallback?: (c: boolean) => boolean }>; taken: Set<string>; failCreate: boolean }
function world(text: string, over: { editor?: string; mode?: 'source' | 'preview'; on?: boolean } = {}): World {
    const path = '0 Inbox/2026-12-10 Budget review.md';
    const file = createTFile(path);
    file.parent = { path: '0 Inbox' } as never;
    const w: World = { plugin: null as never, created: [], path, commands: new Map(), taken: new Set(), failCreate: false };
    const view = new MarkdownView();
    view.file = file;
    view.editor = { getValue: () => over.editor ?? text };
    view.getMode = () => over.mode ?? 'source';
    const settings = { ...structuredClone(DEFAULT_SETTINGS), meetingMyNames: ['Louis Strydom'] };
    settings.featureFlags = { ...settings.featureFlags, 'plaud-import': over.on ?? true };
    w.plugin = {
        t: en, settings, addCommand: (c: { id: string; checkCallback?: (checking: boolean) => boolean }) => { w.commands.set(c.id, c); },
        app: {
            workspace: { getActiveFile: () => file, getLeavesOfType: () => (over.editor === undefined ? [] : [{ view }]) },
            vault: {
                cachedRead: () => Promise.resolve(text),
                adapter: { basePath: 'C:\\Vault' },
                getAbstractFileByPath: (p: string) => (w.created.includes(p) ? {} : null),
                createFolder: () => Promise.resolve(),
                createBinary: (p: string) => {
                    if (w.failCreate) return Promise.reject(new Error('disk full'));
                    if (w.taken.has(p)) return Promise.reject(new Error('File already exists.'));
                    w.created.push(p);
                    return Promise.resolve({});
                },
            },
        },
    } as unknown as AIOrganiserPlugin;
    return w;
}
const exportMeetingToWord = async (plugin: AIOrganiserPlugin): Promise<void> => { await openShareMeeting(plugin, 'word'); await share.done; };
const settle = async (): Promise<void> => { for (let i = 0; i < 200 && mockNotices.length === 0; i++) await new Promise((r) => setTimeout(r, 5)); };

describe('the command', () => {
    beforeEach(() => { mockNotices.length = 0; desktop.written = []; desktop.writeFails = false; desktop.links = {}; desktop.dialog = null; Platform.isMobile = false; setActiveProtection(null); });

    it('asks where to save, starting beside the note, and names the place; the window says what was left out', async () => {
        let asked = '';
        desktop.dialog = (o) => { asked = o.defaultPath; return Promise.resolve({ canceled: false, filePath: 'D:\\Out\\m.docx' }); };
        const w = world(note(CLASSIC, { end: '\n## My notes\n\nx\n' }));
        await exportMeetingToWord(w.plugin);
        expect(asked).toBe('C:\\Vault\\0 Inbox\\2026-12-10 Budget review.docx');
        expect(desktop.written).toEqual(['D:\\Out\\m.docx']);
        expect(w.created).toEqual([]);
        expect(mockNotices).toEqual(['Meeting exported to word: D:\\Out\\m.docx']);
        expect([share.leftOut, share.main]).toEqual(['Left out, as it is not part of the meeting sections: "My notes".', 'word']);
    });

    it('reads unsaved edits from an editing pane, and the file when the note is in Reading view', async () => {
        const at = (w: World): TFile => w.plugin.app.workspace.getActiveFile() as TFile;
        const editing = world('in the file', { editor: 'just typed' });
        expect(await currentNoteText(editing.plugin, at(editing))).toBe('just typed');
        const reading = world('in the file', { editor: 'out of date', mode: 'preview' });
        expect(await currentNoteText(reading.plugin, at(reading))).toBe('in the file');
    });

    it('cancel writes nothing and says nothing', async () => {
        desktop.dialog = () => Promise.resolve({ canceled: true });
        const w = world(note(CLASSIC));
        await exportMeetingToWord(w.plugin);
        expect([desktop.written, w.created, mockNotices]).toEqual([[], [], []]);
    });

    it('a dialog that breaks is an error, not a reason to save elsewhere', async () => {
        desktop.dialog = () => Promise.reject(new Error('broken'));
        const w = world(note(CLASSIC));
        await exportMeetingToWord(w.plugin);
        expect(mockNotices[0]).toContain('could not be saved');
        expect(w.created).toEqual([]);
    });

    it('never writes over a note or another kind of file', async () => {
        for (const filePath of ['D:\\Vault\\note.md', 'D:\\board.canvas', 'D:\\noext']) {
            mockNotices.length = 0;
            desktop.dialog = () => Promise.resolve({ canceled: false, filePath });
            await exportMeetingToWord(world(note(CLASSIC)).plugin);
            expect(mockNotices[0]).toContain('.docx');
        }
        // A .docx name that is really a link to a note
        desktop.links = { 'D:\\m.docx': 'D:\\Vault\\note.md' };
        desktop.dialog = () => Promise.resolve({ canceled: false, filePath: 'D:\\m.docx' });
        mockNotices.length = 0;
        await exportMeetingToWord(world(note(CLASSIC)).plugin);
        expect(mockNotices[0]).toContain('.docx');
        expect(desktop.written).toEqual([]);
    });

    it('checks the name it really writes, not only the first one', async () => {
        Platform.isMobile = true;
        const w = world(note(CLASSIC));
        await exportMeetingToWord(w.plugin);
        setActiveProtection(() => ({ protectedFolders: [w.created[0].replace('.docx', ' (2).docx')] }) as never);
        await exportMeetingToWord(w.plugin);
        expect(w.created).toHaveLength(1);
        expect(mockNotices[1]).toContain('protected folder');
    });

    it('a file open in Word gives guidance, and the next export works', async () => {
        desktop.dialog = () => Promise.resolve({ canceled: false, filePath: 'D:\\m.docx' });
        desktop.writeFails = true;
        const w = world(note(CLASSIC));
        await exportMeetingToWord(w.plugin);
        expect(mockNotices[0]).toContain('could not be saved');
        expect(w.created).toEqual([]);
        desktop.writeFails = false;
        await exportMeetingToWord(w.plugin);
        expect(desktop.written).toHaveLength(1);
    });

    it('a protected folder is refused in the dialog and in the vault', async () => {
        setActiveProtection(() => ({ protectedFolders: ['Courses', 'AI-Organiser'] }) as never);
        desktop.dialog = () => Promise.resolve({ canceled: false, filePath: 'c:\\vault\\courses\\m.docx' });
        const w = world(note(CLASSIC));
        await exportMeetingToWord(w.plugin);
        expect(desktop.written).toEqual([]);
        expect(mockNotices[0]).toContain('protected folder');
        desktop.dialog = null;
        await exportMeetingToWord(w.plugin);
        expect(w.created).toEqual([]);
        expect(mockNotices[1]).toContain('protected folder');
    });

    it('a protected folder is refused when it is reached through a link', async () => {
        setActiveProtection(() => ({ protectedFolders: ['Courses'] }) as never);
        desktop.links = { 'C:\\Vault': 'D:\\Real', 'E:\\Shortcut': 'D:\\Real\\Courses' };
        desktop.dialog = () => Promise.resolve({ canceled: false, filePath: 'E:\\Shortcut\\m.docx' });
        await exportMeetingToWord(world(note(CLASSIC)).plugin);
        expect(desktop.written).toEqual([]);
        expect(mockNotices[0]).toContain('protected folder');
    });

    it('a phone saves to the exports folder under a free name, also when the name is taken meanwhile', async () => {
        Platform.isMobile = true;
        const w = world(note(CLASSIC));
        await exportMeetingToWord(w.plugin);
        const first = w.created[0];
        expect(first).toMatch(/Exports\/2026-12-10 Budget review\.docx$/);
        w.taken.add(first.replace('.docx', ' (2).docx'));
        await exportMeetingToWord(w.plugin);
        expect(w.created).toHaveLength(2);
        w.failCreate = true;
        await exportMeetingToWord(w.plugin);
        expect(mockNotices[2]).toContain('could not be saved');
    });

    it('uses unsaved edits, refuses a note that is not a meeting, and one still being processed', async () => {
        Platform.isMobile = true;
        await exportMeetingToWord(world('# plain').plugin);
        expect(mockNotices.pop()).toBe(en.meetingPipeline.wordNotMeeting);
        await exportMeetingToWord(world(`${front('meeting')}# T\n`).plugin);
        expect(mockNotices.pop()).toContain('no summary, actions or minutes');
        const w = world(`${front('meeting')}# T\n`, { editor: note(CLASSIC) });
        await exportMeetingToWord(w.plugin);
        expect(w.created).toHaveLength(1);
    });

    it('a failing read gives a notice and does not block the next export', async () => {
        Platform.isMobile = true;
        const w = world(note(CLASSIC));
        const { cachedRead } = w.plugin.app.vault;
        w.plugin.app.vault.cachedRead = () => Promise.reject(new Error('gone'));
        await exportMeetingToWord(w.plugin);
        expect(mockNotices[0]).toContain('could not be prepared for sharing');
        w.plugin.app.vault.cachedRead = cachedRead;
        await exportMeetingToWord(w.plugin);
        expect(w.created).toHaveLength(1);
    });

    it('two clicks open one window', async () => {
        Platform.isMobile = true;
        const w = world(note(CLASSIC));
        share.opened = 0;
        await Promise.all([openShareMeeting(w.plugin, 'word'), openShareMeeting(w.plugin, 'word')]);
        await share.done;
        expect(share.opened).toBe(1);
        expect(w.created).toHaveLength(1);
    });

    it('Export minutes to Word hands a pipeline note over while the feature is on, and answers as before while it is off', async () => {
        Platform.isMobile = true;
        for (const on of [true, false]) {
            mockNotices.length = 0;
            // The saved file is still plain: what is open counts, as in the meeting export itself.
            const w = world('# plain', { on, editor: note(CLASSIC) });
            registerMinutesCommands(w.plugin);
            w.commands.get('export-minutes-docx')?.checkCallback?.(false);
            await settle();
            expect(w.created).toHaveLength(on ? 1 : 0);
            if (!on) expect(mockNotices).toEqual([en.minutes.exportDocxNoMinutes]);
        }
    });

    it('Export minutes to Word still saves in the vault when its dialog is cancelled', async () => {
        desktop.dialog = () => Promise.resolve({ canceled: true });
        const json = { metadata: { title: 'Old', date: '2026-01-02' }, participants: [], agenda: [], decisions: [], actions: [], notable_points: [], open_questions: [], deferred_items: [], risks: [] };
        const w = world(`# Old\n\n<!-- AIO_MINUTES_JSON:${JSON.stringify(json)} -->\n`);
        registerMinutesCommands(w.plugin);
        w.commands.get('export-minutes-docx')?.checkCallback?.(false);
        await settle();
        expect(w.created).toEqual(['0 Inbox/2026-01-02 Old.docx']);
        // A choice that could not be written is told, not replaced by another place.
        mockNotices.length = 0;
        desktop.dialog = () => Promise.resolve({ canceled: false, filePath: 'D:\\m.docx' });
        desktop.writeFails = true;
        w.commands.get('export-minutes-docx')?.checkCallback?.(false);
        await settle();
        expect(mockNotices[0]).toContain('could not be saved');
        expect(w.created).toHaveLength(1);
    });
});

describe('a brief meeting note (plan meeting-note-exec-layout, phase 6)', () => {
    const rows: Row[] = [
        { id: 'D1', kind: 'decision', text: 'Ship the pilot in March', at: '04:10', agenda: 1 },
        { id: 'Q1', kind: 'question', text: 'Who signs off the budget', at: '09:30', agenda: 2 },
        { id: 'R1', kind: 'risk', text: 'The supplier may be late', at: '10:00' },
        { id: 'N1', kind: 'inform-point', text: 'The plant runs at 18 MW', at: '12:00' },
        { id: 'N2', kind: 'inform-point', text: 'The site visit was good', at: '13:00' },
        { id: 'W1', kind: 'next', text: 'Next meeting on 12 Jan' },
        { id: 'S1', kind: 'small', text: 'Book the room', owner: 'Ben', at: '20:00' },
        { id: 'A1', kind: 'action', text: 'Send the revised numbers', owner: 'Louis' },
    ];
    const input: BriefInput = {
        rows, later: [{ text: 'The board agreed too', day: '2026-12-18', about: 'D1' }, { text: 'Started on it', day: '2026-12-18', about: 'A1' }, { text: 'Call the vendor', day: '2026-12-18' }],
        agenda: ['Pilot', 'Budget', 'Pricing'], header: { attendees: ['Louis Strydom', 'Anna'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Louis Strydom'],
    };
    /** The note as the writer makes it. Made inside the tests, so a fault in it fails a test and not the loading of this file. */
    const briefNote = (): string => {
        const made = buildBrief(input, { bullets: [{ kind: 'upshot', text: 'The pilot ships in March', ids: ['D1'] }], worth: ['N1'], figures: [{ label: 'Output', value: '22 MW', at: '12:00' }], options: [], dropped: 0 });
        if (!made.ok) throw new Error(made.error);
        const content: BriefMeetingContent = { kind: 'meeting', layout: 'brief', brief: made.value.brief, actions: ACTIONS };
        const plan = planWrite(`${front('meeting')}\n# Budget review\n\n![[Recordings/x.mp3]]\n`, { meetingId: ID, kind: 'meeting' }, content, { writeId: 'w1', myNames: ['Louis Strydom'] });
        if (plan.kind !== 'write') throw new Error(JSON.stringify(plan));
        return plan.text;
    };

    it('keeps the note\'s own sections, in its order, with the actions under Next steps and nothing left out', async () => {
        const brief = briefNote();
        const doc = read(brief);
        expect(doc.layout).toBe('brief');
        expect(doc.sections.map((s) => s.id)).toEqual(['bottom', 'decided', 'open', 'actions', 'agenda', 'worth', 'added', 'minutes']);
        expect(doc.leftOut).toEqual([]);
        const actions = doc.sections.find((s) => s.id === 'actions');
        expect(actions?.id === 'actions' && actions.actions.map((a) => [a.owner, plainText(a.runs)])).toEqual([['Louis Strydom', 'Send the revised numbers'], ['Anna', 'Check the tariff'], ['Unassigned', 'Book a room']]);
        const seen = visible(await xmlOf(brief));
        for (const s of [
            'Bottom line', 'The pilot ships in March', 'Send the revised numbers', 'Decided', 'Ship the pilot in March', 'Added 18 Dec: The board agreed too',
            'Still open', 'Risk: The supplier may be late', 'Next steps', 'Agenda', 'Agenda: 1 of 3 covered', 'Worth knowing', 'The plant runs at 18 MW', 'Output: 22 MW',
            'Added since the meeting', 'Call the vendor', 'Started on it', 'Detailed minutes', 'Agenda by point', 'The site visit was good', 'Book the room',
        ]) expect(seen).toContain(s);
        for (const m of MARKUP) expect(seen).not.toMatch(m);
        // What speaks to the person whose note it is does not go to others
        expect(seen).not.toContain('Your move');
        // The classic headings are not invented for a brief note, and no top section is drawn as a box
        expect(seen).not.toMatch(/^At a glance$/m);
        expect(seen).not.toMatch(/^Actions$/m);
        for (const s of doc.sections) if (s.id !== 'actions') expect(s.blocks.some((b) => b.type === 'box')).toBe(false);
    });

    it('a classic note and a voice note read exactly as before (no layout on the document)', () => {
        expect(read(note(CLASSIC)).layout).toBeUndefined();
        expect(read(note(CLASSIC)).sections.map((s) => s.id)).toEqual(['glance', 'actions', 'minutes']);
        expect(read(note(VOICE), 'voice').layout).toBeUndefined();
    });

    it('a brief note whose property was deleted shows what its property says: its brief sections are the person\'s, named as left out', () => {
        const lost = briefNote().replace('aio-layout: brief\n', '');
        const doc = read(lost);
        expect(doc.layout).toBeUndefined();
        expect(doc.sections.some((s) => s.id === 'actions')).toBe(false);
        expect(doc.leftOut.map((l) => l.heading)).toEqual(expect.arrayContaining(['Bottom line', 'Next steps']));
    });

    it('a person\'s own Decided heading in a classic note is still the person\'s, not a brief section', () => {
        const own = `${note(CLASSIC)}\n## Decided\n\nMy own list\n`;
        const doc = read(own);
        expect(doc.sections.map((s) => s.id)).toEqual(['glance', 'actions', 'minutes']);
        expect(doc.leftOut).toContainEqual({ where: 'section', heading: 'Decided' });
    });
});
