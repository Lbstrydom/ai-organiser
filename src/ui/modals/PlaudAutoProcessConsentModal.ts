/**
 * The consent for automatic processing: who the audio and text will go to, resolved the way the requests themselves are resolved.
 * Confirming stores those recipients; the queue compares the live recipient with them before every dispatch.
 */
import { App, Modal, Notice, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { resolveMeetingEgress, type ResolvedEgress } from '../../services/meetingPipeline/meetingEgress';
import type { MeetingConsent, Recipient } from '../../services/meetingPipeline/meetingConsent';

const describe = (r: Recipient): string => [r.provider, r.host, r.deployment].filter((x) => x !== '').join(' · ');

export class PlaudAutoProcessConsentModal extends Modal {
    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly stale: boolean, private readonly done: (confirmed: boolean) => void) {
        super(app);
    }

    private settled = false;
    private names = '';

    onOpen(): void {
        const t = this.plugin.t.meetingPipeline;
        this.contentEl.addClass('ai-organiser-plaud-consent');
        this.setTitle(this.stale ? t.consentStaleTitle : t.consentTitle);
        void this.draw(t);
    }

    private async draw(t: typeof this.plugin.t.meetingPipeline): Promise<void> {
        const el = this.contentEl;
        const egress: ResolvedEgress = await resolveMeetingEgress(this.plugin);
        el.empty();
        el.createEl('p', { text: this.stale ? t.consentStale : t.consentIntro });
        const list = el.createEl('ul');
        if (egress.transcription) list.createEl('li', { text: t.consentTranscription.replace('{recipient}', describe(egress.transcription)) });
        if (egress.diarization) list.createEl('li', { text: t.consentDiarization.replace('{recipient}', describe(egress.diarization)) });
        list.createEl('li', { text: t.consentLlm.replace('{recipient}', describe(egress.llm)) });
        if (!egress.transcription) el.createEl('p', { cls: 'ai-organiser-plaud-error', text: t.consentNoTranscription });
        el.createEl('p', { cls: 'setting-item-description', text: t.consentCheckNote });
        if (this.plugin.settings.plaudImportAs === 'transcript') el.createEl('p', { cls: 'setting-item-description', text: t.consentAudioMode });
        // Who "me" is in a meeting: empty by default, so the person says it here (the settings can change it later).
        this.names = this.plugin.settings.meetingMyNames.join(', ');
        new Setting(el).setName(t.consentNames).setDesc(t.consentNamesDesc).addText((text) => text.setValue(this.names).onChange((value) => { this.names = value; }));
        const row = el.createDiv({ cls: 'ai-organiser-plaud-actions' });
        const ok = row.createEl('button', { text: this.stale ? t.consentStaleConfirm : t.consentConfirm, cls: 'mod-cta' });
        ok.disabled = !egress.transcription;
        ok.addEventListener('click', () => { void this.confirm(egress); });
        row.createEl('button', { text: t.consentCancel }).addEventListener('click', () => this.close());
    }

    private async confirm(egress: ResolvedEgress): Promise<void> {
        if (!egress.transcription) return;
        const s = this.plugin.settings;
        const consent: MeetingConsent = { at: new Date().toISOString(), recipients: { transcription: egress.transcription, diarization: egress.diarization, llm: egress.llm } };
        s.meetingMyNames = this.names.split(',').map((n) => n.trim()).filter((n) => n !== '');
        s.plaudAutoProcessConsent = consent;
        s.plaudAutoProcess = true;
        if (s.plaudImportAs === 'transcript') s.plaudImportAs = 'audio';
        await this.plugin.saveSettings();
        this.settled = true;
        this.done(true);
        this.close();
        this.plugin.plaudImport?.processing.resume();
        new Notice(this.plugin.t.meetingPipeline.consentConfirm, 3000);
    }

    onClose(): void {
        this.contentEl.empty();
        if (!this.settled) this.done(false);
    }
}
