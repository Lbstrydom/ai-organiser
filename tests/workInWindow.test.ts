// @vitest-environment happy-dom
/** "Work in what I kept" from the command to the note: choose, read, ask, look, write. Invented notes; the AI and the web are played. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ notices: [] as string[], prompts: [] as string[], cut: false, drawn: [] as object[], answer: '' as string | (() => Promise<string>), dead: [] as string[], opened: [] as string[], room: 100000, progress: [] as { abortController: AbortController }[], marked: vi.fn(async () => true) }));
vi.mock('obsidian', async () => {
    const real = await import('./mocks/obsidian');
    const { domObsidian, DomSetting } = await import('./helpers/domObsidian');
    return { ...domObsidian(real), Setting: DomSetting, MarkdownRenderer: { render: async (_a: unknown, text: string, el: HTMLElement, _p: string, c: object) => { at.drawn.push(c); el.innerHTML = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'); } }, Notice: class { constructor(t: string) { at.notices.push(t); } } };
});
vi.mock('../src/services/llmFacade', async (real) => ({ ...(await real<object>()), summarizeText: async (_c: unknown, prompt: string) => { at.prompts.push(prompt); const content = typeof at.answer === 'string' ? at.answer : await at.answer(); return content ? { success: true, content, truncated: at.cut } : { success: false, error: 'The AI did not answer' }; } }));
vi.mock('../src/services/progress', () => ({ withProgressResult: async (o: { abortController: AbortController }, work: (r: unknown) => Promise<{ ok: boolean; error?: string }>) => { at.progress.push(o); const r = await work({ setPhase: () => undefined }); if (!r.ok && r.error !== 'cancelled') at.notices.push(r.error!); return r; } }));
vi.mock('../src/services/privacyNotice', () => ({ ensurePrivacyConsent: async () => true }));
vi.mock('../src/services/apiKeyHelpers', () => ({ getYouTubeGeminiApiKey: async () => null, getAudioTranscriptionApiKey: async () => null, getAuditProviderConfig: async () => null }));
vi.mock('../src/services/pdfTranslationService', () => ({ getPdfProviderConfig: async () => null }));
vi.mock('../src/services/metadataPostOp', () => ({ markNoteProcessed: at.marked }));
vi.mock('../src/services/tokenLimits', async (real) => ({ ...(await real<object>()), getMaxContentChars: () => at.room }));
vi.mock('../src/services/webContentService', () => ({ openInBrowser: vi.fn(), fetchArticle: async (url: string) => { at.opened.push(url); return at.dead.includes(url) ? { success: false, error: 'HTTP 404' } : { success: true, content: { content: `PAGE ${url}` } }; } }));

import { Component, Platform } from 'obsidian';
import { registerIntegrationCommands } from '../src/commands/integrationCommands';
import { en } from '../src/i18n/en';
import { entriesOf } from '../src/utils/keptSection';
import { buildWorkInPrompt } from '../src/services/prompts/integrationPrompts';
import { DEFAULT_FORMAT_STRATEGY } from '../src/core/constants';
import { openWindows } from './helpers/domObsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { oneTab } from './helpers/oneTab';

installObsidianDomShims();
const opened = openWindows as unknown as { close(): void }[];
const t = en.modals.workIn;
const leave = en.meetingPipeline;
const settle = () => new Promise((r) => setTimeout(r, 10));
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label)!;
const press = async (label: string) => { button(label).click(); await settle(); };
const text = () => document.body.textContent ?? '';
const ticks = () => Array.from(document.querySelectorAll<HTMLInputElement>('li input[type=checkbox]'));
const part = (title: string) => Array.from(document.querySelectorAll('section')).find((s) => s.querySelector('h3')?.textContent === title)!;
const tickIn = (title: string, label: string) => Array.from(part(title).querySelectorAll('label')).find((l) => l.textContent === label)?.querySelector('input') ?? null;
const set = (box: HTMLInputElement, on: boolean) => { box.checked = on; box.dispatchEvent(new Event('change')); };
const place = (value: string) => { const s = document.querySelector('select')!; s.value = value; s.dispatchEvent(new Event('change')); };

const OWN = '---\ntags: [boats]\n---\n# Boats\n\nI think wood is best.\n\nPaint comes later.\n';
const NOTE = `${OWN}
---

## Kept for later

### Source: Oak (2026-01-01)
> From: https://a.example/oak

Oak is hard.

### Source: The Yard (2026-01-02)

Steel lasts longer than wood.

### Source: Sails (2026-01-03)

Three sails are enough.
`;
const [OAK, YARD, SAILS] = entriesOf(NOTE);
const add = (item: number, after: string, words: string, contradicts = false) => ({ item, after, text: words, contradicts });
const THREE = JSON.stringify({ additions: [add(1, 'Paint comes later', 'Oak needs oil.'), add(2, 'wood is best', 'Steel lasts longer.', true), add(3, '', 'Three sails.')] });

/** The length of the instructions around the texts. */
const around = () => buildWorkInPrompt('', [], { format: DEFAULT_FORMAT_STRATEGY, detail: 'concise', persona: 'Be plain.' }).length;

