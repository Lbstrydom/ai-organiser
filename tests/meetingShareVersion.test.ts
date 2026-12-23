/**
 * The shared version of a meeting note: its order, what can be taken out, and that the window's rows, the copy and the Word file always say
 * the same. Every meeting is invented and written by the real writer.
 */
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { shareLabels } from '../src/commands/meetingWordExport';
import { en } from '../src/i18n/en';
import { generateMeetingDocx } from '../src/services/export/meetingDocxGenerator';
import { parseMeetingDocument, type Block, type MeetingDocument, type Run, type Section } from '../src/services/meetingPipeline/meetingDocument';
import { buildActionsCopy, buildShareCopy } from '../src/services/meetingPipeline/shareCopy';
import { rowState, rowsAbove, rowsUnder, selected, shareSnapshot, toggle, visibleRows, type ShareSnapshot } from '../src/services/meetingPipeline/shareVersion';
import { isOrderTwo, toOrderOne, toOrderTwo } from '../src/services/meetingPipeline/meetingNoteOrder';
import { FRONT, MINE, levelsNote } from './helpers/levelsNote';

const LABELS = shareLabels({ t: en } as never);
const parse = (text: string, kind: 'meeting' | 'voice' = 'meeting'): MeetingDocument => {
    const r = parseMeetingDocument(text, { kind, basename: '2026-12-10 Garden plans', myNames: MINE });
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
const snapOf = (doc: MeetingDocument): ShareSnapshot => shareSnapshot(doc, LABELS);
const say = (runs: readonly Run[]): string => runs.map((r) => (r.newLine ? `\n${r.text}` : r.text)).join('');
const idOf = (s: ShareSnapshot, text: string): string => {
    const found = s.rows.filter((r) => say(r.runs).startsWith(text));
    if (found.length !== 1) throw new Error(`${found.length} rows start with ${text}`);
    return found[0].id;
};
const unzipAll = async (doc: MeetingDocument): Promise<Map<string, string>> => {
    const r = await generateMeetingDocx(doc, { labels: LABELS });
    if (!r.ok) throw new Error(r.error);
    const zip = await JSZip.loadAsync(r.value);
    return new Map(await Promise.all(Object.keys(zip.files).filter((n) => !zip.files[n].dir).map(async (n): Promise<[string, string]> => [n, await zip.files[n].async('string')])));
};
const unescape = (s: string): string => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');
interface Para { text: string; style: string; folded: boolean }
const paragraphs = (xml: string): Para[] => [...xml.matchAll(/<w:p>([\s\S]*?)<\/w:p>/g)].map(([, p]) => ({
    text: unescape(p.replace(/<w:br\/>/g, '<w:t>\n</w:t>').replace(/<w:t[^>]*>([^<]*)<\/w:t>|<[^>]+>/g, (_m, t: string | undefined) => t ?? '')),
    style: /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] ?? '', folded: p.includes('<w15:collapsed/>'),
}));

/** All the words, in order, without marks, numbers of lists and layout, so that the four outputs can be compared */
const words = (s: string): string => s.replace(/^\s*(?:-|\d+\.)\s+/gm, '').replace(/[|\s]+/g, ' ').trim();
const rowsText = (snap: ShareSnapshot, details: boolean, out: ReadonlySet<string>): string => visibleRows(snap, details).filter((r) => rowState(snap, out, r.id) !== 'none').map((r) => say(r.runs)).join('\n');

