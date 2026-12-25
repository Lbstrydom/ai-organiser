/**
 * A recording the user attaches in the minutes window must survive the window's refresh,
 * which rebuilds the list from the active note's embeds. Runs the real onOpen(), attach
 * handlers and detection; only the sections that don't decide the list are stubbed.
 */

import { vi } from 'vitest';

vi.mock('obsidian', async () => {
    const mock = await import('./mocks/obsidian');
    // The output-folder row is built inline in onOpen() and needs a control element.
    class Setting {
        controlEl = { createSpan: () => ({ addClass: () => undefined, textContent: '' }) };
        setName() { return this; }
        addButton() { return this; }
    }
    return { ...mock, Setting };
});

import { App, TFile } from './mocks/obsidian';
import { MinutesCreationModal } from '../src/ui/modals/MinutesCreationModal';

const STUBBED_SECTIONS = [
    'resolveDiarizationAvailabilityAndRefresh', 'detectEmbeddedDocumentsForPreview', 'loadAvailableDictionaries',
    'loadAvailableParticipantLists', 'renderRecordBanner', 'renderAutoDetectedBanner', 'renderAudioTranscriptionSection',
    'renderSpeakerReviewSection', 'renderContextDocumentsSection', 'renderTopSection', 'renderDictionarySection',
    'renderRecordButton', 'renderParticipantsSection', 'renderAdvancedSection', 'renderFooter',
    'autoFillTranscriptFromActiveFile', 'autoLoadExistingTranscript', 'autoFillFromDocuments',
];

function file(path: string): TFile {
    const f = new TFile();
    f.path = path;
    f.name = path.split('/').pop()!;
    f.extension = f.name.split('.').pop()!;
    f.basename = f.name.replace(/\.[^.]+$/, '');
    return f;
}

const EMBEDDED = file('Audio/embedded.mp3');
const PICKED = file('Audio/picked.mp3');
const SECOND = file('Audio/second.mp3');

async function openWindow(options?: { initialAudio?: TFile; withOpenNote?: boolean }) {
    const app = new App() as any;
    app.workspace.getActiveFile = () => file('Meetings/weekly.md');
    app.vault.read = async () => 'Notes\n\n![[embedded.mp3]]\n';
    app.metadataCache.getFirstLinkpathDest = (link: string) => (link === 'embedded.mp3' ? EMBEDDED : null);
    const plugin = { app, settings: { pluginFolder: 'AI-Organiser' }, t: { minutes: {}, modals: {} } } as any;
    const modal = new MinutesCreationModal(app, plugin, undefined, options as any) as any;
    for (const name of STUBBED_SECTIONS) {
        expect(typeof modal[name], `${name} still exists`).toBe('function');
        modal[name] = vi.fn();
    }
    let rendered: Promise<void> = Promise.resolve();
    const realOnOpen = modal.onOpen.bind(modal);
    modal.onOpen = () => (rendered = realOnOpen());
    await modal.onOpen();

    const stubPicker = (files: TFile[]) => {
        const outcome = { kind: 'selected', sources: files.map((f) => ({ kind: 'vault', file: f })) };
        modal.audioCoordinator.requestVaultPick = async () => outcome;
        modal.audioCoordinator.requestAttachFromDevice = async () => outcome;
        modal.audioCoordinator.importToVault = async (s: { file: TFile }) => ({ ok: true, value: { file: s.file } });
    };
    return {
        listed: () => modal.state.detectedAudioFiles.map((d: any) => d.resolvedFile?.path),
        refresh: async () => { modal.rerenderModal(); await rendered; },
        pick: async (...files: TFile[]) => { stubPicker(files); await modal.handlePickVaultIntent(); await rendered; },
        attach: async (...files: TFile[]) => { stubPicker(files); await modal.handleAttachIntent(); await rendered; },
        ignore: async () => { modal.handleDetectedDismiss(); await rendered; },
        source: () => modal.sourceFileAtOpen,
        use: () => { modal.handleDetectedAccept(); },
    };
}

describe('minutes window: attached recordings survive a refresh', () => {
    it('lists the note\'s own embedded recording', async () => {
        const w = await openWindow();
        expect(w.listed()).toEqual([EMBEDDED.path]);
    });

    it.each(['pick', 'attach'] as const)('keeps a recording added with %s', async (how) => {
        const w = await openWindow();
        await w[how](PICKED);
        expect(w.listed()).toEqual([EMBEDDED.path, PICKED.path]);
        await w.refresh();
        expect(w.listed()).toEqual([EMBEDDED.path, PICKED.path]);
    });

    it('keeps every recording across several picks, each once', async () => {
        const w = await openWindow();
        await w.pick(PICKED);
        await w.attach(SECOND);
        await w.pick(PICKED, EMBEDDED);
        expect(w.listed()).toEqual([EMBEDDED.path, PICKED.path, SECOND.path]);
    });

    it('keeps the recording the window was opened with', async () => {
        const w = await openWindow({ initialAudio: PICKED });
        await w.attach(SECOND);
        expect(w.listed()).toEqual([EMBEDDED.path, PICKED.path, SECOND.path]);
    });

    it('opened for a recording that was clicked, takes nothing of the note that is open', async () => {
        const w = await openWindow({ initialAudio: PICKED, withOpenNote: false });
        expect(w.listed()).toEqual([PICKED.path]);
        expect(w.source()).toBeNull();
        await w.refresh();
        expect(w.listed()).toEqual([PICKED.path]);
    });

    it('Ignore drops the note\'s recording for good but keeps attached ones', async () => {
        const w = await openWindow();
        await w.pick(PICKED);
        await w.ignore();
        expect(w.listed()).toEqual([PICKED.path]);
        await w.refresh();
        expect(w.listed()).toEqual([PICKED.path]);
    });

    it('a recording ignored in the note can still be attached on purpose', async () => {
        const w = await openWindow();
        await w.ignore();
        await w.pick(EMBEDDED);
        expect(w.listed()).toEqual([EMBEDDED.path]);
    });

    it('"Use it" keeps the note\'s recording across a refresh', async () => {
        const w = await openWindow();
        w.use();
        await w.refresh();
        expect(w.listed()).toEqual([EMBEDDED.path]);
    });
});
