/**
 * Settings migration hardening: malformed stored values may not widen a scope, throw, or erase
 * recovery state. Each guard has a negative control (the well-formed value still passes).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import {
    DEFAULT_SETTINGS, UNMATCHABLE_SCOPE_FOLDER, canonicalRpmMap, isPlainRecord, migrateAgentIndexAndInventorySettings,
    migrateOldSettings, migrateSweepSettings, restrictiveFolderList, toNumberSafe,
} from '../src/core/settings';
import { isInIndexScope } from '../src/services/agentIndex/agentIndexService';

type Stored = Record<string, any>;
const fresh = (over: Stored = {}): Stored => ({ ...structuredClone(DEFAULT_SETTINGS), ...over });
const scope = (include: string[]) => ({ includeFolders: include, excludeFolders: [], includeAliases: false, includeHeadings: false, frontmatterKeys: [], exportUnresolvedLinks: false });

describe('an unusable include list keeps the index narrow', () => {
    it.each([[[null]], [[1, {}]], [{}], [42], [true]])('%j becomes the unmatchable folder, never the whole vault', (bad) => {
        const s = fresh({ agentIndexIncludeFolders: bad });
        migrateAgentIndexAndInventorySettings(s);
        expect(s.agentIndexIncludeFolders).toEqual([UNMATCHABLE_SCOPE_FOLDER]);
        // the real consequence: no note is in scope (an empty list would put every note in scope)
        expect(isInIndexScope('Projects/Plan.md', scope(s.agentIndexIncludeFolders))).toBe(false);
    });

    it('control: an empty, absent or blank value is the genuine whole-vault list', () => {
        for (const v of [[], undefined, null, '', '   ']) {
            const s = fresh({ agentIndexIncludeFolders: v });
            migrateAgentIndexAndInventorySettings(s);
            expect(s.agentIndexIncludeFolders).toEqual([]);
        }
        expect(isInIndexScope('Projects/Plan.md', scope([]))).toBe(true);
    });

    it('control: usable entries are kept and the bad ones dropped', () => {
        expect(restrictiveFolderList(['Notes', null, ' Work ', ''])).toEqual(['Notes', 'Work']);
        expect(restrictiveFolderList('Notes')).toEqual(['Notes']);
    });

    it('is idempotent: a second load keeps the same list', () => {
        const s = fresh({ agentIndexIncludeFolders: [null] });
        migrateAgentIndexAndInventorySettings(s);
        migrateAgentIndexAndInventorySettings(s);
        expect(s.agentIndexIncludeFolders).toEqual([UNMATCHABLE_SCOPE_FOLDER]);
    });
});

describe('shape and number guards', () => {
    it('isPlainRecord rejects arrays, null and primitives', () => {
        expect([[], null, 'x', 1, undefined].some(isPlainRecord)).toBe(false);
        expect(isPlainRecord({})).toBe(true);
    });

    it('toNumberSafe never calls Number() on an object', () => {
        expect(toNumberSafe({ toString: null })).toBeNaN();
        expect(toNumberSafe(null)).toBeNaN();
        expect(toNumberSafe(true)).toBeNaN();
        expect(toNumberSafe('512')).toBe(512);
        expect(toNumberSafe(7)).toBe(7);
    });

    it('a hostile visualEmbeddingDim does not throw and falls back to the default', () => {
        const stored = fresh({ visualEmbeddingDim: { toString: null } });
        let out: Stored | null = null;
        expect(() => { out = migrateOldSettings(stored); }).not.toThrow();
        expect(out!.visualEmbeddingDim).toBe(DEFAULT_SETTINGS.visualEmbeddingDim);
    });

    it('control: a string dimension that is valid becomes a real number', () => {
        const out = migrateOldSettings(fresh({ visualEmbeddingDim: '1024' }))!;
        expect(out.visualEmbeddingDim).toBe(1024);
    });

    // The canonical value each record-shaped setting must take when it is stored as an array.
    const canonical: Array<[string, (out: Stored) => unknown]> = [
        ['azureCapabilities', () => expect.any(Object)],
        ['presentationModelRoles', () => ({ storyboardGenerator: null, independentCritic: null, slideDesigner: null })],
        ['presLayout', () => ({ railCollapsed: false, railWidthPx: 360, filmstripCollapsed: false })],
        ['azureDeployments', () => DEFAULT_SETTINGS.azureDeployments],
        ['azureApiVersionOverride', () => DEFAULT_SETTINGS.azureApiVersionOverride],
        ['taskModels', () => expect.objectContaining(Object.fromEntries(Object.keys(DEFAULT_SETTINGS.taskModels).map((k) => [k, expect.anything()])))],
    ];
    it.each(canonical)('%s stored as an array becomes its canonical object and survives JSON', (key, expected) => {
        const out = migrateOldSettings(fresh({ [key]: [] }))!;
        expect(Array.isArray(out[key])).toBe(false);
        expect(out[key]).toEqual(expected(out));
        expect(JSON.parse(JSON.stringify(out[key]))).toEqual(out[key]);
    });

    it('control: a well-formed record keeps its content', () => {
        const out = migrateOldSettings(fresh({ presentationModelRoles: { storyboardGenerator: 'm1', independentCritic: 'm2' } }))!;
        expect(out.presentationModelRoles).toEqual({ storyboardGenerator: 'm1', independentCritic: 'm2', slideDesigner: null });
    });

    it('azureCapabilities stored as an array gets its named seeds on the real object', () => {
        const caps = migrateOldSettings(fresh({ azureCapabilities: [], azureFirstMode: true, cloudServiceType: 'azure-claude' }))!.azureCapabilities as Stored;
        expect(Array.isArray(caps)).toBe(false);
        expect(Object.keys(JSON.parse(JSON.stringify(caps)))).toEqual(expect.arrayContaining(['transcription', 'embeddings', 'websearch', 'tts']));
    });

    it('an array is not an RPM map', () => {
        expect(canonicalRpmMap([5, 6])).toEqual({});
        expect(canonicalRpmMap({ 'gpt-x': 50 })).toEqual({ 'gpt-x': 50 });
    });
});

const goodRecord = (runId: string) => ({
    runId, createdAt: '2026-12-01T00:00:00Z', reportPath: 'r.md', listId: undefined,
    tasks: [{ id: 't1', text: 'do it', context: '', sourcePath: 'a.md', sourceHash: 'h', state: 'approved' }],
    dispositions: [{ sourcePath: 'a.md', sourceHash: 'h', markSwept: true }],
});

describe('an unusable approval record is set aside, not deleted', () => {
    it('keeps the good record, quarantines the bad one verbatim', () => {
        const bad = { ...goodRecord('run-bad'), tasks: [{ id: 't1' }] };
        const s: Stored = { sweepApprovals: [goodRecord('run-ok'), bad] };
        migrateSweepSettings(s);
        expect(s.sweepApprovals.map((r: Stored) => r.runId)).toEqual(['run-ok']);
        expect(s.sweepApprovalsQuarantine).toEqual([bad]);
    });

    it('a record missing a required field is quarantined too', () => {
        const noRun = { createdAt: 'x', reportPath: 'r.md', tasks: [], dispositions: [] };
        const s: Stored = { sweepApprovals: [noRun] };
        migrateSweepSettings(s);
        expect(s.sweepApprovals).toEqual([]);
        expect(s.sweepApprovalsQuarantine).toEqual([noRun]);
    });

    it('is idempotent and never re-quarantines what is already set aside', () => {
        const bad = { ...goodRecord('run-bad'), dispositions: [{}] };
        const s: Stored = { sweepApprovals: [bad] };
        migrateSweepSettings(s);
        migrateSweepSettings(s);
        expect(s.sweepApprovalsQuarantine).toHaveLength(1);
    });

    it('never trims the quarantine: every rejected record is kept, in order', () => {
        const s: Stored = { sweepApprovals: Array.from({ length: 60 }, (_, i) => ({ runId: `r${i}`, tasks: 'bad' })) };
        migrateSweepSettings(s);
        expect(s.sweepApprovalsQuarantine.map((r: Stored) => r.runId)).toEqual(Array.from({ length: 60 }, (_, i) => `r${i}`));
        // and a later load adds to it without losing any earlier record
        s.sweepApprovals = [{ runId: 'late', tasks: 'bad' }];
        migrateSweepSettings(s);
        expect(s.sweepApprovalsQuarantine).toHaveLength(61);
        expect(s.sweepApprovalsQuarantine[0].runId).toBe('r0');
    });

    it('control: an all-valid list is untouched and the quarantine stays empty', () => {
        const s: Stored = { sweepApprovals: [goodRecord('a'), goodRecord('b')] };
        migrateSweepSettings(s);
        expect(s.sweepApprovals).toHaveLength(2);
        expect(s.sweepApprovalsQuarantine).toEqual([]);
    });
});

describe('Azure-first with no stored provider is reconciled', () => {
    it('an absent cloudServiceType no longer skips the reconciliation', () => {
        const stored = fresh({ azureFirstMode: true, cloudApiKey: 'personal-key' });
        delete stored.cloudServiceType;
        const out = migrateOldSettings(stored)!;
        expect(out.cloudServiceType).toBe('azure-claude');
    });

    it('a workplaceMode rename with no provider reaches the same state', () => {
        const stored = fresh({ workplaceMode: true });
        delete stored.azureFirstMode;
        delete stored.cloudServiceType;
        expect(migrateOldSettings(stored)!.cloudServiceType).toBe('azure-claude');
    });

    it('control: a stored personal provider is still remembered and replaced', () => {
        const out = migrateOldSettings(fresh({ azureFirstMode: true, cloudServiceType: 'claude', preAzureFirstProvider: '' }))!;
        expect(out.cloudServiceType).toBe('azure-claude');
        expect(out.preAzureFirstProvider).toBe('claude');
    });

    it('control: Azure-first off leaves a missing provider alone', () => {
        const stored = fresh({ azureFirstMode: false });
        delete stored.cloudServiceType;
        expect(migrateOldSettings(stored)!.cloudServiceType).toBeUndefined();
    });
});

describe('an unreadable exclusion list closes the index instead of widening it', () => {
    it.each([[[null]], [['Private', 7]], [{}], [42]])('%j keeps the chosen folders visible but matching nothing', (bad) => {
        const s = fresh({ agentIndexIncludeFolders: ['Projects'], agentIndexExcludeFolders: bad });
        migrateAgentIndexAndInventorySettings(s);
        expect(s.agentIndexIncludeFolders).toEqual([`${UNMATCHABLE_SCOPE_FOLDER}/Projects`]);
        expect(isInIndexScope('Projects/Plan.md', scope(s.agentIndexIncludeFolders))).toBe(false);
        migrateAgentIndexAndInventorySettings(s);
        expect(s.agentIndexIncludeFolders).toEqual([`${UNMATCHABLE_SCOPE_FOLDER}/Projects`]);
    });

    it('closes a whole-vault scope too, and leaves a readable list alone', () => {
        const closed = fresh({ agentIndexExcludeFolders: [null] });
        migrateAgentIndexAndInventorySettings(closed);
        expect(closed.agentIndexIncludeFolders).toEqual([UNMATCHABLE_SCOPE_FOLDER]);
        const fine = fresh({ agentIndexIncludeFolders: ['Projects'], agentIndexExcludeFolders: ['Private', ''] });
        migrateAgentIndexAndInventorySettings(fine);
        expect(fine.agentIndexIncludeFolders).toEqual(['Projects']);
        expect(fine.agentIndexExcludeFolders).toEqual(['Private']);
    });
});
