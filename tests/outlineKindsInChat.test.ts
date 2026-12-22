/** The outline step of the slides chat: the request picks the kind, one click drafts the other, and nothing is left out in silence. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { buildDeckFromStoryline } from '../src/services/chat/consultantStoryboardPipeline';
import { NOTE_LEVELS, TOPIC_LINES } from './helpers/outlineMeetingNote';

vi.stubGlobal('window', globalThis);
const t = en.modals.unifiedChat;
const slide = (id: string, title: string, lines: string[]) => ({ id, role: 'insight', action_title: title, core_message: lines.join(' '), evidence_span_ids: ['e1'], suggested_visual: 'none', visual_data: { type: 'none' } });
const reply = (thesis: string, lines: string[]) => JSON.stringify({ schemaVersion: 1, thesis, slides: [slide('s1', `${thesis} is told here`, lines), slide('s2', 'The second slide adds the rest', ['More'])] });
const SUMMARY = 'You prepare a slide outline that SUMMARISES';

interface Inner {
    pendingStoryline: Record<string, unknown> | null;
    runConsultantStage(r: unknown, sources: unknown[]): Promise<{ early: string }>;
    handlePendingStoryline(r: unknown): Promise<{ early: string }>;
    tryHandleSearchCommand(r: unknown): Promise<unknown>;
    getActionDescriptors(x: unknown): Array<{ id: string; labelKey: string }>;
    handleAction(id: string, ctx: unknown, cb: unknown): Promise<void>;
    getSerializableState(): Record<string, unknown>;
    restoreState(x: unknown): boolean;
    sourceService: unknown;
}

let prompts: string[];
let answer: (prompt: string) => { success: boolean; content?: string; error?: string };
const send = vi.fn();
function setup(noteContent: string | undefined = NOTE_LEVELS) {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), serviceType: 'cloud', cloudServiceType: 'claude', cloudModel: 'latest-sonnet', cloudApiKey: 'x' };
    const app = { secretStorage: { getSecret: () => null } };
    const plugin = { app, settings, t: en, secretStorageService: { isAvailable: () => false, getSecret: async () => null, getProviderKey: async () => null } };
    const llmCtx = { settings, llmService: { summarizeText: vi.fn(async (prompt: string) => { prompts.push(prompt); return answer(prompt); }) } };
    const ctx = { app, plugin, fullPlugin: plugin, options: { noteContent } };
    const run = (query: string, effectiveQuery = query) => ({ ctx, llmCtx, abort: new AbortController(), originalQuery: query, effectiveQuery, noteContent, streamCb: {}, history: '' });
    const handler = new PresentationModeHandler({ send }) as unknown as Inner;
    return { handler, run, ctx };
}
beforeEach(() => {
    prompts = []; send.mockReset();
    answer = (p) => ({ success: true, content: p.includes('INDEPENDENT') ? '[]' : p.startsWith(SUMMARY) ? reply('Summary', ['Ticket income reached 48,200']) : reply('Argument', ['Repair the roof']) });
});
const drafts = () => prompts.filter((p) => !p.includes('INDEPENDENT'));

describe('the kind of outline', () => {
    it('a request for a summary gets a summary, with the whole note in the prompt and what it left out named', async () => {
        const { handler, run } = setup();
        const { early } = await handler.runConsultantStage(run('Create an executive summary of this meeting'), []);
        expect(drafts()[0].startsWith(SUMMARY)).toBe(true);
        for (const line of TOPIC_LINES) expect(drafts()[0]).toContain(line);
        expect(early).toContain('**In one line:** Summary');
        expect(early).toMatch(/Left out: In short, Decided, .*Reply to add any of them/);
        expect(prompts.find((p) => p.includes('INDEPENDENT'))).toContain('SUMMARISES the source below');
    });
    it('anything else stays the persuading outline, and the project text does not decide', async () => {
        const { handler, run } = setup();
        const { early } = await handler.runConsultantStage(run('Make slides from this note', 'Project: weekly summary\n\nMake slides from this note'), []);
        expect(drafts()[0]).toContain('Write a "ghost deck"');
        expect(early).toContain('**Thesis:** Argument');
        // Making a case means choosing: whole sections are named, never single points
        expect(early).toMatch(/Left out: /);
        expect(early).not.toMatch(/\d+ of \d+ points/);
        expect(prompts.find((p) => p.includes('INDEPENDENT'))).toContain('LADDERING');
    });
    it('says so when the source was too long to read whole', async () => {
        const { handler, run } = setup(Array.from({ length: 30_000 }, (_, i) => `Line ${i} about the slipway and the boats.`).join('\n'));
        const { early } = await handler.runConsultantStage(run('Summarise this'), []);
        expect(early).toContain('Too long to read whole: only the first part of these was used: the open note.');
    });
    it('keeps the open note first when it is attached as well', async () => {
        const { handler, run } = setup('# Boats\n\nThe slipway is closed.');
        await handler.runConsultantStage(run('Summarise this'), [{ kind: 'note', ref: 'Other.md', content: 'The rota is new.' }, { kind: 'note', ref: 'Boats.md', content: '# Boats\n\nThe slipway is closed.' }]);
        expect((handler.pendingStoryline?.catalog as Array<{ source_ref: string }>).map((s) => s.source_ref)).toEqual(['active note', 'Other.md']);
    });
    it('reads a note once when it is open and attached', async () => {
        const { handler, run } = setup('# Boats\n\nThe slipway is closed.');
        await handler.runConsultantStage(run('Summarise this'), [{ kind: 'note', ref: 'Boats.md', content: '# Boats\n\nThe slipway is closed.' }]);
        expect(drafts()[0].split('The slipway is closed.')).toHaveLength(2);
    });
});

describe('the switch', () => {
    const click = async (h: Inner, ctx: unknown): Promise<string> => { await h.handleAction('switch-outline-kind', ctx, {}); return send.mock.lastCall?.[0] as string; };

    it('one click drafts the other kind from the same request; the way back needs no model', async () => {
        const { handler, run, ctx } = setup();
        const first = await handler.runConsultantStage(run('Make slides from this note'), []);
        expect(handler.getActionDescriptors(en).map((d) => d.labelKey)).toContain('actionOutlineSummarise');
        const text = await click(handler, ctx);
        expect(text).toBe(t.actionOutlineSummarise);
        const second = await handler.handlePendingStoryline(run(text));
        expect(second.early).toContain('**In one line:** Summary');
        expect(drafts()[1]).toContain('Make slides from this note');
        const calls = prompts.length;
        expect(handler.getActionDescriptors(en).map((d) => d.labelKey)).toContain('actionOutlinePersuade');
        const back = await handler.handlePendingStoryline(run(await click(handler, ctx)));
        expect(prompts).toHaveLength(calls);
        expect(back.early).toBe(first.early);
    });
    it('a failed draft leaves the outline as it was', async () => {
        const { handler, run } = setup();
        await handler.runConsultantStage(run('Make slides from this note'), []);
        const before = JSON.stringify(handler.pendingStoryline);
        answer = () => ({ success: false, error: 'no answer' });
        const { early } = await handler.handlePendingStoryline(run(t.actionOutlineSummarise));
        expect(early).toContain('no answer');
        expect(JSON.stringify(handler.pendingStoryline)).toBe(before);
    });
    it('a change to a summary is asked for as a summary, and what is left out is told again', async () => {
        const { handler, run } = setup();
        await handler.runConsultantStage(run('Summarise this'), []);
        const { early } = await handler.handlePendingStoryline(run('Add the ferry'));
        expect(drafts()[1]).toContain('This outline SUMMARISES its sources');
        expect(early).toContain('Left out:');
    });
    it('is kept with the conversation, and an older one opens without it', async () => {
        const { handler, run } = setup();
        await handler.runConsultantStage(run('Summarise this'), []);
        await handler.handlePendingStoryline(run(t.actionOutlinePersuade));
        const saved = JSON.parse(JSON.stringify(handler.getSerializableState())) as { pendingStoryline: Record<string, unknown> };
        const again = setup();
        expect(again.handler.restoreState(saved)).toBe(true);
        const calls = prompts.length;
        expect((await again.handler.handlePendingStoryline(again.run(t.actionOutlineSummarise))).early).toContain('**In one line:** Summary');
        expect(prompts).toHaveLength(calls);
        for (const k of ['kind', 'draft', 'chat', 'other']) delete saved.pendingStoryline[k];
        const old = setup();
        expect(old.handler.restoreState(saved)).toBe(true);
        expect(old.handler.getActionDescriptors(en).map((d) => d.id)).toEqual(['save-storyline-note', 'create-deck-from-storyline']);
    });
    it('spans found by /search get ids of their own', async () => {
        const { handler, run } = setup();
        await handler.runConsultantStage(run('Summarise this'), []);
        handler.sourceService = { resolve: async () => ({ usable: [{ kind: 'web-search', ref: 'ferries', content: '# Ferry news\n\nThe winter line is gone.' }] }) };
        await handler.tryHandleSearchCommand(run('/search winter ferry'));
        handler.sourceService = { resolve: async () => ({ usable: [{ kind: 'web-search', ref: 'tides', content: 'High water at noon in the inner harbour. '.repeat(60_000) }] }) };
        expect(JSON.stringify(await handler.tryHandleSearchCommand(run('/search tides')))).toContain('Too long to read whole');
        const ids = (handler.pendingStoryline?.catalog as Array<{ id: string }>).map((s) => s.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe('a summary that was saved as a note', () => {
    it('is still checked as a summary when the slides are made from it', async () => {
        const { handler, run } = setup();
        answer = () => ({ success: true, content: reply('Summary', ['The committee chose oak; the larch goes back']).replace('Summary is told here', 'The board approved the budget; work awaits the council') });
        await handler.runConsultantStage(run('Summarise this'), []);
        const md = handler.pendingStoryline?.storylineMarkdown as string;
        const built = (text: string) => { const r = buildDeckFromStoryline(text, []); if (!r.ok) throw new Error(r.error); return JSON.stringify([...r.value.audit.bySlide]); };
        expect(built(md)).not.toBe(built(md.replace('**In one line:**', '**Thesis:**')));
    });
});
