/**
 * Choose the exported meeting transcript to make a meeting note from: the vault's .vtt, .docx and .txt files, newest first.
 */
import { FuzzySuggestModal, Notice, type App, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { TRANSCRIPT_EXTENSIONS } from '../../services/meetingPipeline/meetingTranscriptParse';

export class MeetingTranscriptChooserModal extends FuzzySuggestModal<TFile> {
    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly onChoose: (file: TFile) => void) {
        super(app);
        this.setPlaceholder(plugin.t.meetingPipeline.transcriptChooserPlaceholder);
    }

    onOpen(): void {
        void super.onOpen();
        if (this.getItems().length === 0) {
            new Notice(this.plugin.t.meetingPipeline.transcriptChooserEmpty, 8000);
            this.close();
        }
    }

    getItems(): TFile[] {
        return this.app.vault.getFiles()
            .filter((f) => TRANSCRIPT_EXTENSIONS.includes(f.extension.toLowerCase()) && this.plugin.plaudImport?.processing.transcriptSourceAllowed(f.path) === true)
            .sort((a, b) => b.stat.mtime - a.stat.mtime);
    }

    getItemText(file: TFile): string {
        return file.path;
    }

    onChooseItem(file: TFile): void {
        this.onChoose(file);
    }
}