async function desk(note = NOTE) {
    const d = oneTab(note, '# Other\n', async () => ({ success: true }));
    Object.assign(d.plugin.configService, { getPersonas: async () => [{ id: 'p', name: 'Plain' }], getDefaultPersona: async () => ({ id: 'p', name: 'Plain' }), getPersonaPrompt: async () => 'Be plain.' });
    d.plugin.analyzeAndTagNote = vi.fn();
    registerIntegrationCommands(d.plugin);
    d.commands.get('integrate-pending-content').callback();
    await settle();
    return { ...d, note: () => d.disk.get('asked.md')! };
}
beforeEach(() => { document.body.replaceChildren(); Object.assign(at, { notices: [], prompts: [], cut: false, drawn: [], answer: THREE, dead: [], opened: [], room: 100000, progress: [] }); at.marked.mockClear(); });

describe('before anything is sent', () => {
    it('shows every kept thing with its own tick and its whole text, and says to whom it goes', async () => {
        await desk();
        expect(ticks()).toHaveLength(3);
        expect(ticks().every((b) => b.checked)).toBe(true);
        expect(Array.from(document.querySelectorAll('li label')).map((l) => l.textContent)).toEqual(['Oak', 'The Yard', 'Sails']);
        expect(document.querySelector('li details div')!.textContent).toBe('https://a.example/oak\n\nOak is hard.');
        expect(text()).toContain('go to Claude (Anthropic), with the text behind their links');
        expect(document.querySelector<HTMLDetailsElement>('.ai-organiser-work-in-more')!.open).toBe(false);
        expect(at.prompts).toEqual([]);
        expect(at.opened).toEqual([]);
    });
    it('a thing that is not ticked is not opened, not sent and stays', async () => {
        const d = await desk();
        set(ticks()[0], false); set(ticks()[2], false);
        at.answer = JSON.stringify({ additions: [add(1, 'wood is best', 'Steel lasts longer.')] });
        await press(t.start);
        expect(at.opened).toEqual([]);
        expect(at.prompts[0]).toContain('Steel lasts longer than wood.');
        expect(at.prompts[0]).not.toContain('Oak');
        expect(at.prompts[0]).not.toContain('Three sails');
        await press(t.add);
        expect(entriesOf(d.note()).map((e) => e.raw)).toEqual([OAK.raw, SAILS.raw]);
    });
    it('none ticked: the button is off, and says what to do', async () => {
        await desk();
        for (const b of ticks()) set(b, false);
        expect(button(t.start).disabled).toBe(true);
        expect(document.querySelector('[role=status]')!.textContent).toBe(t.tickOne);
        set(ticks()[1], true);
        expect(button(t.start).disabled).toBe(false);
    });
    it('nothing kept: says so and leads to Keep for later', async () => {
        await desk(OWN);
        expect(text()).toContain(t.nothingKept);
        expect(document.querySelectorAll('button')).toHaveLength(1);
        await press(t.keepSomething);
        expect(document.querySelector('textarea')).not.toBeNull();
    });
    it('when it cannot even start, it says so', async () => {
        const d = oneTab(NOTE, '', async () => ({}));
        Object.assign(d.plugin.configService, { getPersonas: async () => { throw new Error('gone'); } });
        registerIntegrationCommands(d.plugin);
        d.commands.get('integrate-pending-content').callback();
        await settle();
        expect(at.notices).toEqual([en.oneDriveLink.unexpectedErrorNotice]);
    });
    it('a protected note is refused before anything is read or sent', async () => {
        const d = oneTab(NOTE, '', async () => ({}));
        d.files.asked.path = 'Safe/asked.md';
        d.plugin.settings.protectedFolders = ['Safe'];
        registerIntegrationCommands(d.plugin);
        d.commands.get('integrate-pending-content').callback();
        await settle();
        expect(at.notices).toEqual([en.messages.protectedNoteNotModified]);
        expect(document.querySelector('[data-title]')).toBeNull();
    });
    it('the note goes as the person\'s own text, without what is kept; the kept things as somebody else\'s', async () => {
        await desk();
        await press(t.start);
        const note = /<note>\n([\s\S]*?)\n<\/note>/.exec(at.prompts[0])![1];
        expect(note).toContain('I think wood is best.');
        expect(note).not.toContain('Oak');
        expect(at.prompts[0]).toContain('PAGE https://a.example/oak');
        expect(at.prompts[0]).toContain('Be plain.');
    });
});

