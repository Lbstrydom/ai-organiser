/**
 * The start of picture search: which company was chosen, the test of its key, what would be sent, and the one
 * question before the first page picture leaves. The settings panel and the start of the plugin both come here.
 */
import { Notice, type App, type EventRef } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettings } from '../../core/settings';
import { searchExcludedFolders } from '../../core/settings';
import { isInsideOrEqual } from '../../core/protectedPaths';
import { notPeopleFile } from '../../core/peopleFiles';
import { answerWithModal } from '../../ui/modals/ConfirmationModal';
import { logger } from '../../utils/logger';
import { askNow, askOf } from '../aiCheck';
import { isUnclear } from '../aiFailure';
import { capabilityChoice } from '../azure/resolveAzureCapability';
import { isAzureMode } from '../azure/endpointResolver';
import { resolveEnable, isFeatureEnabled } from '../featureService';
import { selectVisualBackend } from './visualBackendResolver';
import type { CohereV4Config } from './cohereV4VisualEmbeddingService';
import { embeddedPdfPaths, type VisualIndexService } from './visualIndexService';

export type VisualCompany = 'cohere' | 'azure';

export const companyOf = (cfg: Pick<CohereV4Config, 'backend'>): VisualCompany =>
    cfg.backend === 'azure-cohere-v4' ? 'azure' : 'cohere';

/** A yes counts for the company it was said for, and for no other. */
export const hasVisualConsent = (settings: AIOrganiserSettings, cfg: Pick<CohereV4Config, 'backend'>): boolean =>
    settings.visualSearchConsent === companyOf(cfg);

export const isKeptOutOfSearch = (settings: AIOrganiserSettings, path: string): boolean =>
    searchExcludedFolders(settings).some((folder) => folder !== '' && isInsideOrEqual(path, folder));

export interface VisualWorkload {
    /** PDFs that would be read, and the most pages of them. */
    pdfs: number;
    pages: number;
    /** PDFs that are left out, and the folders kept out of search that leave them out. */
    keptOut: number;
    folders: string[];
}

export function visualWorkload(plugin: AIOrganiserPlugin): VisualWorkload {
    const folders = searchExcludedFolders(plugin.settings).filter(Boolean);
    const read = new Set<string>();
    const out = new Set<string>();
    const used = new Set<string>();
    for (const note of plugin.app.vault.getMarkdownFiles().filter(notPeopleFile)) {
        for (const pdf of embeddedPdfPaths(plugin.app, note.path)) {
            const by = folders.find((f) => isInsideOrEqual(note.path, f) || isInsideOrEqual(pdf, f));
            if (by) { out.add(pdf); used.add(by); } else read.add(pdf);
        }
    }
    for (const pdf of read) out.delete(pdf);
    return { pdfs: read.size, pages: read.size * plugin.settings.maxVisualPagesPerAttachment, keptOut: out.size, folders: out.size ? [...used] : [] };
}

/** Make this company the choice, in the setting that the AI page also reads, so that it is seen and can be changed back. */
export async function chooseVisualCompany(plugin: AIOrganiserPlugin, company: VisualCompany): Promise<void> {
    const { settings } = plugin;
    const before = settings.azureCapabilities?.['visual-embeddings'];
    settings.azureCapabilities = { ...settings.azureCapabilities, 'visual-embeddings': { ...before, mode: company === 'azure' ? 'azure' : 'byo' } };
    settings.visualSearchDeclined = '';
    await plugin.saveSettings();
}

/** A key entered in the picture search panel is the choice for Cohere, unless an Azure name is set: then Azure stays. */
export async function chooseCohereForNewKey(plugin: AIOrganiserPlugin): Promise<void> {
    plugin.settings.visualSearchDeclined = '';
    const choice = capabilityChoice(plugin, 'visual-embeddings');
    const azureNamed = !!plugin.settings.azureCapabilities?.['visual-embeddings']?.deployment?.trim();
    if (isAzureMode(plugin.settings) && choice.mode !== 'byo' && !azureNamed) await chooseVisualCompany(plugin, 'cohere');
    else await plugin.saveSettings();
}

/** A real test with a small picture of our own, kept like every other test. Never rejects. */
export async function testPagePictures(plugin: AIOrganiserPlugin): Promise<void> {
    try {
        const ask = await askOf(plugin, 'page-pictures');
        if (!ask) return;
        const told = await askNow(ask, new AbortController().signal);
        if (told === 'stopped') return;
        await (isUnclear(told) ? plugin.aiHeard.noteUnclear(ask.use, told) : plugin.aiHeard.note(ask.use, told, true));
        if (!told) await ask.keep?.();
    } catch {
        logger.warn('Search', 'The test of picture search could not be made'); // no error text: it could hold a key
    }
}

/**
 * Read what is there, once Obsidian knows the files and their links: at once if the layout is ready, and once more
 * when the links are next resolved, because at a start of Obsidian they may not be.
 */
export function backfillWhenLinked(app: App, service: Pick<VisualIndexService, 'backfillVault'>,
    register: (ref: EventRef) => void, live: () => boolean): void {
    const read = (): void => { if (live()) void service.backfillVault(); };
    app.workspace.onLayoutReady(read);
    const ref: EventRef = app.metadataCache.on('resolved', () => {
        app.metadataCache.offref(ref);
        read();
    });
    register(ref);
}

const asking = new WeakSet<AIOrganiserPlugin>();

/** Say what would go where, and start only on Start. `again`: ask also after an earlier "Not now". */
export async function offerVisualStart(plugin: AIOrganiserPlugin, again = false): Promise<void> {
    if (asking.has(plugin) || !isFeatureEnabled(plugin.settings, 'semantic-search')) return;
    asking.add(plugin);
    try {
        const found = await selectVisualBackend(plugin);
        if (found.kind !== 'ready') return;
        const company = companyOf(found.cfg);
        // A yes given before is not asked again; pressing Start still turns the reading on.
        const already = hasVisualConsent(plugin.settings, found.cfg);
        if (!again && (already || plugin.settings.visualSearchDeclined === company)) return;
        const t = plugin.t.settings.visualSearch;
        const name = company === 'azure' ? 'Azure' : 'Cohere';
        const work = visualWorkload(plugin);
        const body = [
            t.startBody.replace('{pdfs}', String(work.pdfs)).replace('{pages}', String(work.pages)).replace(/\{company\}/g, name),
            work.keptOut ? t.keptOut.replace('{pdfs}', String(work.keptOut)).replace('{folders}', work.folders.join(', ')) : '',
        ].filter(Boolean).join(' ');
        const answer = already ? 'yes' : await answerWithModal(plugin, t.startTitle.replace('{company}', name), body, { confirm: t.startButton, cancel: t.notNowButton });
        // A window that closed by itself (Obsidian closing) is no answer: ask again next time.
        if (answer === 'closed') return;
        if (answer === 'no') {
            plugin.settings.visualSearchDeclined = company;
            await plugin.saveSettings();
            return;
        }
        plugin.settings.visualSearchConsent = company;
        plugin.settings.visualSearchDeclined = '';
        plugin.settings.visualSearchPaused = false;
        await plugin.saveSettings();
        if (isFeatureEnabled(plugin.settings, 'visual-search')) await plugin.restartVisualLane();
        else await plugin.applyFeatureFlags(resolveEnable(plugin.settings.featureFlags, 'visual-search').flags);
        new Notice(t.started);
        await plugin.settingTab?.render();
    } finally {
        asking.delete(plugin);
    }
}
