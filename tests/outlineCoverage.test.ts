import { describe, expect, it } from 'vitest';
import { buildEvidenceCatalog } from '../src/services/presentationIr/evidenceCatalog';
import { outlineSourceText } from '../src/services/presentationIr/outlineSourceText';
import { leftOutLine } from '../src/services/chat/outlineSources';
import { en } from '../src/i18n/en';
import { leftOutOf } from '../src/services/presentationIr/outlineCoverage';
import { validateStoryboard, type ConsultantStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { ACTION_LINES, DECIDED, LAST_ACTION, NOTE_LEVELS, OPEN, TOPIC_LINES } from './helpers/outlineMeetingNote';

const catalog = buildEvidenceCatalog([{ ref: 'Museum.md', content: outlineSourceText(NOTE_LEVELS) }]);
function outline(slides: ReadonlyArray<{ title: string; lines: readonly string[]; cites?: string[] }>): ConsultantStoryboard {
    const r = validateStoryboard({ schemaVersion: 1, thesis: 'The month at the museum', slides: slides.map((s, i) => ({
        id: `s${i + 1}`, role: 'context', action_title: s.title, core_message: s.lines.join(' ') || '-', points: s.lines.map((text) => ({ text })),
        evidence_span_ids: s.cites ?? [], suggested_visual: 'bullets', visual_data: { type: 'bullets' },
    })) });
    if (!r.ok) throw new Error(r.error);
    return r.value;
}
const FULL = [
    { title: 'The museum changes its rota and repairs its roof', lines: ['Ticket income is behind plan', 'Still needed: an owner for one action, a date for five'] },
    { title: 'Three decisions were taken', lines: DECIDED }, { title: 'Two questions are open', lines: OPEN },
    { title: 'Sales and rota', lines: TOPIC_LINES.slice(0, 6) }, { title: 'Roof, school, ferry', lines: TOPIC_LINES.slice(6) },
    { title: 'Nine actions follow', lines: [...ACTION_LINES, 'The leak is above the paint store'] },
];

describe('leftOutOf', () => {
    it('finds nothing missing in an outline that tells everything', () => expect(leftOutOf(catalog, outline(FULL))).toEqual([]));
    it('names a topic no slide tells', () => {
        const without = FULL.map((s) => ({ ...s, lines: s.lines.filter((l) => !/ferry|harbour|island|descal/i.test(l)) }));
        expect(leftOutOf(catalog, outline(without)).map((x) => x.name)).toEqual(expect.arrayContaining(['Winter ferry', 'Coffee corner']));
    });
    it('names a point missing from a list', () => {
        const without = FULL.map((s) => ({ ...s, lines: s.lines.filter((l) => !/roofers come/.test(l)) }));
        expect(leftOutOf(catalog, outline(without))).toEqual([{ name: 'Actions', points: { missing: 1, of: 9 } }]);
    });
    it('misses the last item of the long list', () => {
        const without = FULL.map((s) => ({ ...s, lines: s.lines.filter((l) => l !== LAST_ACTION && !/ferry|island/i.test(l)) }));
        expect(leftOutOf(catalog, outline(without))).toContainEqual({ name: 'Actions', points: { missing: 1, of: 9 } });
    });
    it('counts one long item over several spans as one point', () => {
        const long = buildEvidenceCatalog([{ ref: 'l', content: `## Works\n- ${'The slipway needs new timber before spring. '.repeat(20)}\n- Paint the boathouse` }]);
        expect(long.length).toBeGreaterThan(1);
        expect(leftOutOf(long, outline([{ title: 'The slipway needs new timber', lines: ['Before spring'] }]))).toEqual([{ name: 'Works', points: { missing: 1, of: 2 } }]);
    });
    it('an outline in the same language that tells one action of many is not taken for a translation', () => {
        const acts = ['Measure the slipway timber', 'Order brushes and varnish', 'Phone the insurance broker', 'Photograph every brass bell', 'Translate the garden signs', 'Replace broken lanterns',
            'Invite the choir for June', 'Sort postcards by decade', 'Repair the kitchen boiler', 'Count unsold calendars', 'Print spring leaflets', 'Clean the boathouse gutters'];
        const src = buildEvidenceCatalog([{ ref: 'a', content: `## Actions\n${acts.map((a) => `- ${a}`).join('\n')}` }]);
        const got = leftOutOf(src, outline([{ title: 'Measure the slipway timber', lines: ['Slipway timber'], cites: [src[0].id] }]));
        expect(got).toEqual([{ name: 'Actions', points: { missing: 11, of: 12 } }]);
    });
    it('stays quick on a long source', () => {
        const long = buildEvidenceCatalog([{ ref: 'l', content: Array.from({ length: 6000 }, (_, i) => `${i % 50 ? '' : `## Part ${i}\n`}- Point ${i} about slipway${i % 997} and harbour${i % 499} work`).join('\n') }], { maxTotalChars: 600_000 });
        const began = Date.now();
        leftOutOf(long, outline(FULL));
        expect(Date.now() - began).toBeLessThan(3000);
    });
    it('reads the citations when the outline is in another language', () => {
        const ids = (name: string): string[] => catalog.filter((s) => s.section?.endsWith(name)).map((s) => s.id);
        const others = catalog.filter((s) => !s.section?.endsWith('Winter ferry')).map((s) => s.id);
        const fi = outline([{ title: 'Kuukausi pähkinänkuoressa', lines: ['Lipputulot jäivät jälkeen'], cites: others.slice(0, 40) }]);
        expect(ids('Winter ferry').length).toBeGreaterThan(0);
        expect(leftOutOf(catalog, fi).map((x) => x.name)).toEqual(['Winter ferry']);
    });
    it('counts a source without headings as one section, called after the source', () => {
        const plain = buildEvidenceCatalog([{ ref: 'active note', content: '- Measure the slipway timber\n- Phone the insurance broker\n- Repair the kitchen boiler' }]);
        const got = leftOutOf(plain, outline([{ title: 'Measure the slipway timber', lines: ['And phone the insurance broker'] }]));
        expect(got).toEqual([{ name: 'active note', source: true, points: { missing: 1, of: 3 } }]);
        expect(leftOutLine(got, en.modals.unifiedChat)).toContain(en.modals.unifiedChat.outlineOpenNote);
    });
});

it('the note\'s own Agenda check is never named as left out', () => {
    const catalog = buildEvidenceCatalog([{ ref: 'active note', content: '# Museum\n\n## Agenda check\n\nAll agenda points were covered.\n\nPicture of the agenda\n\n## Boats\n\n- Measure the slipway timber' }]);
    expect(leftOutOf(catalog, outline([{ title: 'Paint the workshop doors', lines: ['Order green paint'] }])).map((l) => l.name)).toEqual(['Boats']);
});