describe('two worked in, a third refused', () => {
    it('writes nothing before the button; then every sentence of the person stands as it was', async () => {
        const d = await desk();
        await press(t.start);
        expect(d.note()).toBe(NOTE);
        expect(part('Oak').textContent).toContain('Goes below: “Paint comes later”');
        expect(part('The Yard').textContent).toContain('Says something else than: “wood is best”');
        expect(part('Sails').textContent).toContain(t.atEnd);
        set(tickIn('Sails', t.addThis)!, false);
        await press(t.add);
        const main = d.note().slice(0, d.note().indexOf('\n---\n\n## References'));
        expect(main).toBe(OWN.replace('best.\n', 'best.\n\n> [!warning] The Yard says something else\n> Steel lasts longer.\n').replace('later.\n', 'later.\n\nOak needs oil.\n'));
        expect(entriesOf(d.note()).map((e) => e.raw)).toEqual([SAILS.raw]);
        expect(d.note().match(/a\.example\/oak/g)).toHaveLength(1);
        expect(d.note()).toContain('## References\n> **Web:** [Oak](https://a.example/oak) (2026-01-01)');
        expect(at.notices).toEqual(['2 kept things worked in. 1 stays in Kept for later.']);
        expect(document.querySelector('section')).toBeNull();
        expect(at.marked).toHaveBeenCalledTimes(1);
    });
    it('the last one takes the heading with it', async () => {
        const d = await desk();
        await press(t.start);
        await press(t.add);
        expect(d.note()).not.toContain('Kept for later');
    });
    it('a question stays although its thing was worked in', async () => {
        const d = await desk();
        await press(t.start);
        const field = part('Oak').querySelector<HTMLInputElement>('input[type=text]')!;
        expect(field.getAttribute('aria-label')).toBe('A question that stays in Kept for later, about Oak');
        field.value = 'How much oil?'; field.dispatchEvent(new Event('input'));
        await press(t.add);
        expect(entriesOf(d.note())).toMatchObject([{ title: 'Question about Oak', text: 'How much oil?', link: 'https://a.example/oak' }]);
    });
    it('a contradiction whose sentence was not found still says that it is one', async () => {
        at.answer = JSON.stringify({ additions: [add(2, 'invented words', 'Steel lasts longer.', true)] });
        await desk();
        await press(t.start);
        expect(part('The Yard').textContent).toContain(`${t.saysOtherThanYou} ${t.atEnd}`);
    });
    it('all refused and nothing asked: says so, writes nothing', async () => {
        const d = await desk();
        await press(t.start);
        for (const title of ['Oak', 'The Yard', 'Sails']) set(tickIn(title, t.addThis)!, false);
        await press(t.add);
        expect(document.querySelector('[role=alert]')!.textContent).toBe(t.nothingChosen);
        expect(d.note()).toBe(NOTE);
    });
    it('two clicks write once', async () => {
        const d = await desk();
        await press(t.start);
        const b = button(t.add);
        b.click(); b.click();
        await settle();
        expect(d.note().match(/Oak needs oil/g)).toHaveLength(1);
    });
});

const strayClick = async () => { opened.at(-1)!.close(); await settle(); };
describe('a stray click on the answer', () => {
    it('asks first, also before anything was changed; Stay keeps the ticks and the questions, Leave writes nothing', async () => {
        const d = await desk();
        await press(t.start);
        await strayClick();
        expect(text()).toContain(t.leaveText);
        await press(leave.choiceLeaveNo);
        set(tickIn('Sails', t.addThis)!, false);
        const field = part('Oak').querySelector<HTMLInputElement>('input[type=text]')!;
        field.value = 'How much oil?'; field.dispatchEvent(new Event('input'));
        await strayClick();
        await press(leave.choiceLeaveNo);
        expect(tickIn('Sails', t.addThis)!.checked).toBe(false);
        expect(part('Oak').querySelector<HTMLInputElement>('input[type=text]')!.value).toBe('How much oil?');
        await strayClick();
        await press(leave.choiceLeaveYes);
        expect(document.querySelector('section')).toBeNull();
        expect(d.note()).toBe(NOTE);
        expect(at.marked).not.toHaveBeenCalled();
    });
    it('Cancel closes at once', async () => {
        await desk();
        await press(t.start);
        await press(en.modals.cancel);
        expect(document.querySelector('section')).toBeNull();
        expect(text()).not.toContain(t.leaveText);
    });
});

