/** A check of Google Tasks that stops half-way still hands on what it learned; it says that it failed. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ok, err } from '../src/core/result';

const refresh = vi.fn();
vi.mock('../src/services/inboxSweep/tasksStatusService', async (orig) => ({ ...(await orig<object>()), refreshTaskStatus: (...a: unknown[]) => refresh(...a) as unknown }));
vi.mock('../src/services/inboxSweep/tasksExportService', async (orig) => ({ ...(await orig<object>()), pingTasksScript: async () => ok({ capabilities: ['status'] }) }));
vi.mock('../src/services/featureService', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: () => true }));

import { refreshStatuses } from '../src/services/inboxSweep/sweepCommit';

const plugin = (rememberDone: () => Promise<unknown>) => ({
    settings: { tasksReadBack: true, tasksListId: 'list', tasksScriptUrl: 'https://script.google.com/macros/s/AKfycbxInventedInventedInventedInvented/exec', sweepApprovals: [{ runId: 'a', tasks: [] }, { runId: 'b', tasks: [] }], sweepReportPath: '' },
    secretStorageService: { getSecret: async () => 'invented' }, plaudImport: { actions: { rememberDone } },
    app: { vault: { getAbstractFileByPath: () => null } },
}) as never;

describe('after a status check', () => {
    beforeEach(() => { refresh.mockReset(); });
    const fine = ok({ batch: { items: [], errors: [], warnings: [], isPartial: false } });
    it('what is done goes to the actions record, also when the second list could not be read', async () => {
        const kept = vi.fn(async () => ok(undefined));
        refresh.mockResolvedValueOnce(fine).mockResolvedValueOnce(err('tasks-unreachable'));
        expect(await refreshStatuses(plugin(kept))).toEqual({ ok: false, error: 'tasks-unreachable' });
        expect(kept).toHaveBeenCalledTimes(1);
        refresh.mockResolvedValue(fine);
        expect((await refreshStatuses(plugin(kept))).ok).toBe(true);
        expect(kept).toHaveBeenCalledTimes(2);
    });
});
