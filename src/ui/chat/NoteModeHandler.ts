import { buildNoteChatPrompt, noteChatLimit } from '../../services/prompts/chatPrompts';
import { getMaxContentCharsForModel } from '../../services/tokenLimits';
import { mainCapabilityModel } from '../../services/azure/azureModelSync';
import type { ChatModeHandler, ModalContext } from './ChatModeHandler';
import type { Translations } from '../../i18n/types';

export class NoteModeHandler implements ChatModeHandler {
    readonly mode = 'note' as const;

    isAvailable(ctx: ModalContext): boolean {
        return !!ctx.options.noteContent?.trim();
    }

    unavailableReason(t: Translations): string {
        return t.modals.unifiedChat.noteUnavailable;
    }

    getIntroMessage(t: Translations): string {
        return t.modals.unifiedChat.introNote;
    }

    getPlaceholder(t: Translations): string {
        return t.modals.unifiedChat.placeholderNote || t.modals.unifiedChat.placeholder;
    }

    renderContextPanel(container: HTMLElement, ctx: ModalContext): void {
        const t = ctx.plugin.t.modals.unifiedChat;
        const title = ctx.options.noteTitle || t.modeNote;
        container.createEl('div', {
            cls: 'ai-organiser-chat-context-line',
            text: t.discussingNote.replace('{title}', title)
        });
        if ((ctx.options.noteContent?.length ?? 0) > this.limit(ctx)) {
            container.createEl('div', { cls: 'ai-organiser-chat-context-line', text: t.noteCutShort });
        }
    }

    private limit(ctx: ModalContext): number {
        const s = ctx.plugin.settings;
        const cloud = s.serviceType === 'cloud';
        return noteChatLimit(getMaxContentCharsForModel(cloud ? s.cloudServiceType : 'local', cloud ? mainCapabilityModel(s) : undefined));
    }

    buildPrompt(query: string, history: string, ctx: ModalContext) {
        const t = ctx.plugin.t.modals.unifiedChat;
        const noteTitle = ctx.options.noteTitle || t.modeNote;
        const noteContent = ctx.options.noteContent || '';
        return Promise.resolve({
            prompt: buildNoteChatPrompt(query, noteContent, noteTitle, history, this.limit(ctx))
        });
    }

    getActionDescriptors(_t: Translations): [] {
        return [];
    }

    dispose(): void {
        // No-op
    }
}
