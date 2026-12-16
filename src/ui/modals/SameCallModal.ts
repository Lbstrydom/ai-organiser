/**
 * Asked when a transcript is about to become a note although the call already has one: add it there, or make a separate note. Closing the
 * window does neither.
 */
import { App, Modal } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { ALREADY_ADDED, type SameCall } from '../../services/meetingPipeline/callTranscripts';
import { listen } from '../utils/domUtils';

export class SameCallModal extends Modal {
    private readonly cleanups: Array<() => void> = [];

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly same: SameCall, private readonly act: { add(): void; separate(): void }) { super(app); }

    onOpen(): void {
        const t = this.plugin.t.callTranscript;
        const there = this.same.code === ALREADY_ADDED;
        this.setTitle(t.title);
        this.contentEl.createEl('p', { text: (there ? t.alreadyAsk : t.sameCallAsk).replace('{name}', () => this.same.name) });
        const row = this.contentEl.createDiv({ cls: 'ai-organiser-names-buttons' });
        const button = (text: string, run: () => void, cta = false): void => {
            const b = row.createEl('button', { text, cls: cta ? 'mod-cta' : '', attr: { type: 'button' } });
            this.cleanups.push(listen(b, 'click', () => { this.close(); run(); }));
        };
        if (there) button(t.openNote, () => { void this.app.workspace.openLinkText(this.same.notePath, '', false); }, true); else button(t.addToNote, () => this.act.add(), true);
        button(t.separate, () => this.act.separate());
    }

    onClose(): void {
        for (const c of this.cleanups.splice(0)) c();
        this.contentEl.empty();
    }
}