describe('the buttons', () => {
    afterEach(() => { Object.assign(Platform, { isPhone: false }); });
    const row = (label: string) => Array.from(button(label).parentElement!.querySelectorAll('button')).map((b) => b.textContent);
    it.each([false, true])('phone %s: the one that goes on is first only on a phone', async (isPhone) => {
        Object.assign(Platform, { isPhone });
        await desk();
        const turned = (labels: string[]) => (isPhone ? [...labels].reverse() : labels);
        expect(row(t.start)).toEqual(turned([en.modals.cancel, t.start]));
        await press(t.start);
        expect(row(t.add)).toEqual(turned([en.modals.cancel, t.copy, t.add]));
    });
});

describe('what stays, and why', () => {
    it('a link that cannot be read: its words are used, it stays with the reason, and is no reference; it goes only when the person says so', async () => {
        for (const out of [false, true]) {
            document.body.replaceChildren();
            at.dead = ['https://a.example/oak'];
            const d = await desk();
            await press(t.start);
            expect(part('Oak').textContent).toContain('this page could not be read');
            expect(tickIn('The Yard', t.takeOut)).toBeNull();
            if (out) set(tickIn('Oak', t.takeOut)!, true);
            await press(t.add);
            expect(d.note()).toContain('Oak needs oil.');
            expect(entriesOf(d.note()).map((e) => e.raw)).toEqual(out ? [] : [OAK.raw]);
            expect(d.note()).not.toContain('## References');
        }
    });
    it('nothing new for a thing: it stays, and says so', async () => {
        at.answer = JSON.stringify({ additions: [add(2, 'wood is best', 'Steel.')] });
        const d = await desk();
        await press(t.start);
        expect(part('Oak').textContent).toContain(t.nothingNew);
        await press(t.add);
        expect(entriesOf(d.note()).map((e) => e.title)).toEqual(['Oak', 'Sails']);
    });
    it('no room for all: the rest is named and stays', async () => {
        at.room = around() + OWN.length + 520;
        const d = await desk(NOTE.replace('Three sails are enough.', 'Three sails. '.repeat(60)));
        at.answer = JSON.stringify({ additions: [add(1, '', 'Oak.'), add(2, '', 'Steel.')] });
        await press(t.start);
        expect(text()).toContain(t.tooLong + 'Sails');
        expect(at.prompts[0]).not.toContain('Three sails');
        await press(t.add);
        expect(entriesOf(d.note()).map((e) => e.title)).toEqual(['Sails']);
    });
    it('the note alone is too long: nothing is read or sent, and the choices come back', async () => {
        at.room = around() + 100;
        await desk();
        set(ticks()[2], false);
        await press(t.start);
        expect(at.opened).toEqual([]);
        expect(at.prompts).toEqual([]);
        expect(at.notices).toEqual([t.noteTooLong]);
        expect(ticks().map((b) => b.checked)).toEqual([true, true, false]);
    });
    it('an answer in another form is one text for the end; it takes nothing out and adds no reference', async () => {
        at.answer = 'Oak needs oil, and steel lasts.';
        const d = await desk();
        await press(t.start);
        expect(text()).toContain(t.loose);
        await press(t.add);
        expect(d.note()).toBe(NOTE.replace('Paint comes later.\n', 'Paint comes later.\n\nOak needs oil, and steel lasts.\n'));
    });
});

