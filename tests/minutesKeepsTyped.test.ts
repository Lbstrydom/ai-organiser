// @vitest-environment happy-dom
/** The minutes window draws itself again when a topic, file or document is added: what the person typed must stay, and where they are. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const { domObsidian, DomSetting } = await import('./helpers/domObsidian');
    type Cb = (c: unknown) => unknown;
    class Setting extends DomSetting {
        controlEl = this.settingEl;
        addTextArea(cb: Cb): this {
            const inputEl = document.createElement('textarea');
            this.settingEl.append(inputEl);
            const text = {
                inputEl,
                setValue: (v: string) => { inputEl.value = v; return text; },
                setPlaceholder: () => text,
                onChange: (fn: (v: string) => void) => { inputEl.addEventListener('input', () => fn(inputEl.value)); return text; },
            };
            cb(text);
            return this;
        }
        addToggle(cb: Cb): this {
            const toggle = { setValue: () => toggle, onChange: () => toggle };
            cb(toggle);
            return this;
        }
    }
    return { ...domObsidian(await orig() as object), Setting };
});

import { en } from '../src/i18n/en';
import { MinutesCreationModal } from '../src/ui/modals/MinutesCreationModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { App, TFile } from './mocks/obsidian';

const NOTE = 'What the open transcript says.';

function transcript(path: string): TFile {
    const f = new TFile();
    Object.assign(f, { path, name: path.split('/').pop(), extension: 'md', basename: path.split('/').pop()!.replace('.md', '') });
    return f;
}

beforeEach(() => {
    installObsidianDomShims();
    document.body.replaceChildren();
});

async function openWindow() {
    const app = new App() as any;
    const note = transcript('AI-Organiser/Transcripts/monday.md');
    app.workspace.getActiveFile = () => note;
    app.vault.read = async () => NOTE;
    const plugin = {
        app, t: en, settings: { pluginFolder: 'AI-Organiser', minutesOutputFolder: 'Meetings' },
        llmService: { getModelName: () => 'm' }, secretStorageService: { isAvailable: () => false, getSecret: async () => null },
    } as any;
    const modal = new MinutesCreationModal(app, plugin, { dictionaryService: { listDictionaries: async () => [] } as never }) as any;
    let rendered: Promise<void> = Promise.resolve();
    const realOnOpen = modal.onOpen.bind(modal);
    modal.onOpen = () => (rendered = realOnOpen());
    document.body.append(modal.contentEl);
    await modal.onOpen();
    const root = modal.contentEl as HTMLElement;
    const field = <T extends HTMLElement = HTMLTextAreaElement>(name: string) => root.querySelector(`[data-field="${name}"]`) as T;
    return {
        modal, root, field,
        type: (name: string, value: string) => { const el = field(name); el.focus(); el.value = value; el.dispatchEvent(new Event('input')); },
        redraw: async () => { modal.rerenderModal(); await rendered; await new Promise((r) => setTimeout(r, 0)); },
        create: () => root.querySelector('.ai-organiser-minutes-submit') as HTMLButtonElement,
    };
}

describe('minutes window: what is typed stays', () => {
    it('can create minutes as soon as it filled in the text itself', async () => {
        const w = await openWindow();
        expect(w.field('transcript').value).toBe(NOTE);
        expect(w.create().disabled).toBe(false);
    });

    it.each([['corrected', 'My corrected text.'], ['emptied', '']])('keeps a %s transcript when it draws again', async (_how, mine) => {
        const w = await openWindow();
        w.type('transcript', mine);
        await w.redraw();
        expect(w.field('transcript').value).toBe(mine);
    });

    it('keeps every typed field, the focus, the caret and the open section', async () => {
        const w = await openWindow();
        const typed = { title: 'Budget', agenda: 'One\nTwo', participants: 'Ann\nBo', instructions: 'Short' };
        for (const [name, value] of Object.entries(typed)) w.type(name, value);
        const section = w.field('participants').closest('details')!;
        section.open = true;
        w.field('participants').focus();
        w.field('participants').setSelectionRange(2, 3);
        await w.redraw();
        for (const [name, value] of Object.entries(typed)) expect(w.field(name).value).toBe(value);
        expect(document.activeElement).toBe(w.field('participants'));
        expect([w.field('participants').selectionStart, w.field('participants').selectionEnd]).toEqual([2, 3]);
        expect(w.field('participants').closest('details')!.open).toBe(true);
    });

    it('keeps a speaker name that was typed and not yet confirmed', async () => {
        const w = await openWindow();
        w.modal.state.speakerReview = { kind: 'pending', detected: [{ label: 'A', firstUtteranceText: 'Hi', occurrenceCount: 1 }] };
        await w.redraw();
        const name = () => w.root.querySelector('[data-testid="speaker-rename-input"]') as HTMLInputElement;
        name().value = 'Ann';
        name().dispatchEvent(new Event('input'));
        await w.redraw();
        expect(name().value).toBe('Ann');
    });
});
