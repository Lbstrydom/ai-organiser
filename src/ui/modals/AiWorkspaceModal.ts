import { App, ButtonComponent, Modal, Notice, Setting } from 'obsidian';
import { ConfirmationModal } from './ConfirmationModal';
import { liveStatusText, openLiveReview, outcomeMessage } from './LivePackReviewModal';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { MAX_CHATS, MAX_CONTEXT_SOURCES, validateChatUrl, type ChatApp, type WorkspaceRecord } from '../../services/aiWorkspaces/workspaceRecord';
import { getWorkspace, saveWorkspace } from '../../services/aiWorkspaces/workspaceService';
import { logger } from '../../utils/logger';
import { notShareableReason } from '../../services/aiWorkspaces/aiShareScope';
import { plural } from '../../utils/plural';

interface DraftChat { id: string; app: ChatApp; name: string; url: string }

/**
 * Edit the AI workspace of one project: its chat projects (Claude or ChatGPT addresses), the extra notes that feed its pack,
 * and the released mark. Rows are a draft; the record is stored only on Save, and a bad address is said so, never silently dropped.
 */
export class AiWorkspaceModal extends Modal {
    private chats: DraftChat[] = [];
    private sources: string[] = [];
    private released = false;
    private problem: HTMLElement | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly aioId: string) {
        super(app);
    }

    onOpen(): void {
        const record = getWorkspace(this.plugin, this.aioId);
        this.chats = record.chats.map((c) => ({ ...c }));
        this.sources = [...record.contextSources];
        this.released = record.released;
        this.containerEl.addClass('ai-organiser-modal-container');
        this.draw();
    }

    onClose(): void {
        this.contentEl.empty();
    }

    private draw(): void {
        const t = this.plugin.t.aiWorkspaces;
        const el = this.contentEl;
        el.empty();
        el.createEl('h3', { text: t.editTitle, cls: 'ai-organiser-modal-title' });

        el.createEl('h4', { text: t.chatsHeading });
        if (this.chats.length === 0) el.createDiv({ text: t.chatsNone, cls: 'setting-item-description' });
        this.chats.forEach((chat, i) => {
            new Setting(el)
                .then((row) => row.settingEl.addClass('ai-organiser-wrap-row'))
                .addDropdown((d) => {
                    d.addOption('claude', t.chatApps.claude).addOption('chatgpt', t.chatApps.chatgpt).setValue(chat.app).onChange((v) => { chat.app = v as ChatApp; });
                    d.selectEl.setAttribute('aria-label', t.chatAppLabel);
                })
                .addText((tx) => { tx.setPlaceholder(t.chatNameLabel).setValue(chat.name).onChange((v) => { chat.name = v; }); tx.inputEl.setAttribute('aria-label', t.chatNameLabel); })
                .addText((tx) => { tx.setPlaceholder(t.chatUrlLabel).setValue(chat.url).onChange((v) => { chat.url = v; }); tx.inputEl.setAttribute('aria-label', t.chatUrlLabel); })
                .addExtraButton((b) => b.setIcon('trash').setTooltip(t.chatRemove).onClick(() => { this.chats.splice(i, 1); this.draw(); }));
        });
        if (this.chats.length < MAX_CHATS) {
            new Setting(el).addButton((b) => b.setButtonText(t.addChat).onClick(() => {
                this.chats.push({ id: crypto.randomUUID(), app: 'claude', name: '', url: '' });
                this.draw();
            }));
        }

        el.createEl('h4', { text: t.sourcesHeading });
        el.createDiv({ text: t.sourcesDesc, cls: 'setting-item-description' });
        this.sources.forEach((path, i) => {
            new Setting(el)
                .then((row) => row.settingEl.addClass('ai-organiser-wrap-row'))
                .addText((tx) => { tx.setPlaceholder(t.sourcePlaceholder).setValue(path).onChange((v) => { this.sources[i] = v; }); tx.inputEl.setAttribute('aria-label', t.sourcePlaceholder); })
                .addExtraButton((b) => b.setIcon('trash').setTooltip(t.removeSource).onClick(() => { this.sources.splice(i, 1); this.draw(); }));
        });
        if (this.sources.length < MAX_CONTEXT_SOURCES) {
            new Setting(el).addButton((b) => b.setButtonText(t.addSource).onClick(() => { this.sources.push(''); this.draw(); }));
        }

        new Setting(el).setName(t.releasedName).setDesc(t.releasedDesc).addToggle((tg) => tg.setValue(this.released).onChange((v) => { this.released = v; }));

        this.drawLive(el);

        this.problem = el.createDiv({ cls: 'setting-item-description ai-organiser-capture-warning', attr: { role: 'status' } });
        new Setting(el)
            .addButton((b) => b.setButtonText(t.cancel).onClick(() => this.close()))
            .addButton((b) => b.setCta().setButtonText(t.save).onClick(() => { void this.save(); }));
    }

    /** The live pack: status, then the actions in order of need. Writes nothing itself; every action goes through the live pack service. */
    private drawLive(el: HTMLElement): void {
        const t = this.plugin.t.aiWorkspaces.live;
        el.createEl('h4', { text: t.sectionTitle });
        const live = getWorkspace(this.plugin, this.aioId).live;
        // Before it is turned on there is no file yet: say what it does, not a name it does not have.
        el.createDiv({ text: live ? t.sectionDesc.replace('{file}', live.fileName) : t.sectionDescOff, cls: 'setting-item-description' });
        const service = this.plugin.livePacks?.service;
        if (!service) { el.createDiv({ text: t.mobileNote, cls: 'setting-item-description' }); return; }
        el.createDiv({ text: liveStatusText(this.plugin, this.aioId), cls: 'setting-item-description ai-organiser-live-status', attr: { role: 'status' } });
        const status = this.plugin.settings.aiWorkspaceLiveStatus[this.aioId];
        const mine = live?.deviceId !== undefined && service.ownedProjects().includes(this.aioId);
        const row = new Setting(el).then((r) => r.settingEl.addClass('ai-organiser-wrap-row'));
        const run = (b: ButtonComponent, job: () => Promise<void>): void => {
            b.setDisabled(true);
            job().catch((e: unknown) => {
                logger.error('AiWorkspaces', 'Live pack action failed', e);
                new Notice(formatGuidance(describeError(this.plugin.t, 'unknown')), 9000);
            }).finally(() => { if (this.contentEl.isConnected) this.draw(); });
        };
        if (!live) {
            // No folder yet: ask for it right here, so Turn on never sends the person off to find a setting.
            const s = this.plugin.settings;
            let folder = s.aiWorkspaceLiveFolder;
            if (folder.trim() === '') {
                new Setting(el).setName(t.folderName).setDesc(t.folderDesc)
                    .then((r) => r.settingEl.addClass('ai-organiser-wrap-row'))
                    .addText((tx) => {
                        tx.setPlaceholder(t.folderPlaceholder).onChange((v) => { folder = v.trim(); });
                        tx.inputEl.setAttribute('aria-label', t.folderName);
                    });
            }
            row.addButton((b) => b.setCta().setButtonText(t.turnOn).onClick(() => {
                if (folder !== s.aiWorkspaceLiveFolder) {
                    // The folder is shared by every live pack on this computer: it may change only while none uses it.
                    if (service.ownedProjects().length > 0 || s.aiWorkspaceLiveRevocations.length > 0) {
                        new Notice(formatGuidance(describeError(this.plugin.t, 'live-folder-in-use')), 9000);
                        return;
                    }
                    const before = s.aiWorkspaceLiveFolder;
                    s.aiWorkspaceLiveFolder = folder;
                    run(b, async () => {
                        try { await this.plugin.saveSettings(); } catch (e) {
                            if (s.aiWorkspaceLiveFolder === folder) s.aiWorkspaceLiveFolder = before;
                            throw e;
                        }
                        await openLiveReview(this.plugin, this.aioId, null, () => this.draw());
                    });
                    return;
                }
                void openLiveReview(this.plugin, this.aioId, null, () => this.draw());
            }));
            return;
        }
        if (mine) {
            if (status?.state === 'needs-review' || (status?.held.length ?? 0) > 0) {
                row.addButton((b) => b.setCta().setButtonText(t.reviewHeld).onClick(() => { void openLiveReview(this.plugin, this.aioId, null, () => this.draw()); }));
            }
            row.addButton((b) => b.setButtonText(t.refreshNow).onClick(() => run(b, async () => {
                const res = await service.refresh(this.aioId, { force: true });
                if (!res.ok) new Notice(formatGuidance(describeError(this.plugin.t, res.error)), 9000);
                else new Notice(outcomeMessage(this.plugin, res.value), 6000);
            })));
        }
        row.addButton((b) => b.setWarning().setButtonText(t.turnOff).onClick(() => {
            new ConfirmationModal(this.app, t.turnOff, t.turnOffConfirm, () => run(b, async () => {
                const res = await service.turnOff(this.aioId);
                if (!res.ok) new Notice(formatGuidance(describeError(this.plugin.t, res.error)), 9000);
                else new Notice(res.value === 'stubbed' ? t.turnedOffNotice : t.requestedNotice, 8000);
            }), this.plugin).open();
        }));
    }

    private async save(): Promise<void> {
        const t = this.plugin.t.aiWorkspaces;
        const chats: WorkspaceRecord['chats'] = [];
        for (const chat of this.chats) {
            // An empty row is a row the person never filled in; a filled one with a wrong address is an error to say out loud.
            if (chat.url.trim() === '' && chat.name.trim() === '') continue;
            if (chat.url.trim() === '') { this.problem?.setText(formatGuidance(describeError(this.plugin.t, 'workspace-chat-url-missing'))); return; }
            const url = validateChatUrl(chat.app, chat.url);
            if (!url) { this.problem?.setText(formatGuidance(describeError(this.plugin.t, 'workspace-chat-url-invalid'))); return; }
            chats.push({ id: chat.id, app: chat.app, name: chat.name.trim(), url });
        }
        const current = getWorkspace(this.plugin, this.aioId);
        try {
            const res = await saveWorkspace(this.plugin, { ...current, chats, contextSources: this.sources.map((s) => s.trim()).filter((s) => s !== ''), released: this.released });
            if (!res.ok && res.error !== 'rejected') { new Notice(formatGuidance(describeError(this.plugin.t, res.error)), 9000); return; }
            const s = this.plugin.settings;
            const left = this.sources.map((p) => p.trim()).filter((p) => p !== '' && notShareableReason(p, s, s.aiWorkspacePackFolder) !== null);
            new Notice(left.length > 0 ? plural(t.sourceOutsideWarning, left.length).replace('{paths}', left.join(', ')) : t.workspaceSavedNotice, left.length > 0 ? 12000 : 5000);
            this.close();
        } catch (e) {
            logger.error('AiWorkspaces', 'Could not save the workspace', e);
            new Notice(formatGuidance(describeError(this.plugin.t, 'unknown')), 9000);
        }
    }
}
