/**
 * Measured objectives (not gates). Skipped in `npm test`; run with `AIO_BENCH=1 npx vitest run tests/bench/meetingPipelineBench.test.ts`.
 * It prints p50/p95 over 20 runs for: the review model on 200 notes / 2 000 lines, ledger recovery on 100 000 records, and the pipeline's own
 * compute (budget fit + note render) for a 60-minute transcript. Provider time (transcription, the model) is not here: it is measured on a live setup.
 */
import { describe, it, expect } from 'vitest';
import { parseMeetingActions } from '../../src/services/meetingPipeline/meetingActions';
import { buildReviewModel, type ScannedMeeting } from '../../src/services/meetingPipeline/reviewModel';
import { emptyLedger, replayLog, serialiseLogRecord } from '../../src/services/meetingPipeline/meetingActionsLedger';
import { fitToBudget } from '../../src/services/meetingPipeline/generateMeetingContent';
import { planWrite } from '../../src/services/meetingPipeline/meetingNoteWriter';
import type { MeetingContent } from '../../src/services/meetingPipeline/meetingNoteFormat';

const RUNS = 20;
const pct = (xs: number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1)];
async function time(fn: () => unknown | Promise<unknown>): Promise<{ p50: number; p95: number }> {
    const ms: number[] = [];
    for (let i = 0; i < RUNS; i++) { const t = performance.now(); await fn(); ms.push(performance.now() - t); }
    return { p50: Math.round(pct(ms, 0.5) * 10) / 10, p95: Math.round(pct(ms, 0.95) * 10) / 10 };
}
const report = (name: string, r: { p50: number; p95: number }, objective: number): void => {
    process.stdout.write(`BENCH ${name}: p50 ${r.p50} ms, p95 ${r.p95} ms (objective p95 <= ${objective} ms)\n`);
};

const note = (n: number): string => {
    const lines = ['## Actions'];
    for (const who of ['Louis', 'Alice', 'Bob']) {
        lines.push(`### ${who}`);
        for (let i = 0; i < 3; i++) lines.push(`- [ ] Follow up item ${n}-${who}-${i} with the team ^aio-${(n * 9 + i).toString(36).padStart(6, 'a').slice(-6)}`);
    }
    return `${lines.join('\n')}\n`;
};

describe.skipIf(process.env.AIO_BENCH !== '1')('meeting pipeline measured objectives', () => {
    it('review model: 200 notes, about 2 000 lines', async () => {
        const meetings: ScannedMeeting[] = Array.from({ length: 200 }, (_, n) => ({
            notePath: `m${n}.md`, title: `Meeting ${n}`, recorded: '2026-12-01', meetingId: `123e4567-e89b-12d3-a456-4266141${String(n).padStart(5, '0')}`,
            voice: false, parsed: parseMeetingActions(note(n), ['Louis'], false),
        }));
        const lines = meetings.reduce((a, m) => a + m.parsed.lines.length, 0);
        const model = await buildReviewModel(meetings, emptyLedger(), []);
        // Positive control: the model really holds every row, so a fast time is not an empty one.
        expect(model.meetings.reduce((a, m) => a + m.rows.length, 0)).toBe(lines);
        const r = await time(async () => { await buildReviewModel(meetings, emptyLedger(), []); });
        process.stdout.write(`BENCH review fixture: ${meetings.length} notes, ${lines} action lines\n`);
        report('review model', r, 1000);
        expect(r.p95).toBeGreaterThan(0);
    });

    it('recovery: 100 000 log records', async () => {
        let text = '';
        for (let i = 1; i <= 100_000; i++) {
            text += serialiseLogRecord({ seq: i, key: `${(i % 20_000).toString(36)}:k${i}`, revision: { fingerprint: `f${i}`, text: 't', decision: 'dismiss', state: 'dismissed', kind: 'next_action', at: '2026-12-01T00:00:00.000Z' } });
        }
        const r = await time(() => replayLog(emptyLedger(), text));
        report('recovery (100 000 records)', r, 5000);
        expect(r.p95).toBeGreaterThan(0);
    });

    it('60-minute meeting: the pipeline\'s own compute (no provider time)', async () => {
        const lines = Array.from({ length: 1100 }, (_, i) => ({ at: i * 3, speaker: ['Louis', 'Alice', 'Bob'][i % 3], text: `Sentence ${i} about the quarterly plan and what each person will do next.` }));
        const content: MeetingContent = {
            kind: 'meeting',
            glance: { purpose: 'p', coreIssue: 'c', keyFacts: [{ text: 'fact', at: '00:10' }], options: ['a'], nextSteps: ['n'] },
            actions: Array.from({ length: 30 }, (_, i) => ({ text: `Action ${i}`, owner: ['Louis', 'Alice', 'Bob'][i % 3] })),
            minutes: Array.from({ length: 120 }, (_, i) => `Paragraph ${i} of the minutes.`).join('\n\n'),
        };
        const body = '---\naio-meeting-id: 123e4567-e89b-12d3-a456-426614174000\naio-note-type: meeting\n---\n# T\n![[a.mp3]]\n';
        const r = await time(() => { fitToBudget(lines, 60_000); planWrite(body, { meetingId: '123e4567-e89b-12d3-a456-426614174000', kind: 'meeting' }, content, { writeId: 'w', myNames: ['Louis'] }); });
        report('60-minute meeting compute', r, 600_000);
        expect(r.p95).toBeGreaterThan(0);
    });
});
