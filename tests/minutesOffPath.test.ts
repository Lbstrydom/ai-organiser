// @vitest-environment happy-dom
/**
 * Reading the whole meeting at once is opt-in. Without it every request the minutes service makes (text, options, order) and every
 * result is what it was before that way of working existed. The golden file was captured on the code as it was then; it holds
 * hashes, because the requests of a long meeting are large. Capture again ONLY on a base without this feature's changes:
 * `UPDATE_MINUTES_GOLDEN=1 npx vitest run tests/minutesOffPath.test.ts`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { vi } from 'vitest';

vi.mock('obsidian', async () => {
    const actual = await vi.importActual('./mocks/obsidian');
    return { ...actual, Notice: class { /* silent */ } };
});

import { MinutesService, type MinutesGenerationInput } from '../src/services/minutesService';
import { getStyleSystemPrompt } from '../src/services/prompts/minutesPrompts';
import { App, createTFile } from './mocks/obsidian';
import { sha256Of as hash } from './helpers/testUtils';

const GOLDEN = 'tests/fixtures/minutesOffPath.golden.json';

const ANSWER = JSON.stringify({
    metadata: { title: 'Garden plan', date: '2026-03-04', start_time: '', end_time: '', timezone: '', meeting_context: 'internal', output_audience: 'internal', confidentiality_level: 'internal', chair: '', minute_taker: '', location: '', quorum_present: null },
    participants: [{ name: 'Anna' }, { name: 'Ben' }],
    agenda: [],
    decisions: [{ id: 'D1', text: 'Plant the hedge in April', owner: 'Anna', due_date: '', confidence: 'high', source_timecodes: ['00:10'] }],
    actions: [{ id: 'A1', text: 'Order the hedge', owner: 'Ben', due_date: '2026-03-20', confidence: 'high', source_timecodes: ['00:20'] }],
    risks: [], notable_points: [{ id: 'N1', text: 'The hedge needs water in summer.', confidence: 'high' }], open_questions: [], deferred_items: [],
});

const talk = (n: number): string => Array.from({ length: n }, (_, i) => `[${String(Math.floor(i / 6)).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}] ${i % 2 ? 'Anna' : 'Ben'}: Invented sentence number ${i} about the garden and the hedge.`).join('\n');

function input(transcript: string, over: Partial<MinutesGenerationInput> = {}): MinutesGenerationInput {
    return {
        metadata: {
            title: 'Garden plan', date: '2026-03-04', startTime: '', endTime: '', timezone: '', meetingContext: 'internal', outputAudience: 'internal',
            confidentialityLevel: 'internal', chair: '', location: '', agenda: [], dualOutput: false, obsidianTasksFormat: false, minuteTaker: '',
        },
        participantsRaw: 'Anna\nBen', transcript, outputFolder: 'Meetings', ...over,
    };
}

async function record(run: (s: MinutesService) => Promise<unknown>, answer: string = ANSWER): Promise<unknown> {
    const calls: unknown[] = [];
    const files: string[] = [];
    const app = new App() as any;
    const made = new Set<string>();
    app.vault.create = async (path: string, content: string) => { files.push(path, hash(content)); made.add(path); return createTFile(path); };
    app.vault.createFolder = async (path: string) => { made.add(path); };
    app.vault.getAbstractFileByPath = (path: string) => (made.has(path) ? createTFile(path) : null);
    const plugin = {
        app, busyStatusBarEl: null,
        settings: { serviceType: 'cloud', cloudServiceType: 'claude', cloudModel: 'latest-sonnet', summaryLanguage: '', minutesStyle: 'standard', enableSpeakerLabelling: false, enableLLMAudit: false, protectedFolders: [] },
        t: { minutes: {}, settings: {}, messages: { aiProcessing: '', minutesValidationWarnings: '{count} warnings' } },
        llmService: {
            summarizeText: async (prompt: string, options: Record<string, unknown> = {}) => {
                const { stablePrefix, ...rest } = options;
                calls.push({ prompt: hash(prompt), chars: prompt.length, prefix: hash(String(stablePrefix ?? '')), options: rest });
                return { success: true, content: answer };
            },
        },
    } as any;
    const result = await run(new MinutesService(plugin));
    return { calls, files, result: hash(JSON.stringify(result)) };
}

async function all(): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    const notify = (): void => undefined;
    for (const [name, text] of [['short', talk(40)], ['long', talk(2400)]] as const) {
        out[`pipeline ${name}`] = await record((s) => s.generateMinutesContent(input(text), { notify }));
        out[`window ${name}`] = await record((s) => s.generateMinutes(input(text, { minutesStyle: 'detailed', useGTD: true, dictionaryContent: 'Hedge: a row of shrubs', customInstructions: 'Keep it plain' })));
    }
    for (const minutesStyle of ['smart-brevity', 'standard', 'detailed', 'guided'] as const) {
        for (const dualOutput of [false, true]) out[`prompt ${minutesStyle} ${dualOutput}`] = hash(getStyleSystemPrompt({ minutesStyle, outputLanguage: 'English', dualOutput, styleReference: 'Plain prose.', useGTD: dualOutput }));
    }
    return out;
}

describe('minutes without whole reading', () => {
    it('makes the same requests and the same result as before the feature', async () => {
        const now = await all();
        if (process.env.UPDATE_MINUTES_GOLDEN === '1' || !existsSync(GOLDEN)) {
            expect(process.env.UPDATE_MINUTES_GOLDEN, 'the golden file is missing').toBe('1');
            writeFileSync(GOLDEN, `${JSON.stringify(now, null, 2)}\n`);
        }
        expect(now).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
    });

    it('a long meeting is really read in parts, so the golden file covers that path', async () => {
        const r = await record((s) => s.generateMinutesContent(input(talk(2400)), { notify: () => undefined })) as { calls: unknown[] };
        expect(r.calls.length).toBeGreaterThan(2);
    });
});

describe('a minutes answer without its details block', () => {
    it('takes them from the window instead of failing', async () => {
        const bare = JSON.stringify({ ...JSON.parse(ANSWER), metadata: undefined });
        let title: unknown;
        await record(async (s) => { const r = await s.generateMinutes(input(talk(6))); title = r.json.metadata.title; return r; }, bare);
        expect(title).toBe('Garden plan');
    });
});
