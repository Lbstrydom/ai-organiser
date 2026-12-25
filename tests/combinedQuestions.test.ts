// @vitest-environment happy-dom
/** Questions in place of several rows: every stored combination keeps its result, and each answer writes exactly what it stands for. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const notices = vi.hoisted(() => [] as string[]);
vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
    Notice: class { constructor(text: string) { notices.push(text); } },
}));

import AIOrganiserPlugin from '../src/main';
import { FEATURE_REGISTRY } from '../src/core/features';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import type { SettingsPageId } from '../src/core/settingsPlaces';
import { en } from '../src/i18n/en';
import { answerOf, QUESTIONS, type QuestionId } from '../src/services/combinedQuestions';
import { wantedLayout } from '../src/services/meetingPipeline/meetingFunctions';
import { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';
import { flushRender, makeSettingsPlugin, recordedSettings, setupSettingsDom } from './helpers/settingsHarness';

type Key = keyof AIOrganiserSettings;
const t = en.questions;
const ids = Object.keys(QUESTIONS) as QuestionId[];
const OWN = 'own';

/** Every value that each folded setting can have, the odd ones of an older version too. */
const VALUES: Partial<Record<Key, readonly unknown[]>> = {
    enableSpeakerLabelling: [false, true], suggestSpeakerNamesFromConversation: [false, true], meetingNameSpeakers: [false, true], meetingNamesFirst: [false, true],
    minutesStyle: ['smart-brevity', 'standard', 'detailed', 'guided'], meetingLevelsLayout: [false, true], meetingExecLayout: [false, true], meetingNoteFunctions: [false, true], meetingReadWhole: [false, true],
    researchIncludeCitations: [false, true], researchCitationStyle: ['numeric', 'author-year'],
    audioNarrationCodeBlockMode: ['placeholder', 'omit', 'read-inline'], audioNarrationTableMode: ['row-prose', 'header-summary', 'omit'], audioNarrationImageMode: ['alt-text', 'omit'],
    mermaidChatIncludeNoteContext: [false, true], mermaidChatIncludeBacklinks: [false, true], mermaidChatIncludeRAG: [false, true],
    mermaidChatStalenessNotice: [false, true], mermaidChatStalenessGutter: [false, true],
    enableTaxonomyGuardrail: [false, true], autoAddNovelDisciplines: [false, true],
};

const PAGE: Record<QuestionId, SettingsPageId> = { speaking: 'meetings', look: 'meetings', sources: 'reading', aloud: 'reading', diagram: 'making', outdated: 'making', themes: 'notes' };

const settingsWith = (recordings: boolean, over: Partial<AIOrganiserSettings> = {}): AIOrganiserSettings => ({
    ...structuredClone(DEFAULT_SETTINGS),
    featureFlags: { ...Object.fromEntries(FEATURE_REGISTRY.filter((f) => !f.core).map((f) => [f.id, true])), 'plaud-import': recordings },
    ...over,
});

/** Every combination of the settings that a question reads or writes. */
function combinations(id: QuestionId, recordings: boolean): Partial<AIOrganiserSettings>[] {
    const keys = [...new Set(QUESTIONS[id](settingsWith(recordings)).flatMap((answer) => Object.keys(answer.sets) as Key[]))];
    return keys.reduce<Record<string, unknown>[]>((all, key) => all.flatMap((one) => VALUES[key]!.map((value) => ({ ...one, [key]: value }))), [{}]) as Partial<AIOrganiserSettings>[];
}

async function open(id: QuestionId, recordings: boolean, over: Partial<AIOrganiserSettings> = {}) {
    const { plugin } = await makeSettingsPlugin({ Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en }, settingsWith(recordings, over) as never);
    const tab = new AIOrganiserSettingTab({} as never, plugin);
    const el = tab.containerEl = document.body.appendChild(document.createElement('div'));
    const show = async (page: SettingsPageId | null): Promise<void> => { tab.showPage(page); await tab.render(); await flushRender(); };
    await show(PAGE[id]);
    const control = (name: string) => recordedSettings.filter((r) => r.name === name && r.el.isConnected).at(-1)?.controls[0];
    return {
        plugin, tab, el, show, control,
        question: () => control(t[id].name)!,
        list: () => (control(t[id].name) as { value: string }).value,
        rows: () => { let at: Element | null = recordedSettings.filter((r) => r.name === t[id].name && r.el.isConnected).at(-1)!.el; while (at && !at.classList.contains('ai-organiser-question-rows')) at = at.nextElementSibling; return at as HTMLElement; },
        /** Change a row as a person does: the browser tells it, then Obsidian calls the handler. */
        async change(name: string, value: unknown) { const c = control(name)!; recordedSettings.filter((r) => r.name === name && r.el.isConnected).at(-1)!.el.querySelector('[data-control]')!.dispatchEvent(new Event('change', { bubbles: true })); await c.change!(value); await flushRender(); },
    };
}

