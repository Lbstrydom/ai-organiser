import { describe, expect, it } from 'vitest';
import { clearDraft, loadDraft, saveDraft, type DraftPorts } from '../src/ui/modals/meetingNamesDraft';

const make = (start: unknown = null): { p: DraftPorts; at: { now: number }; value: () => unknown } => {
    let v = start;
    const at = { now: 1_000_000_000_000 };
    return { p: { load: () => v, save: (x) => { v = x; }, now: () => at.now }, at, value: () => v };
};

describe('naming draft', () => {
    it('keeps a choice for its meeting and speakers only, and clears it', () => {
        const m = make();
        saveDraft(m.p, 'm1', 'abc', [['Speaker 1', { id: 'p1', name: 'Ida Roe' }]], [{ name: 'Lars Vik' }]);
        expect(loadDraft(m.p, 'm1', 'abc')?.slots).toEqual([['Speaker 1', { id: 'p1', name: 'Ida Roe' }]]);
        expect(loadDraft(m.p, 'm2', 'abc')).toBeNull();
        expect(loadDraft(m.p, 'm1', 'other-speakers')).toBeNull();
        clearDraft(m.p, 'm1');
        expect(loadDraft(m.p, 'm1', 'abc')).toBeNull();
        expect(m.value()).toBeNull();
    });
    it('an empty choice is stored as it is; old, garbled and surplus drafts are dropped', () => {
        const m = make({ old: { sha: 's', at: 1, slots: [], ticked: [{ name: 'X' }] }, bad: 7 });
        expect(saveDraft(m.p, 'm1', 's', [], [])).toBe(true);
        expect(loadDraft(m.p, 'm1', 's')).toEqual(expect.objectContaining({ slots: [], ticked: [] }));
        expect(loadDraft(m.p, 'old', 's')).toBeNull();
        for (let i = 0; i < 30; i++) { m.at.now += 1; saveDraft(m.p, `n${i}`, 's', [], [{ name: `P${i}` }]); }
        expect(Object.keys(m.value() as object)).toHaveLength(20);
        expect(loadDraft(m.p, 'n29', 's')).not.toBeNull();
        expect(loadDraft(m.p, 'n0', 's')).toBeNull();
    });
    it('a failed read is not "no drafts": nothing is written over it', () => {
        let wrote = 0;
        const p: DraftPorts = { load: () => { throw new Error('no storage'); }, save: () => { wrote++; }, now: () => 5 };
        expect(saveDraft(p, 'm1', 's', [], [{ name: 'X' }])).toBe(false);
        clearDraft(p, 'm1');
        expect(loadDraft(p, 'm1', 's')).toBeNull();
        expect(wrote).toBe(0);
    });
    it('a failed write says so', () => {
        const p: DraftPorts = { load: () => null, save: () => { throw new Error('full'); }, now: () => 5 };
        expect(saveDraft(p, 'm1', 's', [], [{ name: 'X' }])).toBe(false);
    });
    it('too many choices are refused, never cut', () => {
        const m = make();
        const many = Array.from({ length: 501 }, (_, i): [string, { name: string }] => [`L${i}`, { name: 'X' }]);
        expect(saveDraft(m.p, 'm1', 's', many, [])).toBe(false);
        expect(loadDraft(m.p, 'm1', 's')).toBeNull();
        expect(saveDraft(m.p, 'm1', 's', many.slice(0, 500), [])).toBe(true);
        expect(loadDraft(m.p, 'm1', 's')?.slots).toHaveLength(500);
    });
});
