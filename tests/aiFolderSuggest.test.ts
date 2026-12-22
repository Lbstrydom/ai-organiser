/** "Suggest a folder": the candidate list, the prompt, reading the answer, and the guarded call (nothing kept out is sent). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));
const summarize = vi.fn();
vi.mock('../src/services/llmFacade', () => ({ pluginContext: (p: unknown) => p, summarizeText: (...a: unknown[]) => summarize(...a) }));
let folders: string[] = [];
let hidden: string[] = [];
vi.mock('../src/services/filing/otherFolders', async (orig) => ({ ...(await orig<object>()), otherFolders: () => folders, pluginOwnedFolders: () => ['AI-Organiser'] }));
let live = 'A note about European datacentre sites and power prices.';
vi.mock('../src/services/filing/liveText', () => ({ readLive: async () => live }));
const exists = new Set<string>();
vi.mock('../src/services/filing/newFolderFiling', () => ({
    newFolderRulesFor: () => ({ roots: ['1 Projects', '2 Areas', '3 Reference'], protectedFolders: [], inbox: ['0 Inbox'], later: '', feeds: [], resolve: (p: string) => (exists.has(p.toLowerCase()) ? { path: p, folder: true } : null) }),
}));

import { createTFile, createTFolder } from './mocks/obsidian';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import {
    buildFolderPrompt, candidateFolders, childFolders, commonWord, matchName, nearSibling, projectOf, type NameContext, parseNewFolderAnswer, scopeAllowed, filingAiBlocker, filingAiOn, filingTargets, noteForPrompt, parseFolderAnswer, suggestFolderWithAi,
    MAX_CANDIDATES, MAX_CANDIDATE_CHARS, FOLDER_EXCERPT_BODY_CHARS, MAX_ANSWER_TOKENS, atLevel, keptOutCode, refusalDetail,
} from '../src/services/filing/aiFolderSuggest';

const FOLDERS = ['1 Projects', '1 Projects/Bridge', '2 Areas', '2 Areas/Infra', '2 Areas/Infra/Sites', '3 Reference', '3 Reference/Markets', '4 Archive', '4 Archive/Old'];

describe('candidateFolders', () => {
    it('puts the folders of similar notes first with their parents and sub-folders, then the rest shallow first', () => {
        const out = candidateFolders({ targets: FOLDERS, near: ['2 Areas/Infra'], scope: null, excludedTerms: [] });
        expect(out.slice(0, 3)).toEqual(['2 Areas', '2 Areas/Infra', '2 Areas/Infra/Sites']);
        expect(out).toContain('1 Projects/Bridge');
    });

    it('keeps to the scope, and leaves out a path holding an excluded term or longer than the budget', () => {
        expect(candidateFolders({ targets: FOLDERS, near: ['2 Areas/Infra'], scope: '3 Reference', excludedTerms: [] })).toEqual(['3 Reference', '3 Reference/Markets']);
        expect(candidateFolders({ targets: FOLDERS, near: [], scope: null, excludedTerms: ['infra'] })).not.toContain('2 Areas/Infra');
        expect(candidateFolders({ targets: [`2 Areas/${'x'.repeat(300)}`], near: [], scope: null, excludedTerms: [] })).toEqual([]);
    });

    it('stays within the count and character budgets', () => {
        const many = Array.from({ length: 400 }, (_, i) => `3 Reference/${'Long name '.repeat(8)}${i}`);
        const out = candidateFolders({ targets: many, near: [], scope: null, excludedTerms: [] });
        expect(out.length).toBeLessThanOrEqual(MAX_CANDIDATES);
        expect(out.join('\n').length).toBeLessThanOrEqual(MAX_CANDIDATE_CHARS);
    });
});

describe('the prompt', () => {
    it('holds the note inside <note>, only the listed folders, and says when the note was cut', () => {
        const long = noteForPrompt(`---\nsecret: yes\n---\n${'line of text\n'.repeat(2000)}`);
        expect(long.cut).toBe(true);
        expect(long.text.length).toBeLessThanOrEqual(FOLDER_EXCERPT_BODY_CHARS + 600);
        expect(long.text).not.toContain('secret: yes');
        const prompt = buildFolderPrompt('Datacentres', long, ['2 Areas/Infra']);
        expect(prompt).toContain('<folders>\n2 Areas/Infra\n</folders>');
        expect(prompt).toContain('<note cut=');
        expect(prompt).toContain('Title: Datacentres');
        expect(noteForPrompt('short').cut).toBe(false);
    });
});

describe('parseFolderAnswer', () => {
    const c = ['2 Areas/Infra/Sites', '3 Reference/Markets'];
    const planNew = (typed: string) => (typed.endsWith('/Bad') ? null : typed);

    it('takes only listed folders, in the vault spelling, at most three, one line each', () => {
        const r = parseFolderAnswer('Sure: {"folders":[{"path":"3 reference/markets","why":"Prices\\nand  sites"},{"path":"Secret/Elsewhere","why":"x"},{"path":"3 Reference/Markets","why":"dup"}],"newFolder":null}', c, planNew);
        expect(r).toEqual({ ok: true, value: { picks: [{ folder: '3 Reference/Markets', why: 'Prices and sites' }], newFolder: null } });
    });

    it('cuts a long reason', () => {
        const r = parseFolderAnswer(JSON.stringify({ folders: [{ path: c[0], why: 'word '.repeat(80) }] }), c, planNew);
        expect(r.ok && r.value.picks[0].why.length).toBeLessThanOrEqual(140);
    });

    it('a new folder only when nothing was picked, one level under a listed folder, and only when the folder rules accept it', () => {
        const nf = (o: unknown, folders: unknown[] = []) => parseFolderAnswer(JSON.stringify({ folders, newFolder: o }), c, planNew);
        expect(nf({ parent: '2 Areas/Infra/Sites', name: 'Europe', why: 'New region' })).toEqual({ ok: true, value: { picks: [], newFolder: { path: '2 Areas/Infra/Sites/Europe', typed: '2 Areas/Infra/Sites/Europe', why: 'New region' } } });
        expect(nf({ parent: '2 Areas/Infra/Sites', name: 'Europe' }, [{ path: c[1] }]).ok && (nf({ parent: '2 Areas/Infra/Sites', name: 'Europe' }, [{ path: c[1] }]) as { value: { newFolder: unknown } }).value.newFolder).toBeNull();
        for (const bad of [{ parent: 'Secret', name: 'X' }, { parent: c[0], name: 'a/b' }, { parent: c[0], name: 'Bad' }, { parent: c[0], name: '' }]) {
            const r = nf(bad);
            expect(r.ok && r.value.newFolder, JSON.stringify(bad)).toBeNull();
        }
    });

    it('a valid empty answer is "nothing fits"', () => {
        expect(parseFolderAnswer('{"folders":[],"newFolder":null}', c, planNew)).toEqual({ ok: true, value: { picks: [], newFolder: null } });
    });

    it('an answer that cannot be read is an error, never an empty suggestion', () => {
        for (const bad of ['', 'no json here', '{not json}', '{"folders":"x"}', '{}', '{"message":"unable to answer"}']) expect(parseFolderAnswer(bad, c, planNew)).toEqual({ ok: false, error: 'filing-ai-no-answer' });
    });
});

const NOTE = '0 Inbox/European datacentre deep research.md';
const ROOTS = [{ path: '1 Projects', kind: 'projects' as const }, { path: '2 Areas', kind: 'areas' as const }, { path: '3 Reference', kind: 'reference' as const }, { path: '4 Archive', kind: 'archive' as const }];
const ctxOf = (everywhere: string[], offerable: string[], paths: string[] = everywhere): NameContext => ({ everywhere, offerable, roots: ROOTS, paths: () => paths });
function plugin(over: Record<string, unknown> = {}) {
    const file = createTFile(NOTE);
    const settings = {
        ...DEFAULT_SETTINGS, noteFiling: true, filingAiSuggest: true, featureFlags: { 'inbox-sweep': true, provider: true },
        paraRoots: [{ path: '0 Inbox', kind: 'inbox' }, { path: '1 Projects', kind: 'projects' }, { path: '2 Areas', kind: 'areas' }, { path: '3 Reference', kind: 'reference' }, { path: '4 Archive', kind: 'archive' }],
        sweepInboxFolders: ['0 Inbox'], sweepExcludedTags: ['private'], sweepExcludedTerms: ['confidential'], enableSemanticSearch: false,
        ...over,
    };
    const embedding = { generateEmbedding: vi.fn() };
    const vectorStore = { getDocumentsByFile: vi.fn(async () => []), search: vi.fn(async () => []), searchByContent: vi.fn() };
    return { settings, llmService: {}, embeddingService: embedding, vectorStore, app: { vault: { getAbstractFileByPath: (p: string) => (p === NOTE ? file : null), getAllLoadedFiles: () => [...folders, ...hidden].map(createTFolder) } } };
}

beforeEach(() => {
    folders = [...FOLDERS];
    live = 'A note about European datacentre sites and power prices.';
    summarize.mockReset();
    summarize.mockResolvedValue({ success: true, content: '{"folders":[{"path":"2 Areas/Infra/Sites","why":"Datacentre sites"}],"newFolder":null}' });
});

describe('the gate and the preconditions', () => {
    it('needs filing and the setting', () => {
        expect(filingAiOn(plugin().settings as never)).toBe(true);
        expect(filingAiOn(plugin({ filingAiSuggest: false }).settings as never)).toBe(false);
        expect(filingAiOn(plugin({ noteFiling: false }).settings as never)).toBe(false);
        expect(DEFAULT_SETTINGS.filingAiSuggest).toBe(false);
    });

    it('the sweep preconditions come first, with the sweep codes, and nothing is sent', async () => {
        const cases: Array<[Record<string, unknown>, string]> = [
            [{ protectedListUnreadable: true }, 'protection-list-unreadable'],
            [{ sweepExcludedTags: [], sweepExcludedTerms: [], sweepNothingToExclude: false }, 'sweep-keepout-required'],
            [{ sweepExcludedProperties: ['no colon'] }, 'sweep-property-invalid'],
        ];
        for (const [over, code] of cases) {
            const p = plugin(over);
            expect(filingAiBlocker(p as never), code).toBe(code);
            expect(await suggestFolderWithAi(p as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: code });
        }
        const none = { ...plugin(), llmService: null };
        expect(filingAiBlocker(none as never)).toBe('sweep-no-provider');
        expect(summarize).not.toHaveBeenCalled();
    });
});

describe('suggestFolderWithAi', () => {
    it('sends the guarded note and the allowed folders only, with the output budget, and returns the checked picks', async () => {
        const p = plugin();
        const r = await suggestFolderWithAi(p as never, { path: NOTE, scope: null });
        expect(r).toEqual({ ok: true, value: { picks: [{ folder: '2 Areas/Infra/Sites', why: 'Datacentre sites' }], newFolder: null } });
        const [, prompt, opts] = summarize.mock.calls[0] as [unknown, string, { maxTokens: number; label: string }];
        expect(opts.maxTokens).toBe(MAX_ANSWER_TOKENS);
        expect(opts.label).toBe('filing-suggest');
        expect(prompt).not.toContain('4 Archive');
        expect(prompt).not.toContain('0 Inbox');
        expect(p.embeddingService.generateEmbedding).not.toHaveBeenCalled();
        expect(p.vectorStore.searchByContent).not.toHaveBeenCalled();
    });

    it('a kept-out note is never sent', async () => {
        live = '#private\nA note about datacentres';
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-out-tag' });
        live = 'This is confidential.';
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-out-term' });
        expect(summarize).not.toHaveBeenCalled();
    });

    it('a keep-out rule changed while the note was read stops the call', async () => {
        const p = plugin({ enableSemanticSearch: true });
        p.vectorStore.getDocumentsByFile = vi.fn(async () => { p.settings.sweepExcludedTerms = ['datacentre']; return []; });
        expect(await suggestFolderWithAi(p as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-rules-changed' });
        expect(summarize).not.toHaveBeenCalled();
    });

    it('a note moved or deleted while the folders were gathered is never sent', async () => {
        const p = plugin({ enableSemanticSearch: true });
        p.vectorStore.getDocumentsByFile = vi.fn(async () => { p.app.vault.getAbstractFileByPath = () => null; return []; });
        expect(await suggestFolderWithAi(p as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-rules-changed' });
        expect(summarize).not.toHaveBeenCalled();
    });

    it('the scope limits the folders sent; a scope that is not offered is refused, never widened', async () => {
        await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '3 Reference' });
        const prompt = summarize.mock.calls[0][1] as string;
        expect(prompt).toContain('3 Reference/Markets');
        expect(prompt).not.toContain('2 Areas/Infra');
        summarize.mockClear();
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '4 Archive' })).toEqual({ ok: false, error: 'filing-ai-no-folders' });
        // A level that holds no allowed folder
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: 'Nowhere' })).toEqual({ ok: false, error: 'filing-ai-no-folders' });
        expect(summarize).not.toHaveBeenCalled();
    });

    it('a provider failure or a throw is a result, never a rejection', async () => {
        summarize.mockResolvedValueOnce({ success: false, error: 'x' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-failed' });
        summarize.mockRejectedValueOnce(new Error('boom'));
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-failed' });
    });

    it('with the setting off nothing happens', async () => {
        expect((await suggestFolderWithAi(plugin({ filingAiSuggest: false }) as never, { path: NOTE, scope: null })).ok).toBe(false);
        expect(summarize).not.toHaveBeenCalled();
    });

    it('filing targets leave out the archive, the inbox, Later and Feeds', () => {
        folders = [...FOLDERS, 'Later', 'Later/x'];
        const t = filingTargets(plugin({ laterFolder: 'Later' }) as never);
        expect(t.some((f) => f.startsWith('4 Archive') || f.startsWith('Later'))).toBe(false);
    });
});

describe('the level the person is at, and a new folder there', () => {
    it('a level is all, a scope root, or an allowed folder inside one; nothing else', () => {
        const p = plugin();
        const targets = filingTargets(p as never);
        expect(['2 Areas', '2 Areas/Infra', '2 Areas/Infra/Sites'].every((s) => scopeAllowed(p as never, targets, s))).toBe(true);
        expect(scopeAllowed(p as never, targets, null)).toBe(true);
        for (const s of ['4 Archive', '4 Archive/Old', '0 Inbox', '2 Areas/Nowhere', 'Elsewhere']) expect(scopeAllowed(p as never, targets, s), s).toBe(false);
        expect(childFolders(targets, '2 Areas')).toEqual(['2 Areas/Infra']);
    });

    it('a near twin of a folder already there is that folder: case, spacing, punctuation, a plural, a spelling', () => {
        const kids = ['2 Areas/Infra/Sites', '2 Areas/Infra/Data Centres'];
        for (const name of ['sites', 'Site', 'data-centres', 'DataCentre', 'Data Centers']) expect(nearSibling(name, kids), name).not.toBeNull();
        for (const name of ['Power', 'Europe sites', '']) expect(nearSibling(name, kids), name).toBeNull();
        // The same name wins over a near one, whatever the order; then the closest
        expect(nearSibling('Team alphi', ['P/Team alpha', 'P/Team alphi'])).toBe('P/Team alphi');
        expect(nearSibling('Team alphax', ['P/Team alpyy', 'P/Team alphx'])).toBe('P/Team alphx');
    });

    it('reads the new-folder answer: a twin becomes a pick, a new name one level inside the level, anything else is none', () => {
        const kids = ['2 Areas/Infra/Sites'];
        const planNew = (typed: string) => (typed.endsWith('/Bad') ? null : typed);
        const twins = (level: string[], offer: string[]) => (name: string, parent: string) => matchName(name, parent, ctxOf(level, offer));
        expect(parseNewFolderAnswer('{"name":"site","why":"Same"}', '2 Areas/Infra', twins(kids, kids), planNew)).toEqual({ ok: true, value: { picks: [{ folder: '2 Areas/Infra/Sites', why: 'Same', how: 'exists' }], newFolder: null } });
        expect(parseNewFolderAnswer('{"name":"Power","why":"Prices"}', '2 Areas/Infra', twins(kids, kids), planNew)).toEqual({ ok: true, value: { picks: [], newFolder: { path: '2 Areas/Infra/Power', typed: '2 Areas/Infra/Power', why: 'Prices' } } });
        for (const name of ['a/b', 'Bad', '']) expect(parseNewFolderAnswer(JSON.stringify({ name }), '2 Areas/Infra', twins(kids, kids), planNew), name).toEqual({ ok: true, value: { picks: [], newFolder: null } });
        // A twin outside what was sent is still a twin; one that may not be offered gives nothing, never a new folder
        expect(parseNewFolderAnswer('{"name":"Secret files"}', '2 Areas/Infra', twins(['2 Areas/Infra/Secret file'], []), planNew)).toEqual({ ok: true, value: { picks: [], newFolder: null } });
        for (const bad of ['', '{}', '{"folders":[]}', 'nope']) expect(parseNewFolderAnswer(bad, '2 Areas/Infra', twins(kids, kids), planNew)).toEqual({ ok: false, error: 'filing-ai-no-answer' });
    });

    it('a name matches only a folder directly inside the chosen parent: never a deeper one, never one elsewhere', () => {
        const all = ['1 Projects/Alpha', '1 Projects/Alpha/Old phase', '1 Projects/Alpha/Old phase/Meetings', '2 Areas/Team', '2 Areas/Team/Meetings', '3 Reference/Business', '3 Reference/Business/Strategy'];
        const ctx = ctxOf(all, all);
        expect(matchName('Strategies', '3 Reference/Business', ctx).here).toEqual({ folder: '3 Reference/Business/Strategy', offer: true });
        expect(matchName('Strategi', '3 Reference/Business', ctx).here).toEqual({ folder: '3 Reference/Business/Strategy', offer: true });
        // Alpha's meetings belong with Alpha: a deeper Meetings or the team's Meetings is another container
        expect(matchName('Meetings', '1 Projects/Alpha', ctx)).toEqual({ here: null, elsewhere: null });
        // A folder at the level that may not be offered is still no reason for a twin
        expect(matchName('Strategy', '3 Reference/Business', ctxOf(all, []))).toEqual({ here: { folder: '3 Reference/Business/Strategy', offer: false }, elsewhere: null });
        // English plurals at the level
        for (const [name, there] of [['Companies', '2 Areas/Company'], ['Boxes', '2 Areas/Box'], ['Strategy', '2 Areas/Strategies'], ['Glass', '2 Areas/Glass'], ['Cases', '2 Areas/Case'], ['Houses', '2 Areas/House'], ['Buses', '2 Areas/Bus'], ['Bus', '2 Areas/Buses'], ['Site', '2 Areas/Sites']]) expect(matchName(name, '2 Areas', ctxOf([there], [there])).here, name).toEqual({ folder: there, offer: true });
        expect(matchName('Glas', '3 Reference', ctxOf(['2 Areas/Glass'], ['2 Areas/Glass'])).here).toBeNull();
    });

    it('a folder of the same name elsewhere is a second choice only when distinctive: a project, or one beside it whose name is not common', () => {
        const all = ['1 Projects/Bridge', '1 Projects/Alpha', '2 Areas/Team', '2 Areas/Team/Meetings', '3 Reference/Business', '3 Reference/Photography', '3 Reference/Old', '4 Archive/Old', '4 Archive/Tower'];
        const offer = all.filter((f) => !f.startsWith('4 Archive'));
        const ctx = ctxOf(all, offer);
        expect(matchName('photography', '3 Reference/Business', ctx)).toEqual({ here: null, elsewhere: { folder: '3 Reference/Photography', project: false } });
        expect(matchName('Bridge', '3 Reference/Business', ctx).elsewhere).toEqual({ folder: '1 Projects/Bridge', project: true });
        // Under an unrelated parent (another PARA root), not a project: not shown
        expect(matchName('Meetings', '1 Projects/Alpha', ctx).elsewhere).toBeNull();
        // In several places, or only where it may not be offered: not shown
        expect(matchName('Old', '3 Reference/Business', ctx).elsewhere).toBeNull();
        expect(matchName('Tower', '3 Reference/Business', ctx).elsewhere).toBeNull();
        // A letter apart is another subject
        expect(matchName('Photograph', '3 Reference/Business', ctx).elsewhere).toBeNull();
        expect(matchName('Power', '3 Reference/Business', ctx).elsewhere).toBeNull();
        // A common word in this vault: names of notes in three folders elsewhere hold it
        const busy = ctxOf(all, offer, [...all, '1 Projects/Alpha/Photography basics.md', '2 Areas/Team/Team photography day.md', '3 Reference/Business/Photography notes.md']);
        expect(matchName('photography', '3 Reference/Business', busy).elsewhere).toBeNull();
    });

    it('a common word is counted by folders outside the folder itself, by whole words', () => {
        const inside = ['3 Reference/Photography/a.md', '3 Reference/Photography/Photography 1.md', '3 Reference/Photography/x/Photography 2.md'];
        expect(commonWord('Photography', '3 Reference/Photography', inside)).toBe(false);
        expect(commonWord('Photography', '3 Reference/Photography', ['A/Photographyclub.md', 'B/Telephotography.md', 'C/x.md'])).toBe(false);
        expect(commonWord('Team meetings', '2 Areas/Team meetings', ['A/Weekly team meeting.md', 'B/Team meetings.md', 'C/team-meeting notes.md'])).toBe(true);
    });

    it('the project of a folder is the folder directly inside a projects root', () => {
        const roots = [{ path: '1 Projects', kind: 'projects' as const }, { path: '2 Areas', kind: 'areas' as const }];
        expect(projectOf('1 Projects/Bridge/Docs/2026', roots)).toBe('1 Projects/Bridge');
        expect(projectOf('1 Projects/Bridge', roots)).toBe('1 Projects/Bridge');
        expect(projectOf('1 Projects', roots)).toBeNull();
        expect(projectOf('2 Areas/Infra', roots)).toBeNull();
        // Nested roots: the deepest wins, whatever the order of the setting
        const outer = { path: '1 Projects', kind: 'projects' as const };
        const inner = { path: '1 Projects/Client', kind: 'projects' as const };
        for (const order of [[outer, inner], [inner, outer]]) expect(projectOf('1 Projects/Client/Bridge/Docs', order)).toBe('1 Projects/Client/Bridge');
        expect(projectOf('1 Projects/Shared/Notes', [{ path: '1 Projects/Shared', kind: 'reference' as const }, outer])).toBeNull();
    });

    it('a new folder is made at the chosen level even when another place has the name; a distinctive one is offered beside it', async () => {
        exists.clear();
        folders = [...FOLDERS, '3 Reference/Photography'];
        for (const f of ['3 Reference', '3 Reference/Markets', '2 Areas', '2 Areas/Infra']) exists.add(f.toLowerCase());
        const created = (name: string) => ({ path: `3 Reference/Markets/${name}`, typed: `3 Reference/Markets/${name}`, why: 'Places' });
        summarize.mockResolvedValue({ success: true, content: '{"name":"Site","why":"Places"}' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '3 Reference/Markets', kind: 'new' })).toEqual({ ok: true, value: { picks: [], newFolder: created('Site') } });
        summarize.mockResolvedValue({ success: true, content: '{"folders":[],"newFolder":{"parent":"3 Reference/Markets","name":"Sites","why":"Places"}}' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '3 Reference/Markets' })).toEqual({ ok: true, value: { picks: [], newFolder: created('Sites') } });
        summarize.mockResolvedValue({ success: true, content: '{"name":"Photography","why":"Places"}' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '3 Reference/Markets', kind: 'new' })).toEqual({ ok: true, value: { picks: [], newFolder: created('Photography'), elsewhere: { folder: '3 Reference/Photography', project: false } } });
        summarize.mockResolvedValue({ success: true, content: '{"name":"Bridge","why":"Places"}' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '3 Reference/Markets', kind: 'new' })).toEqual({ ok: true, value: { picks: [], newFolder: created('Bridge'), elsewhere: { folder: '1 Projects/Bridge', project: true } } });
        // A hidden folder is no match
        hidden = ['.obsidian', '.obsidian/plugins'];
        summarize.mockResolvedValue({ success: true, content: '{"name":"Plugins","why":"Places"}' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '3 Reference/Markets', kind: 'new' })).toEqual({ ok: true, value: { picks: [], newFolder: created('Plugins') } });
        hidden = [];
        exists.clear();
    });

    it('inside a project the project\'s own folder comes before a new sub-folder for one note', async () => {
        exists.clear();
        folders = [...FOLDERS, '1 Projects/Bridge/Docs'];
        for (const f of ['1 Projects', '1 Projects/Bridge', '1 Projects/Bridge/Docs']) exists.add(f.toLowerCase());
        for (const parent of ['1 Projects/Bridge', '1 Projects/Bridge/Docs']) {
            summarize.mockResolvedValue({ success: true, content: JSON.stringify({ folders: [], newFolder: { parent, name: 'Drawings', why: 'Drawings' } }) });
            const r = await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: parent });
            expect(r, parent).toEqual({ ok: true, value: { picks: parent === '1 Projects/Bridge' ? [{ folder: '1 Projects/Bridge', why: 'Drawings' }] : [], newFolder: { path: `${parent}/Drawings`, typed: `${parent}/Drawings`, why: 'Drawings' } } });
        }
        expect(summarize.mock.calls[0][1] as string).toContain('prefer the project\'s own folder over a new sub-folder');
        // Outside a project a new folder stays the only choice
        exists.add('2 areas'); exists.add('2 areas/infra');
        summarize.mockResolvedValue({ success: true, content: '{"folders":[],"newFolder":{"parent":"2 Areas/Infra","name":"Power","why":"x"}}' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '2 Areas/Infra' })).toEqual({ ok: true, value: { picks: [], newFolder: { path: '2 Areas/Infra/Power', typed: '2 Areas/Infra/Power', why: 'x' } } });
        exists.clear();
    });

    it('the plugin\'s own folders are never a target, a level or a twin to offer', () => {
        folders = [...FOLDERS, 'AI-Organiser', 'AI-Organiser/Plaud transcripts', 'AI-Organiser/Z test'];
        const t = filingTargets(plugin() as never);
        expect(t.some((f) => f.startsWith('AI-Organiser'))).toBe(false);
    });

    it('asks for a new folder at the chosen level only, with the folders already there, never at the top', async () => {
        exists.clear();
        for (const f of ['2 Areas', '2 Areas/Infra']) exists.add(f.toLowerCase());
        summarize.mockResolvedValue({ success: true, content: '{"name":"Power","why":"Prices"}' });
        const r = await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '2 Areas/Infra', kind: 'new' });
        const prompt = summarize.mock.calls[0][1] as string;
        expect(prompt).toContain('directly inside the folder "2 Areas/Infra"');
        expect(prompt).toMatch(/<existing>\nSites\n<\/existing>/);
        expect(prompt).not.toContain('3 Reference');
        expect(r.ok && r.value.newFolder?.path).toBe('2 Areas/Infra/Power');
        summarize.mockClear();
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null, kind: 'new' })).toEqual({ ok: false, error: 'filing-ai-no-folders' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '4 Archive/Old', kind: 'new' })).toEqual({ ok: false, error: 'filing-ai-no-folders' });
        expect(summarize).not.toHaveBeenCalled();
        exists.clear();
    });

    it('a new-folder request sends the level\'s sub-folders within the budgets, and checks a twin against all of them', async () => {
        const many = Array.from({ length: 200 }, (_, i) => `2 Areas/Infra/${String(i).padStart(3, '0')} ${'long name '.repeat(8)}`);
        folders = [...FOLDERS, ...many, '2 Areas/Infra/zz Research projects'];
        exists.clear();
        for (const f of ['2 Areas', '2 Areas/Infra']) exists.add(f.toLowerCase());
        summarize.mockResolvedValue({ success: true, content: '{"name":"zz Research projectz","why":"x"}' });
        const r = await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '2 Areas/Infra', kind: 'new' });
        const sent = (summarize.mock.calls[0][1] as string).split('<existing>\n')[1].split('\n</existing>')[0];
        expect(sent.length).toBeLessThanOrEqual(MAX_CANDIDATE_CHARS);
        expect(sent).not.toContain('Research projects');
        // Left out of the prompt only by the budget: still the person's folder, so it is offered instead of a twin
        expect(r).toEqual({ ok: true, value: { picks: [{ folder: '2 Areas/Infra/zz Research projects', why: 'x', how: 'exists' }], newFolder: null } });
        exists.clear();
    });

    it('a level whose path holds an excluded term is never sent, for either request', async () => {
        for (const kind of ['pick', 'new'] as const) {
            const r = await suggestFolderWithAi(plugin({ sweepExcludedTerms: ['infra'] }) as never, { path: NOTE, scope: '2 Areas/Infra/Sites', kind });
            expect(r, kind).toEqual({ ok: false, error: 'filing-ai-out-term' });
        }
        expect(summarize).not.toHaveBeenCalled();
    });

    it('in an ordinary request, a new folder that is a near twin of one inside its parent is that folder, never a new one', async () => {
        exists.clear();
        for (const f of ['2 Areas', '2 Areas/Infra']) exists.add(f.toLowerCase());
        summarize.mockResolvedValue({ success: true, content: '{"folders":[],"newFolder":{"parent":"2 Areas/Infra","name":"Site","why":"Places"}}' });
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null })).toEqual({ ok: true, value: { picks: [{ folder: '2 Areas/Infra/Sites', why: 'Places', how: 'exists' }], newFolder: null } });
        exists.clear();
    });

    it('a pick within a deeper level sends only the folders at or below it', async () => {
        await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '2 Areas/Infra' });
        const prompt = summarize.mock.calls[0][1] as string;
        expect(prompt).toContain('2 Areas/Infra/Sites');
        expect(prompt).not.toContain('1 Projects');
    });
});

describe('a long note, and a refusal that names its rule', () => {
    const LONG_BODY = 'A paragraph about datacentre sites and power prices.\n'.repeat(5000);

    it('a note far over the sweep size limit is judged and sent as a bounded excerpt, never refused as too large', async () => {
        live = `# Sites\n${LONG_BODY}`;
        expect(live.length).toBeGreaterThan(69000);
        const r = await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null });
        expect(r.ok).toBe(true);
        const prompt = summarize.mock.calls[0][1] as string;
        const note = prompt.split('<note')[1];
        expect(note.length).toBeLessThan(FOLDER_EXCERPT_BODY_CHARS + 1200);
        expect(prompt).toContain('cut=');
        expect(prompt).toContain('Headings: Sites');
    });

    it('an excluded term far past the excerpt still blocks the whole note, and nothing is sent', async () => {
        live = `${LONG_BODY}the project is confidential.`;
        expect(live.indexOf('confidential')).toBeGreaterThan(FOLDER_EXCERPT_BODY_CHARS * 10);
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-out-term' });
        expect(summarize).not.toHaveBeenCalled();
    });

    it('a tag, property or folder rule on a long note blocks it, each with its own code', async () => {
        live = `---\ntags: [private]\n---\n${LONG_BODY}`;
        expect(await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-out-tag' });
        live = `---\nclient: acme\n---\n${LONG_BODY}`;
        expect(await suggestFolderWithAi(plugin({ sweepExcludedProperties: ['client: acme'] }) as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-out-property' });
        live = LONG_BODY;
        expect(await suggestFolderWithAi(plugin({ sweepExcludedFolders: ['0 Inbox'] }) as never, { path: NOTE, scope: null })).toEqual({ ok: false, error: 'filing-ai-out-folder' });
        expect(summarize).not.toHaveBeenCalled();
    });

    it('every exclusion reason has its own guidance code, and the size limit is never one of them', () => {
        const reasons = ['protected', 'folder', 'tag', 'property', 'term', 'unreadable', 'unknown'] as const;
        const codes = reasons.map(keptOutCode);
        expect(new Set(codes).size).toBe(7);
        expect(codes.every((c) => c.startsWith('filing-ai-out-'))).toBe(true);
    });

    it('the refusal names a folder or a tag, never a word or a property value', () => {
        const p = plugin({ sweepExcludedFolders: ['0 Inbox'], sweepExcludedTags: ['private'], sweepExcludedProperties: ['client: acme'] });
        expect(refusalDetail(p as never, NOTE, 'x', 'filing-ai-out-folder')).toBe('0 Inbox');
        expect(refusalDetail(p as never, NOTE, '#private/sub text', 'filing-ai-out-tag')).toBe('#private/sub');
        expect(refusalDetail(p as never, NOTE, 'confidential', 'filing-ai-out-term')).toBeNull();
        expect(refusalDetail(p as never, NOTE, 'client: acme', 'filing-ai-out-property')).toBeNull();
    });
});

describe('Ask AI at the level browsed', () => {
    const NEW = '{"folders":[],"newFolder":{"parent":"2 Areas/Infra","name":"Power","why":"Prices"}}';

    it('at the top level only existing folders are offered: the prompt allows no new folder and a proposed one is dropped', async () => {
        summarize.mockResolvedValue({ success: true, content: NEW });
        const r = await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: null });
        expect(summarize.mock.calls[0][1] as string).toContain('Do not propose a new folder');
        expect(summarize.mock.calls[0][1] as string).not.toContain('"newFolder"');
        expect(r).toEqual({ ok: true, value: { picks: [], newFolder: null } });
    });

    it('inside a level a new folder goes only directly in that level', async () => {
        exists.clear();
        for (const x of ['2 Areas', '2 Areas/Infra']) exists.add(x.toLowerCase());
        summarize.mockResolvedValue({ success: true, content: NEW });
        const here = await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '2 Areas/Infra' });
        expect(here.ok && here.value.newFolder?.typed).toBe('2 Areas/Infra/Power');
        expect(summarize.mock.calls[0][1] as string).toContain('directly inside "2 Areas/Infra"');
        const wrong = await suggestFolderWithAi(plugin() as never, { path: NOTE, scope: '2 Areas' });
        expect(wrong).toEqual({ ok: true, value: { picks: [], newFolder: null } });
    });

    it('atLevel keeps picks and drops only a misplaced new folder', () => {
        const nf = { path: 'A/B/C', typed: 'A/B/C', why: '' };
        const found = { picks: [{ folder: 'A', why: '' }], newFolder: nf };
        expect(atLevel(found, null)).toEqual({ picks: found.picks, newFolder: null });
        expect(atLevel(found, 'A/B')).toBe(found);
        expect(atLevel(found, 'A')).toEqual({ picks: found.picks, newFolder: null });
    });

    it('any folder that holds an allowed folder is a level, whatever its place in the PARA roots', () => {
        const p = plugin();
        expect(scopeAllowed(p as never, ['Work/Clients/Acme'], 'Work')).toBe(true);
        expect(scopeAllowed(p as never, ['Work/Clients/Acme'], 'Play')).toBe(false);
    });
});
