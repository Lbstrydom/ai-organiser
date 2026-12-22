/** A summary's slide with actions: its title names no one, or everyone. */
import { describe, expect, it } from 'vitest';
import { auditStoryboardWithJudge } from '../src/services/chat/consultantAuditService';
import type { ConsultantStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import type { StructuralFinding } from '../src/services/presentationIr/structuralAuditTypes';
import { SUMMARY_RULES } from '../src/services/presentationIr/storyboardPrompts';

const grounding = { blockers: [], inferential: [], danglingSpanIds: [] } as never;
const deck = (title: string, lines: string[]): ConsultantStoryboard => ({ schemaVersion: 1, thesis: 'x', slides: [{ id: 's1', role: 'recommendation', action_title: title, core_message: 'x', points: lines.map((text) => ({ text })), evidence_span_ids: [], suggested_visual: 'bullets', visual_data: { type: 'bullets' } }] }) as unknown as ConsultantStoryboard;
const LINES = ['Owner: Mira Holt \u2014 Draft the rota', 'Owner: Tomas Reed \u2014 Collect quotes', 'Owner: Ines Vale \u2014 Book the hall'];
const titles = async (title: string, lines = LINES, kind: 'summarise' | 'persuade' = 'summarise', judged: StructuralFinding[] = []): Promise<string[]> =>
    (await auditStoryboardWithJudge(deck(title, lines), grounding, async () => ({ findings: judged, reviewed: true }), { kind, outlineItems: true })).findings.filter((f) => f.dimension === 'action-title').map((f) => f.message);

describe('names in the title of an actions slide', () => {
    it('some of the people: a point that says who is missing, also when a reviewer has read the outline', async () => {
        expect(await titles('Mira and Tomas must prepare the rota and the roof')).toEqual(['The title names some of the people with an action here, but not Ines Vale. Name no one in it, or all of them.']);
    });
    it('no one, everyone, or the only one is fine; so is a word that owners share', async () => {
        expect(await titles('Rota, roof and open day must be prepared before February')).toEqual([]);
        expect(await titles('Mira, Tomas and Ines must prepare the rota, roof and open day')).toEqual([]);
        expect(await titles('The rota will be ready by March', ['Owner: Will Reed \u2014 Draft it', 'Owner: Mira Holt \u2014 Check it'])).toEqual([]);
        expect(await titles('Mira must draft the rota', LINES.slice(0, 1))).toEqual([]);
        expect(await titles('The team must draft the rota', ['Owner: Team North \u2014 Draft it', 'Owner: Team South \u2014 Check it'])).toEqual([]);
    });
    it('is said once when the reviewer said it, and never for an outline that makes a case', async () => {
        expect(await titles('Mira must prepare the rota', LINES, 'summarise', [{ slideId: 's1', dimension: 'action-title', severity: 'minor', message: 'Names only Mira.' }])).toEqual(['Names only Mira.']);
        // Another fault of the same title does not hide it
        expect(await titles('Mira must prepare the rota', LINES, 'summarise', [{ slideId: 's1', dimension: 'action-title', severity: 'minor', message: 'The date is missing.' }])).toHaveLength(2);
        expect((await titles('Mira must prepare the rota', LINES, 'persuade')).join()).not.toContain('names some of the people');
    });
    it('the model is told, and told that a main topic has its own slide', () => {
        expect(SUMMARY_RULES).toContain('names nobody, unless every action on it is that person');
        expect(SUMMARY_RULES).toContain('A MAIN TOPIC HAS ITS OWN SLIDE');
    });
});