describe('meanwhile', () => {
    it('the note was changed: nothing is written, the window shows the new places, and the next click writes', async () => {
        const d = await desk();
        await press(t.start);
        const changed = NOTE.replace('I think wood is best.', 'I think oak is best.');
        d.type(''); d.editor.replaceRange(changed, 0, NOTE.length);
        await press(t.add);
        expect(d.note()).toBe(changed);
        expect(document.querySelector('[role=alert]')!.textContent).toBe(t.moved);
        expect(part('The Yard').textContent).toContain(t.atEnd);
        await press(t.add);
        expect(d.note()).toContain('I think oak is best.\n\nPaint comes later.\n\nOak needs oil.');
        expect(d.note()).toContain('> Steel lasts longer.');
    });
    it('a kept thing was changed while the choices were open: its old text is not sent, and the choices come again', async () => {
        const d = await desk();
        d.editor.replaceRange(NOTE.replace('Oak is hard.', 'Oak is soft.'), 0, NOTE.length);
        await press(t.start);
        expect(at.prompts).toEqual([]);
        expect(at.notices).toEqual([t.keptChanged]);
        expect(document.querySelector('li details div')!.textContent).toContain('Oak is soft.');
        await press(t.start);
        expect(at.prompts[0]).toContain('Oak is soft.');
    });
    it('another note is in front: it goes to the note it was asked in', async () => {
        const d = await desk();
        await press(t.start);
        d.turn();
        await press(t.add);
        expect(d.note()).toContain('Oak needs oil.');
        expect(d.disk.get('other.md')).toBe('# Other\n');
    });
    it('stopped while the AI works: its late answer is thrown away', async () => {
        const d = await desk();
        at.answer = async () => { at.progress[0].abortController.abort(); return THREE; };
        await press(t.start);
        expect(document.querySelector('section')).toBeNull();
        expect(document.querySelector('[data-title]')).toBeNull();
        expect(d.note()).toBe(NOTE);
    });
    it('the AI does not answer: the choices are still there', async () => {
        at.answer = '';
        const d = await desk();
        set(ticks()[0], false);
        await press(t.start);
        expect(at.notices).toEqual(['The AI did not answer']);
        expect(ticks().map((b) => b.checked)).toEqual([false, true, true]);
        expect(d.note()).toBe(NOTE);
    });
});

describe('how much', () => {
    const lengthList = () => Array.from(document.querySelectorAll('select')).find((s) => s.getAttribute('aria-label') === t.length)!;
    it('beside the own sentences the standard is the key points; for a whole place all of it, as before', async () => {
        await desk();
        expect(lengthList().value).toBe('concise');
        place('append');
        expect(lengthList().value).toBe('full');
        await press(t.start);
        expect(at.prompts[0]).toContain('Include all relevant new information, details, and examples.');
    });
    it('what the person chose stays when the place changes', async () => {
        await desk();
        lengthList().value = 'full'; lengthList().dispatchEvent(new Event('change'));
        place('append'); place('add');
        expect(lengthList().value).toBe('full');
        await press(t.start);
        expect(at.prompts[0]).toContain('Include all relevant new information, details and examples.');
    });
});

describe('the preview', () => {
    it('is drawn; Copy gives the Markdown; what was drawn goes with the window', async () => {
        at.answer = JSON.stringify({ additions: [add(1, '', '**Oil** it.')] });
        const copied: string[] = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s: string) => { copied.push(s); } } });
        const unload = vi.spyOn(Component.prototype, 'unload');
        await desk();
        await press(t.start);
        expect(part('Oak').querySelector('strong')?.textContent).toBe('Oil');
        await press(t.copy);
        expect(copied).toEqual(['**Oil** it.']);
        expect(unload).not.toHaveBeenCalled();
        await press(en.modals.cancel);
        expect(unload.mock.contexts).toEqual([at.drawn[0]]);
        unload.mockRestore();
    });
});

describe('an answer that stopped halfway', () => {
    it.each(['add', 'append', 'cursor', 'callout', 'merge'])('%s: nothing is written, nothing leaves, and the choices come back', async (where) => {
        const d = await desk();
        if (where !== 'add') place(where);
        at.cut = true;
        await press(t.start);
        expect(at.notices).toEqual([t.answerCut]);
        expect(d.note()).toBe(NOTE);
        expect(ticks()).toHaveLength(3);
    });
});

describe('the other places', () => {
    it.each(['append', 'cursor'])('%s: only the ticked things are sent, not the note; what could not be read stays', async (where) => {
        at.dead = ['https://a.example/oak'];
        at.answer = 'ONE NEW TEXT';
        const d = await desk();
        place(where);
        expect(text()).toContain('The note itself is not sent.');
        set(ticks()[2], false);
        await press(t.start);
        expect(at.prompts[0]).not.toContain('I think wood');
        expect(at.prompts[0]).not.toContain('Three sails');
        expect(d.note()).toContain('ONE NEW TEXT');
        expect(d.note()).toContain('I think wood is best.');
        expect(entriesOf(d.note()).map((e) => e.title)).toEqual(['Oak', 'Sails']);
        expect(at.notices.at(-1)).toContain('1 kept thing worked in. 1 stays');
    });
    it('a note without a text of its own cannot be written anew, and nothing is sent', async () => {
        await desk(NOTE.slice(OWN.length));
        place('merge');
        await press(t.start);
        expect(at.prompts).toEqual([]);
        expect(at.notices).toEqual([en.messages.noMainContentToIntegrateInto]);
    });
});