const CLASSIC = `${FRONT}\n# Garden plans\n\nPRIVATE above\n\n<!-- aio:meeting-glance write=w1 -->\n## At a glance\n\n> [!aio-purpose] Purpose\n> Agree the hedge\n\n> [!aio-next] Next steps\n> - Order the plants (01:20)\n> - Dig\n\n<!-- /aio:meeting-glance -->\n\n## Actions\n\n### Ben\n- [ ] Ask for a quote [due:: 2026-12-18] ^aio-aaaaaa\n\n### Unassigned\n- [ ] Book the hall ^aio-bbbbbb\n\n### Anna Berg\n- [x] Tidy the shed ^aio-cccccc\n\n<!-- aio:meeting-minutes write=w1 -->\n## Detailed minutes\n\n**Date:** 2026-12-10\n\n### The hedge\n\n- Plants\n    - Yew\n    - Box\n- Tools\n\n1. First\n2. Second\n3. Third\n\n| Plant | Cost |\n|---|---|\n| Yew | 40 |\n| Box | 25 |\n\n### The fence\n\nLunch is at (12:30)\n\n\`\`\`\n<b>code</b>\n\`\`\`\n\n<!-- /aio:meeting-minutes -->\n\n## My notes\n\nPRIVATE note\n`;
const VOICE = `---\naio-meeting-id: 00000000-0000-4000-8000-000000000001\naio-note-type: voice\nsource: plaud\nrecorded: 2026-12-10\n---\n# Garden thoughts\n\n<!-- aio:voice write=w1 -->\n## Summary\n\nPlant in spring\n\n## Ideas and points\n\n- A pond\n\n<!-- /aio:voice -->\n\n## Actions\n- [ ] Call Ben ^aio-aaaaaa\n`;
const BRIEF = `${FRONT.replace('source: plaud', 'aio-layout: brief\nsource: plaud')}\n# Garden plans\n\n<!-- aio:meeting-glance write=w1 -->\n## Bottom line\n\n- The hedge comes first\n- Your move: Order the plants\n\n## Decided\n\n- Plant in spring\n- Added by you: Yew it is\n\n## Still open\n\n- Who pays\n<!-- /aio:meeting-glance -->\n\n## Next steps\n\n### Anna Berg\n- [ ] Order the plants [due:: 2026-12-18] ^aio-aaaaaa\n    - [ ] Ask Ben for the price ^aio-bbbbbb\n\n### Unassigned\n- [x] Book the hall ^aio-cccccc\n\n<!-- aio:meeting-minutes write=w1 -->\n## Worth knowing\n\n- The shed leaks\n\n## Detailed minutes\n\nLong talk (03:10)\n<!-- /aio:meeting-minutes -->\n`;
const ONE = toOrderOne(levelsNote(), MINE);
const TWO = toOrderTwo(ONE, MINE);
const NOTES: Array<[string, MeetingDocument]> = [['levels, order two', parse(TWO)], ['levels, order one', parse(ONE)], ['brief', parse(BRIEF)], ['info', parse(levelsNote({ layout: 'info' }))], ['classic', parse(CLASSIC)], ['voice', parse(VOICE, 'voice')]];

