import { ACTIONS_GUIDANCE } from '../src/services/meetingPipeline/meetingNoteFormat';
import { describe, it, expect } from 'vitest';
import { swapActions, untouchedActions, withoutGuidance } from '../src/services/meetingPipeline/remakeActions';

const FM = '---\naio-meeting-id: m1\naio-actions: pending\n---\n# Pump meeting\n\n';
const A = '- [ ] Order the pump. [at:: 01:00] ^aio-aaaaaa';
const B = '- [ ] Ring the supplier. [at:: 02:00] ^aio-bbbbbb';
const C = '- [ ] Book the van. [at:: 03:00] ^aio-cccccc';
const REC = [{ person: 'Anna', line: A }, { person: 'Anna', line: B }, { person: 'Ben', line: C }];
const actions = (body: string): string => `## Actions\n\n${body}\n`;
const noteWith = (body: string, fm = FM): string => `${fm}${actions(body)}\n<!-- aio:meeting-minutes -->\n## Detailed minutes\n<!-- /aio:meeting-minutes -->\n`;
const LIST = `### Anna\n${A}\n${B}\n\n### Ben\n${C}`;
const none = new Set<string>();

describe('a list nobody touched', () => {
    it('is the list as written, with or without the old guidance line', () => {
        expect(untouchedActions(noteWith(LIST), [], none, REC)).toBe(actions(LIST) + '\n');
        expect(untouchedActions(noteWith(`Ticks mark done. Send from Review meeting actions.\n\n${LIST}`), [], none, REC)).not.toBeNull();
    });
    it.each([
        ['a ticked line', LIST.replace('- [ ] Order', '- [x] Order')],
        ['reworded', LIST.replace('Order the pump', 'Order the big pump')],
        ['two lines swapped', `### Anna\n${B}\n${A}\n\n### Ben\n${C}`],
        ['a line under another person', `### Anna\n${A}\n\n### Ben\n${B}\n${C}`],
        ['an extra heading', `${LIST}\n\n### Carla`],
        ['a line of the person', `${LIST}\n- [ ] My own line`],
        ['a note', `${LIST}\nRemember the keys.`],
        ['a deleted line', `### Anna\n${A}\n\n### Ben\n${C}`],
        ['a fenced example', `${LIST}\n\`\`\`\n${A}\n\`\`\``],
    ])('is touched with %s', (_, body) => {
        expect(untouchedActions(noteWith(body), [], none, REC)).toBeNull();
    });
    it('is touched once reviewed, decided on, or unknown on this computer', () => {
        expect(untouchedActions(noteWith(LIST, FM.replace('pending', 'reviewed')), [], none, REC)).toBeNull();
        expect(untouchedActions(noteWith(LIST), [], new Set(['aio-aaaaaa']), REC)).toBeNull();
        expect(untouchedActions(noteWith(LIST), [], null, REC)).toBeNull();
        expect(untouchedActions(noteWith(LIST), [], none, null)).toBeNull();
    });
});

describe('the swap', () => {
    const rendered = `## Actions\n\n### Anna\n- [ ] New line. ^aio-dddddd\n\n<!-- aio:meeting-minutes -->\nnew\n<!-- /aio:meeting-minutes -->\n`;
    it('replaces only the Actions section', () => {
        const note = noteWith(LIST);
        const out = swapActions(note, untouchedActions(note, [], none, REC)!, rendered)!;
        expect(out).toContain('### Anna\n- [ ] New line. ^aio-dddddd\n\n<!-- aio:meeting-minutes -->');
        expect(out).not.toContain('Order the pump');
        expect(out.startsWith(FM)).toBe(true);
    });
    it('refuses a section that changed meanwhile', () => {
        const note = noteWith(LIST);
        const seen = untouchedActions(note, [], none, REC)!;
        expect(swapActions(note.replace('- [ ] Order', '- [x] Order'), seen, rendered)).toBeNull();
    });
});

describe('the old guidance line', () => {
    const G = 'Ticks mark done. Send from Review meeting actions.';
    it.each([G, ACTIONS_GUIDANCE])('goes where the app put it, and nothing else changes: %s', (line) => {
        expect(withoutGuidance(noteWith(`${line}\n\n${LIST}`))).toBe(noteWith(LIST));
    });
    it('stays anywhere else, in a code example too', () => {
        const fenced = noteWith(`${LIST}\n\n\`\`\`\n${G}\n\`\`\``);
        expect(withoutGuidance(fenced)).toBe(fenced);
        const later = noteWith(`${LIST}\n${G}`);
        expect(withoutGuidance(later)).toBe(later);
    });
});