beforeAll(setupSettingsDom);
beforeEach(() => { document.body.replaceChildren(); recordedSettings.length = 0; notices.length = 0; });

describe('the answers', () => {
    it('only these settings are ever written by a question: no consent, folder, key or amount', () => {
        const written = new Set([true, false].flatMap((r) => ids.flatMap((id) => QUESTIONS[id](settingsWith(r)).flatMap((answer) => Object.keys(answer.sets)))));
        expect([...written].sort()).toEqual(Object.keys(VALUES).sort());
        expect(written.size).toBe(21);
    });

    it.each(ids.flatMap((id) => [true, false].map((recordings) => [id, recordings] as const)))('%s, recordings %s: an answer is given only when every value is equal, and no two answers fit', (id, recordings) => {
        const all = combinations(id, recordings);
        expect(all.length).toBeGreaterThan(2);
        const met = new Set<string>();
        for (const over of all) {
            const s = settingsWith(recordings, over);
            const fitting = QUESTIONS[id](s).filter((answer) => (Object.keys(answer.sets) as Key[]).every((key) => key === answer.idle || s[key] === answer.sets[key]));
            expect(fitting.length, JSON.stringify(over)).toBeLessThanOrEqual(1);
            expect(answerOf(id, s)).toBe(fitting[0]?.id ?? null);
            if (fitting[0]) met.add(fitting[0].id);
        }
        expect([...met].sort()).toEqual(QUESTIONS[id](settingsWith(recordings)).map((answer) => answer.id).sort());
    });

    it('only one setting is ever left out of the comparison, and only where it changes nothing', () => {
        const idle = [true, false].flatMap((r) => ids.flatMap((id) => QUESTIONS[id](settingsWith(r)).filter((answer) => answer.idle).map((answer) => `${id}.${answer.id}: ${answer.idle}`)));
        expect(idle).toEqual(['look.short: meetingExecLayout']);
        for (const over of combinations('look', true)) {
            const s = settingsWith(true, over);
            // The answer says what the meeting notes really look like
            expect(answerOf('look', s) === 'short', JSON.stringify(over)).toBe(wantedLayout(s) === 'levels' && s.minutesStyle === 'standard');
        }
    });

    it('both layouts on is the short page: shown as that, without a write', async () => {
        const both = { minutesStyle: 'standard', meetingLevelsLayout: true, meetingExecLayout: true, meetingNoteFunctions: true, meetingReadWhole: true } as const;
        const page = await open('look', true, both);
        expect(page.list()).toBe('short');
        expect(page.rows().hasChildNodes()).toBe(false);
        expect(page.plugin.saveSettings).not.toHaveBeenCalled();
        expect(page.plugin.settings).toMatchObject(both);
        await page.question().change!('minutes');
        await page.question().change!('short');
        expect(page.plugin.settings).toMatchObject({ ...both, meetingExecLayout: false });
    });

    it('every answer has its own words', () => {
        for (const recordings of [true, false]) for (const id of ids) for (const { id: answer } of QUESTIONS[id](settingsWith(recordings))) {
            expect((t[id].answers as Record<string, { name: string; does: string }>)[answer], `${id}.${answer}`).toMatchObject({ name: expect.stringMatching(/./), does: expect.stringMatching(/\.$/) });
        }
    });

    it('a new person never meets "As I set it below"', () => {
        for (const recordings of [true, false]) for (const id of ids) expect(answerOf(id, settingsWith(recordings)), id).not.toBeNull();
    });
});

