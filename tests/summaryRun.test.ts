/** A summary shows that it is working, can be cancelled, and is not doubled without a word. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const notices: string[] = [];
const aborts: AbortController[] = [];
const reporters: { phases: string[]; ended: number }[] = [];
vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    Notice: class { constructor(text: string) { notices.push(text); } },
}));
vi.mock('../src/services/progress/progressReporter', () => ({
    ProgressReporter: class {
        private readonly seen = { phases: [] as string[], ended: 0 };
        constructor(options: { initialPhase: { params: { text: string } }; abortController: AbortController }) {
            this.seen.phases.push(options.initialPhase.params.text);
            reporters.push(this.seen);
            aborts.push(options.abortController);
        }
        setPhase(phase: { params: { text: string } }): void { this.seen.phases.push(phase.params.text); }
        succeed(): void { this.seen.ended++; }
    },
}));

import { inSummaryRun, summaryProgress, summaryReady, summarySignal, summaryStopped } from '../src/services/summaryRun';
import { en } from '../src/i18n/en';

const plugin = { t: en } as unknown as Parameters<typeof inSummaryRun>[0];

describe('summary run', () => {
    beforeEach(() => { notices.length = 0; reporters.length = 0; });

    it('says what is being summarised, and a second one says it has to wait', async () => {
        let release = () => { };
        const first = inSummaryRun(plugin, 'Garden', () => new Promise<void>((r) => { release = r; }));
        const second = vi.fn(async () => { });
        await inSummaryRun(plugin, 'Other', second);
        expect(second).not.toHaveBeenCalled();
        expect(notices).toEqual([en.messages.summaryAlreadyRunning]);
        expect(reporters.map((r) => r.phases)).toEqual([['Summarizing Garden…']]);
        summaryProgress('Section 2/3...');
        expect(reporters[0].phases.at(-1)).toBe('Section 2/3...');
        release();
        await first;
        expect(summarySignal()).toBeUndefined();
        expect(summaryStopped()).toBe(false);
    });

    it('after Cancel, says why the next one still waits, and keeps the old one stopped', async () => {
        let release = () => { };
        let stopped = false;
        const first = inSummaryRun(plugin, 'A', async () => {
            await new Promise<void>((r) => { release = r; });
            stopped = summaryStopped();
        });
        aborts.at(-1)!.abort();
        await inSummaryRun(plugin, 'B', async () => { });
        expect(notices).toEqual([en.messages.summaryStillStopping]);
        release();
        await first;
        expect(stopped).toBe(true);
    });

    it('lets the next one start once there is something to show, and ends after a failure', async () => {
        await inSummaryRun(plugin, 'A', async () => {
            summaryReady();
            await inSummaryRun(plugin, 'B', async () => { });
        });
        expect(reporters).toHaveLength(2);
        await expect(inSummaryRun(plugin, 'C', async () => { throw new Error('no'); })).rejects.toThrow('no');
        expect(summarySignal()).toBeUndefined();
    });
});
