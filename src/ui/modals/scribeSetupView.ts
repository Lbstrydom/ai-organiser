/** The Kindle window for a Kindle Scribe: how to share, where the folder is, a file by hand, and what waits. */
import { ButtonComponent, FileSystemAdapter, Notice, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { plural } from '../../utils/plural';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { getOs } from '../../utils/desktopRequire';
import { nodeDeps } from '../../services/offload/fingerprint';
import { checkMountFolderWithin } from '../../services/offload/localMount';
import { findScribeFolders } from '../../services/scribe/scribeFolderFinder';
import { listen } from '../utils/domUtils';
import { MAX_SCRIBE_BYTES } from '../../services/scribe/scribeDocument';
import { drawTidy, nothingNewText, openScribeWindow } from './ScribeImportModal';

export interface ScribeViewHost {
    plugin: AIOrganiserPlugin;
    el: HTMLElement;
    cleanups: Array<() => void>;
    changeKindle(): void;
    close(): void;
}

export async function useScribeFolder(host: Pick<ScribeViewHost, 'plugin'>, path: string): Promise<boolean> {
    const { plugin } = host;
    const deps = nodeDeps();
    const adapter = plugin.app.vault.adapter;
    if (path !== '' && deps) {
        const checked = await checkMountFolderWithin(deps, path, adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined);
        if (!checked.ok) { new Notice(formatGuidance(describeError(plugin.t, checked.error)), 8000); return false; }
    }
    plugin.settings.kindleScribeFolder = path;
    await plugin.saveSettings();
    if (path !== '') await plugin.scribe?.claim();
    return true;
}

function drawFolder(host: ScribeViewHost, el: HTMLElement, redraw: () => void): void {
    const { plugin } = host;
    const t = plugin.t.scribe;
    el.createEl('h4', { text: t.folderName });
    el.createEl('p', { text: t.folderDesc, cls: 'setting-item-description' });
    const found = el.createDiv();
    const row = el.createDiv({ cls: 'ai-organiser-scribe-folder' });
    const input = row.createEl('input', { type: 'text', value: plugin.settings.kindleScribeFolder, attr: { placeholder: t.folderPlaceholder, 'aria-label': t.folderName } });
    const use = (path: string): void => { void useScribeFolder(host, path).then(async (ok) => { if (ok) { await plugin.scribe?.look(); redraw(); } }); };
    new ButtonComponent(row).setButtonText(t.useFolder).onClick(() => use(input.value.trim()));

    if (plugin.settings.kindleScribeFolder !== '') {
        if (plugin.scribe?.ownership() === 'other') {
            el.createEl('p', { text: t.otherComputer });
            new ButtonComponent(el).setButtonText(t.useThisComputer).onClick(() => { void plugin.scribe?.claim().then(async () => { await plugin.scribe?.look(); redraw(); }); });
        }
        return;
    }
    const deps = nodeDeps();
    const os = getOs();
    if (!deps || !os) return;
    void findScribeFolders(deps, { home: os.homedir(), platform: os.platform() }).then((folders) => {
        if (folders.length === 0) { found.createEl('p', { text: t.noFolderFound, cls: 'setting-item-description' }); return; }
        for (const folder of folders) {
            const line = found.createDiv({ cls: 'ai-organiser-scribe-folder' });
            line.createSpan({ text: t.foundFolder.replace('{path}', folder) });
            // Never two buttons with the same name: with several finds each names its folder.
            new ButtonComponent(line).setButtonText(folders.length === 1 ? t.useFound : t.useFoundPath.replace('{path}', folder)).setCta().setClass('ai-organiser-scribe-found').onClick(() => use(folder));
        }
    });
}

function chooseFiles(host: ScribeViewHost, redraw: () => void): void {
    const input = activeDocument.createElement('input');
    input.type = 'file';
    input.accept = '.pdf';
    input.multiple = true;
    host.cleanups.push(listen(input, 'change', () => { void (async () => {
        const { plugin } = host;
        let last = '';
        for (const file of Array.from(input.files ?? [])) {
            if (file.size > MAX_SCRIBE_BYTES) { new Notice(`${file.name}: ${formatGuidance(describeError(plugin.t, 'scribe-file-too-large'))}`, 8000); continue; }
            const added = await plugin.scribe?.addFile(file.name, new Uint8Array(await file.arrayBuffer()), file.lastModified);
            if (added && !added.ok) new Notice(`${file.name}: ${formatGuidance(describeError(plugin.t, added.error))}`, 8000);
            else if (added?.ok) last = added.value || last;
            if (added?.ok && added.value === '') new Notice(nothingNewText(plugin));
        }
        redraw();
        if (last && input.files?.length === 1) openScribeWindow(plugin, last);
    })(); }));
    input.click();
}

/** Draws the whole Scribe screen into the host's element. */
export function drawScribeView(host: ScribeViewHost): void {
    const { plugin, el } = host;
    const t = plugin.t.scribe;
    const redraw = (): void => { if (el.isConnected) drawScribeView(host); };
    el.empty();
    for (const step of [t.bookSteps, t.notebookSteps, t.stepsNote]) el.createEl('p', { text: step, cls: 'setting-item-description' });

    const actions = el.createDiv({ cls: 'ai-organiser-kindle-actions' });
    new ButtonComponent(actions).setButtonText(t.change).onClick(() => host.changeKindle());
    new ButtonComponent(actions).setIcon('file-up').setButtonText(t.chooseFile).setCta().onClick(() => chooseFiles(host, redraw));

    if (!Platform.isMobile) drawFolder(host, el, redraw);

    const state = plugin.scribe?.current();
    if (!state) return;
    if (state.problem) el.createEl('p', { text: formatGuidance(describeError(plugin.t, state.problem)) });
    if (state.problem === 'scribe-record-corrupt') {
        new ButtonComponent(el).setButtonText(t.recordReset).onClick(() => { void plugin.scribe?.record.reset().then(async () => { await plugin.scribe?.look(); redraw(); }); });
    }
    for (const source of state.sources) {
        const row = el.createDiv({ cls: 'ai-organiser-scribe-folder' });
        row.createSpan({ text: `${source.title}: ${source.ask ? t.rowAsk : [
            source.fresh > 0 ? plural(source.kind === 'book' ? t.rowItems : t.rowPages, source.fresh) : '',
            source.unread > 0 ? plural(t.rowUnread, source.unread) : '',
        ].filter(Boolean).join(', ')}` });
        new ButtonComponent(row).setButtonText(t.importButton).setCta().onClick(() => { host.close(); openScribeWindow(plugin, source.sourceId); });
    }
    if (state.sources.length === 0 && !state.problem && plugin.scribe?.watches()) el.createEl('p', { text: nothingNewText(plugin) });
    if (state.skipped > 0) el.createEl('p', { text: plural(t.skipped, state.skipped), cls: 'setting-item-description' });
    if (state.more) el.createEl('p', { text: t.more, cls: 'setting-item-description' });
    drawTidy(el, plugin, (note) => { if (note) new Notice(note, 8000); redraw(); });
}