describe('what is shown is what goes out', () => {
    /** The same choices every run */
    const dice = (seed: number) => (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (const [name, doc] of NOTES) {
        it(`${name}: the rows, the copy and Word say the same, whatever is taken out`, async () => {
            const snap = snapOf(doc);
            for (let round = 0; round < 12; round++) {
                const roll = dice(round + 1);
                const details = round % 2 === 1;
                let out: Set<string> = new Set();
                if (round > 1) for (let i = 0; i < round; i++) out = toggle(snap, out, snap.rows[Math.floor(roll() * snap.rows.length)].id, roll() < 0.3);
                const doc2 = selected(snap, { details, out });
                const head = `${doc2.title} ${LABELS.formatDate(doc2.date ?? '', 'long')} `;
                const shown = words(head + rowsText(snap, details, out));
                const copy = buildShareCopy(doc2, LABELS);
                expect(words(copy.plain)).toBe(shown);
                expect(words(unescape(copy.html.replace(/<br>|<\/(?:p|li|td|h2|h3)>|<[uo]l[^>]*>/g, '\n').replace(/<[^>]+>/g, '')))).toBe(shown);
                const files = await unzipAll(doc2);
                expect(words(paragraphs(files.get('word/document.xml')!).map((p) => p.text).join('\n'))).toBe(shown);
            }
        });
    }

    it('a line taken out is in no part of the Word file and in neither copy; the parsed note is unchanged', async () => {
        const doc = parse(levelsNote());
        const before = JSON.stringify(doc);
        const snap = snapOf(doc);
        const out = toggle(snap, toggle(snap, new Set(), idOf(snap, 'Order the hedge plants'), false), idOf(snap, 'Who pays for the water'), false);
        const doc2 = selected(snap, { details: false, out });
        const everything = [buildShareCopy(doc2, LABELS).html, buildShareCopy(doc2, LABELS).plain, buildActionsCopy(doc2, LABELS).html, ...(await unzipAll(doc2)).values()].join('\n');
        for (const gone of ['Order the hedge', 'planting window', 'pays for the water', 'Still open']) expect(everything).not.toContain(gone);
        expect(everything).toContain('Tidy the shed');
        expect(JSON.stringify(doc)).toBe(before);
    });

    it('nothing of Obsidian or of the recording goes out, and the person\'s own text is not in it', async () => {
        for (const [, doc] of NOTES) {
            const all = selected(snapOf(doc), { details: true, out: new Set() });
            const text = `${buildShareCopy(all, LABELS).html}\n${buildShareCopy(all, LABELS).plain}`;
            for (const m of [/\^aio-/, /\[(?:due|at)::/, /<!--/, /Transcript/, /\[\[/, /x\.mp3/, /PRIVATE/, /\*\*/, /\(0\d:\d\d\)/]) expect(text).not.toMatch(m);
        }
        expect(parse(CLASSIC).leftOut).toEqual([{ where: 'above', heading: '' }, { where: 'section', heading: 'My notes' }]);
    });
});

describe('every layout gives the same short version', () => {
    const short = (text: string, myNames: string[] = MINE): string => {
        const r = parseMeetingDocument(text, { kind: 'meeting', basename: '2026-12-10 Garden plans', myNames });
        if (!r.ok) throw new Error(r.error);
        return buildShareCopy(selected(snapOf(r.value), { details: false, out: new Set() }), LABELS).plain;
    };

    it('a note in levels: people by name, no owner last, reasons and who was away, the same in both orders', () => {
        expect([isOrderTwo(TWO), isOrderTwo(ONE)]).toEqual([true, false]);
        expect(short(TWO)).toBe([
            'Garden plans', '10 December 2026', '', 'In short', 'Attendees: Anna Berg', '- 1 decided · 1 still open', '', 'Decided', '- The hedge is planted in spring', '',
            'Still open', '- Who pays for the water', '', 'Actions', '', 'Anna Berg', '- Order the hedge plants (due 18 Dec 2026)', '  Why: The planting window closes soon.', '',
            'Ben (was not at the meeting)', '- Ask for a quote on the fence (date needed)', '  Why: Ben knows the supplier.', '- Tidy the shed', '', 'Needs an owner', '- Book the hall (date needed)',
        ].join('\n'));
        expect(short(ONE)).toBe(short(TWO));
    });

    it('a brief note: nothing in it speaks to the person whose note it is, and an action under another goes out too', () => {
        expect(short(BRIEF)).toBe([
            'Garden plans', '10 December 2026', '', 'Bottom line', '- The hedge comes first', '', 'Decided', '- Plant in spring', '- Added: Yew it is', '', 'Still open', '- Who pays', '',
            'Next steps', '', 'Anna Berg', '- Order the plants (due 18 Dec 2026)', '- Ask Ben for the price', '', 'Needs an owner', '- Book the hall (done)',
        ].join('\n'));
    });

    it('an action under another one goes out in order two as well, and text typed there is named, not sent', () => {
        const nested = TWO.replace('  - Why: The planting window closes soon.', '  - Why: The planting window closes soon.\n  - [ ] Ask the nursery ^aio-dddddd\n  - my own remark');
        expect(short(nested)).toContain('  Why: The planting window closes soon.\n- Ask the nursery\n\nBen');
        expect(short(nested)).not.toContain('my own remark');
        expect(parse(nested).leftOut).toEqual([{ where: 'under', heading: 'Actions' }]);
    });

    it('never "Your actions": without a name in the settings the group says so, and so does the window', () => {
        const mine = TWO.replace(/^<!-- aio-own-name .+ -->\n/m, '');
        expect(mine).not.toBe(TWO);
        expect(short(mine, [])).toContain('Actions\n\nUnnamed owner\n- Order the hedge plants');
        expect(short(mine, [])).not.toMatch(/Your actions/);
        const at = (myNames: string[]): boolean => { const r = parseMeetingDocument(mine, { kind: 'meeting', basename: 'x', myNames }); return r.ok && snapOf(r.value).unnamed; };
        expect([at([]), at(MINE)]).toEqual([true, false]);
        // A note that keeps the name says it, whatever the settings hold, and the kept line itself never goes out
        expect(short(TWO, [])).toContain('Actions\n\nAnna Berg\n- Order the hedge plants');
        expect(short(TWO, [])).not.toMatch(/aio-own-name|Unnamed owner/);
    });

    it('who was away stays with the name while any action of theirs goes out', () => {
        const snap = snapOf(parse(TWO));
        const out = toggle(snap, new Set(), idOf(snap, 'Ask for a quote'), false);
        expect(buildActionsCopy(selected(snap, { details: false, out }), LABELS).plain).toContain('Ben (was not at the meeting)\n- Tidy the shed');
        const both = toggle(snap, out, idOf(snap, 'Tidy the shed'), false);
        expect(buildActionsCopy(selected(snap, { details: false, out: both }), LABELS).plain).not.toContain('Ben');
    });
});

describe('what the audit found', () => {
    const plain = (doc: MeetingDocument): string => buildShareCopy(selected(snapOf(doc), { details: false, out: new Set() }), LABELS).plain;
    const withPoints = (...runs: Array<Array<{ text: string; bold?: boolean }>>): MeetingDocument => ({ kind: 'meeting', title: 'T', leftOut: [], sections: [{ id: 'decided', blocks: runs.map((r) => ({ type: 'item' as const, level: 0, ordered: false, list: 1, start: 1, runs: r })) }] });

    it('bold changes nothing about which time goes and which stays', () => {
        const said = plain(withPoints(
            [{ text: 'Order the plants (' }, { text: '01:20', bold: true }, { text: ')' }],
            [{ text: 'Lunch is ' }, { text: 'at', bold: true }, { text: ' (12:30)' }],
            [{ text: 'Plant it', bold: true }, { text: ' (02:10)' }],
        ));
        expect(said).toContain('- Order the plants\n- Lunch is at (12:30)\n- Plant it');
        expect(said).not.toMatch(/01:20|02:10/);
    });

    it('a heading typed among the topics takes no topic under it, and can go alone', () => {
        const body = '> [!note]- The hedge (01:00)\n> - Yew\n\n### My remark\n\n> [!note]- The water (02:00)\n> - Dear\n';
        const snap = snapOf(parse(ONE.replace(/> \[!note\]- Also said[\s\S]*?(?=<!-- \/aio:meeting-minutes)/, `${body}\n`)));
        const at = (text: string) => { const r = snap.rows.find((x) => x.runs.map((y) => y.text).join('') === text); if (!r) throw new Error(text); return r; };
        for (const topic of ['The hedge', 'The water', 'My remark']) expect(at(topic).parent).toBe(at('Topics').id);
        const said = buildShareCopy(selected(snap, { details: true, out: toggle(snap, new Set(), at('My remark').id, false) }), LABELS).plain;
        expect(said).toMatch(/The hedge[\s\S]*The water/);
        expect(said).not.toContain('My remark');
    });

    it('a section that stands twice goes out whole', () => {
        const act = (owner: string, text: string) => ({ id: 'actions' as const, actions: [{ owner, runs: [{ text }], done: false }] });
        const twice = withPoints([{ text: 'First' }]);
        const doc = { ...twice, sections: [...twice.sections, act('Anna', 'Dig'), ...withPoints([{ text: 'Second' }]).sections, act('Ben', 'Water')] };
        expect(plain(doc)).toContain('Decided\n- First\n- Second\n\nActions\n\nAnna\n- Dig\n\nBen\n- Water');
    });
});

describe('the order and the people', () => {
    const titles = (doc: MeetingDocument, details: boolean): string[] => selected(snapOf(doc), { details, out: new Set() }).sections.map((s) => s.id);

    it('the first page of a note in levels, and its topics only when asked for', () => {
        const doc = parse(levelsNote());
        expect(titles(doc, false)).toEqual(['inShort', 'decided', 'open', 'actions']);
        expect(titles(doc, true).slice(0, 5)).toEqual(['inShort', 'decided', 'open', 'actions', 'topics']);
        expect(snapOf(parse(VOICE, 'voice')).hasDetails).toBe(false);
    });

    it('the order is fixed, whatever the order in the note', () => {
        const text = (id: string): Section => ({ id: id as 'open', blocks: [{ type: 'paragraph', runs: [{ text: id }] }] });
        const doc: MeetingDocument = { kind: 'meeting', layout: 'levels', title: 'T', leftOut: [], sections: ['topics', 'open', 'added', 'decided', 'inShort'].map(text) };
        expect(titles(doc, true)).toEqual(['inShort', 'decided', 'open', 'topics', 'added']);
    });

    it('people by name in the note\'s order, one group each, and nobody last under its own words', () => {
        const a = (owner: string, text: string) => ({ owner, runs: [{ text }], done: false });
        const doc: MeetingDocument = { kind: 'meeting', title: 'T', leftOut: [], sections: [{ id: 'actions', actions: [a('No owner yet', 'one'), a('Anna Berg', 'two'), a('Ben', 'three'), a('anna berg', 'four'), a('Unassigned', 'five'), a('', 'six')] }] };
        expect(snapOf(doc).rows.slice(1).map((r) => `${r.kind} ${say(r.runs)}`)).toEqual(['person Anna Berg', 'line two', 'line four', 'person Ben', 'line three', 'person Needs an owner', 'line one', 'line five', 'line six']);
        expect(buildActionsCopy(doc, LABELS).plain).toBe('Anna Berg\n- two\n- four\n\nBen\n- three\n\nNeeds an owner\n- one\n- five\n- six');
    });

    it('an action says its date, that it is done, and why', () => {
        const doc: MeetingDocument = { kind: 'voice', title: 'T', leftOut: [], sections: [{ id: 'actions', actions: [{ owner: '', runs: [{ text: 'Dig (02:10)' }], done: true, due: '2026-12-18', why: 'The soil is soft (02:15)' }, { owner: '', runs: [{ text: 'Plant' }], done: false, dueNeeded: true }] }] };
        const copy = buildActionsCopy(selected(snapOf(doc), { details: false, out: new Set() }), LABELS);
        expect(copy.plain).toBe('- Dig (due 18 Dec 2026, done)\n  Why: The soil is soft\n- Plant (date needed)');
        expect(copy.html).toBe('<ul><li><s>Dig</s> (due 18 Dec 2026, done)<br><em>Why: The soil is soft</em></li><li>Plant (date needed)</li></ul>');
    });

    it('the day at the top goes only when it is the day under the title', () => {
        const doc = (date: string): MeetingDocument => ({ kind: 'meeting', layout: 'levels', title: 'T', date, leftOut: [], sections: [{ id: 'inShort', blocks: [{ type: 'paragraph', runs: [{ text: '9 December 2026 · ' }, { text: 'Attendees:', bold: true }, { text: ' Anna' }] }] }] });
        expect(say(snapOf(doc('2026-12-09')).rows[1].runs)).toBe('Attendees: Anna');
        expect(say(snapOf(doc('2026-12-10')).rows[1].runs)).toBe('9 December 2026 · Attendees: Anna');
    });
});

describe('taking out and putting back', () => {
    const snap = snapOf(parse(CLASSIC));
    const kept = (out: ReadonlySet<string>): string => buildShareCopy(selected(snap, { details: true, out }), LABELS).plain;

    it('a line takes what hangs under it, and comes back with the line it hangs under', () => {
        const plants = idOf(snap, 'Plants');
        const gone = toggle(snap, new Set(), plants, false);
        expect(rowsUnder(snap, plants).map((r) => say(r.runs))).toEqual(['Plants', 'Yew', 'Box']);
        expect(kept(gone)).not.toMatch(/Plants|- Box/);
        const box = rowsUnder(snap, plants)[2].id;
        const back = toggle(snap, gone, box, true);
        expect(kept(back)).toMatch(/- Plants\n {2}- Box\n- Tools/);
    });

    it('a parent put back brings everything back, whatever was out before', () => {
        const hedge = idOf(snap, 'The hedge');
        const one = toggle(snap, new Set(), idOf(snap, 'Tools'), false);
        expect(rowState(snap, one, hedge)).toBe('some');
        expect(rowsAbove(snap, idOf(snap, 'Tools')).map((r) => say(r.runs))).toEqual(['The hedge', 'Detailed minutes']);
        const none = toggle(snap, one, hedge, false);
        expect(rowState(snap, none, hedge)).toBe('none');
        expect(kept(none)).not.toContain('The hedge');
        expect(toggle(snap, none, hedge, true)).toEqual(new Set());
    });

    it('a list counts again, a table keeps its head, and loses it with its last row', () => {
        expect(kept(toggle(snap, new Set(), idOf(snap, 'First'), false))).toContain('1. Second\n2. Third');
        const yew = toggle(snap, new Set(), idOf(snap, 'Yew | 40'), false);
        expect(kept(yew)).toContain('Plant | Cost\nBox | 25');
        expect(kept(toggle(snap, yew, idOf(snap, 'Box | 25'), false))).not.toContain('Plant | Cost');
    });

    it('two lines with the same words are two lines', () => {
        const same: Block = { type: 'paragraph', runs: [{ text: 'Same' }] };
        const s = snapOf({ kind: 'meeting', title: 'T', leftOut: [], sections: [{ id: 'glance', blocks: [same, same] }] });
        const doc = selected(s, { details: false, out: toggle(s, new Set(), s.rows[2].id, false) });
        expect(doc.sections[0].id === 'glance' && doc.sections[0].blocks).toHaveLength(1);
    });

    it('what was taken out of the details stays out when they are hidden and shown again', () => {
        const out = toggle(snap, new Set(), idOf(snap, 'The fence'), false);
        expect(selected(snap, { details: false, out }).sections.map((s) => s.id)).toEqual(['glance', 'actions']);
        expect(kept(out)).not.toContain('The fence');
    });

    it('with everything out there is nothing to send', () => {
        const out = snap.sections.reduce((o, s) => toggle(snap, o, s.row.id, false), new Set<string>());
        expect(selected(snap, { details: true, out }).sections).toEqual([]);
    });

    it('a time of day that a sentence needs stays', () => { expect(kept(new Set())).toContain('Lunch is at (12:30)'); });
});

describe('the copy is safe', () => {
    it('words that look like markup are words, wherever they stand', () => {
        const bad = '<img src=x onerror="a()"> & \'b\'';
        const r = [{ text: bad }];
        const doc: MeetingDocument = { kind: 'meeting', title: bad, leftOut: [], sections: [
            { id: 'glance', blocks: [{ type: 'paragraph', runs: r }, { type: 'item', ordered: false, level: 0, list: 0, start: 1, runs: r }, { type: 'box', tone: 'note', title: r, blocks: [{ type: 'code', lines: [bad] }, { type: 'table', rows: [[r], [r]] }] }] },
            { id: 'actions', actions: [{ owner: bad, runs: r, done: false, why: bad }] },
        ] };
        const { html } = buildShareCopy(doc, LABELS);
        expect(html).not.toContain('<img');
        expect(html.match(/&lt;img src=x onerror=&quot;a\(\)&quot;&gt; &amp; &#39;b&#39;/g)).toHaveLength(10);
        expect([...new Set([...html.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]))].sort()).toEqual(['br', 'em', 'h2', 'h3', 'li', 'p', 'strong', 'table', 'td', 'tr', 'ul']);
    });

    it('a deeper line stands inside the line above it, and a list that starts at 4 says so', () => {
        const it1 = (text: string, level: number, list: number, ordered = false, start = 1): Block => ({ type: 'item', ordered, level, list, start, runs: [{ text }] });
        const doc: MeetingDocument = { kind: 'meeting', title: 'T', leftOut: [], sections: [{ id: 'glance', blocks: [it1('a', 0, 0), it1('b', 1, 1, true), it1('c', 1, 1, true), it1('d', 0, 0), it1('e', 0, 2, true, 4)] }] };
        expect(buildShareCopy(doc, LABELS).html).toContain('<ul><li>a<ol><li>b</li><li>c</li></ol></li><li>d</li></ul><ol start="4"><li>e</li></ol>');
        expect(buildShareCopy(doc, LABELS).plain).toContain('- a\n  1. b\n  2. c\n- d\n4. e');
    });
});

describe('topics in Word', () => {
    const topicsDoc: MeetingDocument = { kind: 'meeting', layout: 'levels', title: 'T', leftOut: [], sections: [
        { id: 'topics', blocks: [
            { type: 'box', tone: 'note', title: [{ text: 'The hedge (01:00)' }], blocks: [{ type: 'heading', level: 1, runs: [{ text: 'Inside' }] }, { type: 'item', ordered: false, level: 0, list: 0, start: 1, runs: [{ text: 'Yew' }] }] },
            { type: 'paragraph', runs: [{ text: 'Belongs to no topic' }] },
            { type: 'box', tone: 'note', title: [{ text: 'Title only' }], blocks: [] },
            { type: 'box', tone: 'note', title: [{ text: 'The fence' }], blocks: [{ type: 'paragraph', runs: [{ text: 'Wait' }] }] },
        ] },
        { id: 'added', blocks: [{ type: 'paragraph', runs: [{ text: 'Later news' }] }] },
    ] };

    it('each topic is a folded heading; nothing else is folded, and nothing stands under a title it does not belong to', async () => {
        const files = await unzipAll(selected(snapOf(topicsDoc), { details: true, out: new Set() }));
        const xml = files.get('word/document.xml')!;
        const paras = paragraphs(xml).filter((p) => p.text !== '');
        expect(paras.map((p) => `${p.style}${p.folded ? ' folded' : ''}: ${p.text}`)).toEqual([
            'Title: T', 'Heading1: Topics', ': Belongs to no topic', 'Heading2 folded: The hedge', 'Heading3: Inside', 'ListParagraph: Yew',
            'Heading2: Title only', 'Heading2 folded: The fence', ': Wait', 'Heading1: Added since the meeting', ': Later news',
        ]);
        expect(xml).toContain('xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"');
        expect(/mc:Ignorable="([^"]*)"/.exec(xml)?.[1].split(' ')).toContain('w15');
    });

    it('cards of a Standard note are still boxes', async () => {
        const xml = (await unzipAll(selected(snapOf(parse(CLASSIC)), { details: true, out: new Set() }))).get('word/document.xml')!;
        expect(xml).not.toContain('collapsed');
        expect(xml).toContain('F7F8FA');
    });
});
