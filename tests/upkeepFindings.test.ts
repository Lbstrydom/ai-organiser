import { describe, it, expect } from 'vitest';
import { withoutProposal } from '../src/services/upkeep/upkeepService';
import { renderReport } from '../src/services/upkeep/upkeepReport';
import { plural } from '../src/utils/plural';
import { en } from '../src/i18n/en';

const summary = { startedAt: '2026-01-02T10:00:00Z', durationMs: 5, status: 'ok', trigger: 'manual', totals: { 'agent-index-stale': 1 }, outcomes: [{ task: 'agentIndex', status: 'ok', omitted: 0 }] } as never;
const stale = { kind: 'agent-index-stale', added: 1, removed: 0, changed: 0, unreadable: 0 } as never;

describe('tidy-up findings', () => {
    it('leaves once it is dealt with', () => {
        const next = withoutProposal({ summary, proposals: [stale] }, stale);
        expect(next.proposals).toEqual([]);
        expect((next.summary as { totals: Record<string, number> }).totals['agent-index-stale']).toBe(0);
    });

    it('a saved report names things in words', () => {
        const text = renderReport(summary, [stale], 0);
        expect(text).toContain('List of notes for AI tools: done');
        expect(text).not.toMatch(/agentIndex|\(ok\)/);
    });

    it('counts one thing as one', () => {
        expect(plural(en.vaultUpkeep.foundNotice, 1)).toBe('The tidy-up found 1 thing to review.');
    });
});