describe('the question on the page', () => {
    it('drawing every combination of the meetings page writes nothing', async () => {
        for (const id of ['speaking', 'look'] as const) for (const over of combinations(id, true)) {
            const { plugin, list, rows, el } = await open(id, true, over);
            const fit = answerOf(id, plugin.settings);
            expect(list()).toBe(fit ?? OWN);
            expect(rows().hasChildNodes()).toBe(fit === null);
            expect(plugin.saveSettings).not.toHaveBeenCalled();
            expect(plugin.settings).toMatchObject(over);
            el.remove();
        }
    }, 120000);

    // The two of the meetings page have other answers and rows where recordings are not imported
    const cases = [...ids.map((id) => [id, true] as const), ['speaking', false] as const, ['look', false] as const];
    it.each(cases)('%s, recordings %s: choosing an answer writes what it stands for and nothing else', async (id, recordings) => {
        const page = await open(id, recordings);
        for (const answer of [...QUESTIONS[id](page.plugin.settings)].reverse()) {
            const before = structuredClone(page.plugin.settings);
            await page.question().change!(answer.id);
            await flushRender();
            expect(page.plugin.settings).toEqual({ ...before, ...answer.sets });
            expect(page.list()).toBe(answer.id);
            expect(page.el.textContent).toContain((t[id].answers as Record<string, { does: string }>)[answer.id].does);
            expect(page.rows().hasChildNodes()).toBe(false);
        }
    });

    it.each(cases)('%s, recordings %s: "As I set it below" writes nothing, shows every setting, and each writes its own', async (id, recordings) => {
        const page = await open(id, recordings);
        const before = structuredClone(page.plugin.settings);
        await page.question().change!(OWN);
        await flushRender();
        expect(page.plugin.saveSettings).not.toHaveBeenCalled();
        expect(page.plugin.settings).toEqual(before);
        const names = Array.from(page.rows().querySelectorAll('.setting-item-name')).map((x) => x.textContent!);
        const touched = new Set<string>();
        for (const name of names) {
            const c = page.control(name)!;
            const was = structuredClone(page.plugin.settings);
            // Every value of the row once: the layout is one row for two settings
            const seen = new Set<Key>();
            for (const value of c.kind === 'toggle' ? [!c.value] : c.options!.map(([one]) => one).reverse()) {
                await page.change(name, value);
                for (const key of Object.keys(was) as Key[]) if (JSON.stringify(was[key]) !== JSON.stringify(page.plugin.settings[key])) seen.add(key);
            }
            const changed = [...seen];
            expect(changed.length, name).toBeGreaterThan(0);
            changed.forEach((key) => touched.add(key));
            expect(page.list(), name).toBe(OWN);
            expect(page.rows().hasChildNodes()).toBe(true);
        }
        // Reading the whole meeting has a row of its own below
        const keys = new Set(QUESTIONS[id](page.plugin.settings).flatMap((answer) => Object.keys(answer.sets)));
        keys.delete('meetingReadWhole');
        expect([...touched].sort()).toEqual([...keys].sort());
        // Opened again, the page shows the answer that fits
        await page.show(null);
        await page.show(PAGE[id]);
        expect(page.list()).toBe(answerOf(id, page.plugin.settings) ?? OWN);
    });

    it('settings that happen to match an answer do not take the rows away while the person works', async () => {
        const page = await open('outdated', true);
        await page.question().change!(OWN);
        await page.change(en.modals.mermaidChat.stalenessNoticeSetting, true);
        expect(answerOf('outdated', page.plugin.settings)).toBe('message');
        expect(page.list()).toBe(OWN);
        await page.tab.render();
        await flushRender();
        expect(page.list()).toBe(OWN);
    });

    it('settings that fit no answer stay on the page after one is changed so that they do', async () => {
        const page = await open('outdated', true, { mermaidChatStalenessNotice: false, mermaidChatStalenessGutter: true });
        expect(page.list()).toBe(OWN);
        await page.change(en.modals.mermaidChat.stalenessGutter, false);
        expect(answerOf('outdated', page.plugin.settings)).toBe('no');
        expect(page.rows().hasChildNodes()).toBe(true);
    });

    it('Short page turns on reading the whole meeting, and its own row shows it; turning that off is seen in the question', async () => {
        const page = await open('look', true);
        const whole = en.meetingPipeline.readWholeName;
        await page.question().change!('short');
        await flushRender();
        expect(page.plugin.settings.meetingReadWhole).toBe(true);
        expect(page.control(whole)!.value).toBe(true);
        await page.change(whole, false);
        expect(page.list()).toBe(OWN);
        expect(page.rows().textContent).toContain(en.meetingPipeline.execLayoutInactive.replace('{needs}', whole));
        await page.question().change!('minutes');
        await flushRender();
        expect(page.plugin.settings.meetingReadWhole).toBe(false);
    });

    it('a choice that cannot be saved is put back and told; a newer one decides', async () => {
        const page = await open('sources', true);
        const list = page.question();
        vi.mocked(page.plugin.saveSettings).mockRejectedValueOnce(new Error('full'));
        await list.change!('authors');
        await flushRender();
        expect(page.plugin.settings.researchCitationStyle).toBe('numeric');
        expect(page.list()).toBe('numbers');
        expect(notices).toHaveLength(1);
        let fail = (): void => {};
        vi.mocked(page.plugin.saveSettings).mockImplementationOnce(() => new Promise((_, no) => { fail = () => no(new Error('full')); }));
        const first = list.change!('authors');
        await flushRender();
        expect(page.rows().inert).toBe(true);
        const second = list.change!('none');
        fail();
        await Promise.all([first, second]);
        await flushRender();
        expect(page.list()).toBe('none');
        expect(answerOf('sources', page.plugin.settings)).toBe('none');
        expect(page.rows().inert).toBe(false);
        expect(notices).toHaveLength(1);
    });

    it.each([['authors', ['authors', 'none', 'authors']], ['none', ['authors', 'numbers', 'none']]] as const)('the last of three quick choices stays (%s), and the one in between is never saved', async (last, choices) => {
        const page = await open('sources', true);
        const list = page.question();
        const kept: (string | null)[] = [];
        let go = (): void => {};
        vi.mocked(page.plugin.saveSettings).mockImplementation(async () => { kept.push(answerOf('sources', page.plugin.settings)); if (kept.length === 1) await new Promise<void>((yes) => { go = yes; }); });
        const all: unknown[] = [];
        for (const choice of choices) { all.push(list.change!(choice)); await flushRender(); }
        go();
        await Promise.all(all);
        await flushRender();
        expect(kept).toEqual(['authors', last]);
        expect(page.list()).toBe(last);
        expect(page.rows().inert).toBe(false);
    });

    it('opened while a choice is saved, the rows show the new settings', async () => {
        const page = await open('sources', true);
        const list = page.question();
        let go = (): void => {};
        vi.mocked(page.plugin.saveSettings).mockImplementationOnce(() => new Promise<void>((_, no) => { go = () => no(new Error('full')); }));
        const choice = list.change!('authors');
        await flushRender();
        await list.change!(OWN);
        go();
        await choice;
        await flushRender();
        expect(page.list()).toBe(OWN);
        expect(page.control(en.settings.research.citationStyle)!.value).toBe('numeric');
    });

    it('while a newer choice waits or is saved, the list keeps showing it and the rows stay shut', async () => {
        const page = await open('sources', true);
        const list = page.question();
        const go: (() => void)[] = [];
        vi.mocked(page.plugin.saveSettings).mockImplementation(() => new Promise<void>((yes) => { go.push(yes); }));
        const first = list.change!('authors');
        await flushRender();
        list.value = 'none';
        const second = list.change!('none');
        go[0]();
        await first;
        await flushRender();
        expect(go).toHaveLength(2);
        expect(page.list()).toBe('none');
        expect(page.rows().inert).toBe(true);
        go[1]();
        await second;
        await flushRender();
        expect(page.list()).toBe('none');
        expect(page.rows().inert).toBe(false);
    });

    it('a choice, its parts, and the same choice again while it is saved: the choice stands', async () => {
        const page = await open('sources', true);
        const list = page.question();
        let go = (): void => {};
        vi.mocked(page.plugin.saveSettings).mockImplementationOnce(() => new Promise<void>((yes) => { go = yes; }));
        const choice = list.change!('authors');
        await flushRender();
        await list.change!(OWN);
        await list.change!('authors');
        go();
        await choice;
        await flushRender();
        expect(page.list()).toBe('authors');
        expect(page.rows().hasChildNodes()).toBe(false);
    });

    it('where meeting notes are off, the rows of imported recordings stay with them', async () => {
        const over = { featureFlags: { ...settingsWith(true).featureFlags, minutes: false } };
        const { control, plugin } = await open('speaking', true, over).catch(() => { throw new Error('the page could not be drawn'); });
        const mp = en.meetingPipeline;
        for (const name of [mp.myNamesName, mp.knownPeopleName, mp.nameSpeakersName, en.meetingNames.settingName, mp.functionsName]) expect(control(name), name).toBeDefined();
        expect(plugin.saveSettings).not.toHaveBeenCalled();
    });

    it('the day of the newsletter: one list of times, and a time that is not on it stays', async () => {
        const { control, plugin } = await open('sources', true, { newsletterBriefCutoffHour: 5, newsletterBriefCutoffMinute: 7 });
        const day = control(en.settings.newsletter.dayStart)!;
        expect(day.value).toBe('05:07');
        expect(day.options!.map(([value]) => value)).toContain('05:07');
        expect(plugin.saveSettings).not.toHaveBeenCalled();
        await day.change!('12:45');
        expect([plugin.settings.newsletterBriefCutoffHour, plugin.settings.newsletterBriefCutoffMinute]).toEqual([12, 45]);
    });
});
