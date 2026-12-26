// @vitest-environment happy-dom
/** What was chosen opens, and going to an earlier chat loses nothing of what the person has. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const opened: Record<string, unknown>[] = [];
const picker: { result: unknown; earlierOnly?: boolean } = { result: null };
vi.mock('obsidian', async () => await import('./mocks/obsidian'));
vi.mock('../src/ui/modals/ChatResumePickerModal', () => ({
    ChatResumePickerModal: class {
        constructor(...args: unknown[]) { picker.earlierOnly = args[6] as boolean; }
        open(): void { }
        waitForResult(): Promise<unknown> { return Promise.resolve(picker.result); }
    },
}));

import { UnifiedChatModal } from '../src/ui/modals/UnifiedChatModal';
import { registerResearchCommands } from '../src/commands/researchCommands';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { en } from '../src/i18n/en';

installObsidianDomShims();

type Fake = Record<string, ReturnType<typeof vi.fn> | unknown>;
const proto = UnifiedChatModal.prototype as unknown as Record<'openEarlierChats' | 'renderModeBar', (this: Fake) => Promise<void>>;

function window_(over: Fake = {}) {
    const history = [{ role: 'user', content: 'what was said' }];
    return {
        isProcessing: false,
        app: {},
        plugin: { t: en, settings: { enableChatPersistence: true } },
        persistenceService: { saveNow: vi.fn(async () => 'saved'), startNew: vi.fn() },
        projectService: {},
        historyMap: new Map([['free', [...history]]]),
        activeMode: 'research',
        getActiveHistory: () => history,
        buildConversationState: () => ({}),
        resumeConversation: vi.fn(async () => 'note'),
        renderAll: vi.fn(),
        notify: vi.fn(),
        close: vi.fn(),
        handleSend: vi.fn(),
        ...over,
    };
}

describe('straight to what you chose', () => {
    beforeEach(() => { picker.result = { action: 'resume', filePath: 'Chats/a.md' }; });

    it('opens research without the list of earlier chats', async () => {
        const spy = vi.spyOn(UnifiedChatModal.prototype, 'open').mockImplementation(function (this: { options: Record<string, unknown> }) { opened.push(this.options); });
        let run = () => { };
        const plugin = {
            t: en,
            app: { workspace: { activeEditor: undefined, getActiveFile: () => null } },
            addCommand: (command: { callback: () => void }) => { run = command.callback; },
        };
        registerResearchCommands(plugin as unknown as Parameters<typeof registerResearchCommands>[0]);
        run();
        spy.mockRestore();
        expect(opened).toMatchObject([{ initialMode: 'research', startNew: true }]);
    });

    it('opens an earlier chat in the same window, after saving this one, and sends nothing', async () => {
        const w = window_();
        await proto.openEarlierChats.call(w);
        expect(picker.earlierOnly).toBe(true);
        expect(w.persistenceService.saveNow).toHaveBeenCalledBefore(w.resumeConversation);
        expect(w.activeMode).toBe('note');
        // The window is not closed: typed text, research results and their handler are untouched
        expect(w.close).not.toHaveBeenCalled();
        expect(w.handleSend).not.toHaveBeenCalled();
    });

    it('changes nothing when the list is left without choosing', async () => {
        picker.result = { action: 'new' };
        const w = window_();
        await proto.openEarlierChats.call(w);
        expect(w.activeMode).toBe('research');
        expect(w.renderAll).not.toHaveBeenCalled();
    });

    it('waits while an answer or a research run is going', async () => {
        const w = window_({ isProcessing: true });
        await proto.openEarlierChats.call(w);
        expect(w.resumeConversation).not.toHaveBeenCalled();
    });

    it('stays and says what to do when the talk cannot be saved', async () => {
        const w = window_({ persistenceService: { saveNow: vi.fn(async () => { throw new Error('disk'); }) } });
        await proto.openEarlierChats.call(w);
        expect(w.resumeConversation).not.toHaveBeenCalled();
        expect(w.notify).toHaveBeenCalledWith(en.modals.unifiedChat.earlierChatsFailed);
        expect(w.activeMode).toBe('research');
    });

    it('leaves the open talk its own name when the chosen one cannot be read', async () => {
        const w = window_({ customTitle: 'My name for it', resumeConversation: vi.fn(async () => null) });
        await proto.openEarlierChats.call(w);
        expect((w as Fake).customTitle).toBe('My name for it');
    });

    it('lets nothing be sent or switched while one talk is put in another’s place', async () => {
        let saved = () => { };
        const w = window_({ persistenceService: { saveNow: vi.fn(() => new Promise<void>((r) => { saved = r; })) } });
        const going = proto.openEarlierChats.call(w);
        await vi.waitFor(() => expect((w as Fake).changingTalk).toBe(true));
        saved();
        await going;
        expect((w as Fake).changingTalk).toBe(false);
    });

    it.each([[true, false, true], [true, true, true], [false, false, false]])(
        'chats kept %s, busy %s: the button is shown %s, and waits while busy', async (kept, busy, shown) => {
            const bar = document.createElement('div');
            const w = window_({
                isProcessing: busy, modeBarEl: bar, handlers: new Map(),
                plugin: { t: en, settings: { enableChatPersistence: kept }, providerProfile: undefined },
                openChatSearch: vi.fn(),
            });
            await proto.renderModeBar.call(w);
            const button = Array.from(bar.querySelectorAll('button')).find(b => b.textContent === en.modals.unifiedChat.earlierChats);
            expect(!!button).toBe(shown);
            if (button) expect(button.disabled).toBe(busy);
        });
});
