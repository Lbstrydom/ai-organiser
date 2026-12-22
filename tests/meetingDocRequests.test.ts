/**
 * What the documents window's run sends is the same as before its wording was changed: every request, and their number. The fixture
 * was written by the code of 721b2a9a (`GOLDEN=write`), with long prompts kept as checksums.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { longTalk, screenshot, SHOTS } from './helpers/longMeeting';
import { NOTE, signal, TALK, world } from './helpers/meetingDocWorld';
import { listWorld, picked } from './helpers/taskListWorld';

const FIXTURE = resolve(__dirname, 'fixtures/meetingDocRequests.golden.json');
const recorded = (existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) : {}) as Record<string, unknown>;
function golden(name: string, value: unknown): void {
    if (process.env.GOLDEN === 'write') { recorded[name] = value; writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 1)}\n`); }
    expect(value).toEqual(recorded[name]);
}
const sum = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

describe('what is sent is unchanged', () => {
    it('for two screenshots of a long meeting', async () => {
        const sent: string[] = [];
        const w = await world({
            askText: async (prompt, maxTokens) => { sent.push(`text ${maxTokens} ${sum(prompt)}`); return { success: true, content: '{"links":[]}' }; },
            askPictures: async (parts, maxTokens) => { sent.push(`pictures ${maxTokens} ${sum(JSON.stringify(parts))}`); return { success: true, content: '{"pictures":[{"p":"P1","text":"Total 4.2 MEUR"}]}' }; },
        });
        w.state.files.set(TALK, longTalk(300));
        for (const path of SHOTS) w.state.disk.set(path, screenshot());
        await w.service.open(NOTE);
        const chosen = [];
        for (const diskPath of SHOTS) {
            const file = await w.service.read({ diskPath }, { notes: false, hidden: false });
            if (!file.ok) throw new Error(file.error);
            chosen.push({ picked: file.value, pictures: true });
        }
        const run = w.service.confirm(chosen);
        if (!run.ok) throw new Error(run.error);
        expect((await w.service.readPictures(run.value, signal(), () => {})).ok).toBe(true);
        expect((await w.service.find(run.value, signal(), () => {})).ok).toBe(true);
        golden('screenshots', { requests: run.value.preview.requests, transcriptSends: run.value.preview.transcriptSends, sent });
    });

    it('for a shared task list', async () => {
        const w = await listWorld();
        const p = await picked(w);
        const run = w.service.confirm(p.chosen);
        if (!run.ok) throw new Error(run.error);
        expect((await w.service.compareLists(run.value, signal(), () => {})).ok).toBe(true);
        golden('list', { plan: { first: run.value.preview.lists?.first, checks: run.value.preview.lists?.checks, talkSends: run.value.preview.lists?.talkSends }, sent: w.asked.map((a) => `${a.kind} ${sum(a.prompt)}`) });
    });
});
