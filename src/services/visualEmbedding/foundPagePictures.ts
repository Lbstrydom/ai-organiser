/**
 * The pictures of the PDF pages an answer found, for the AI that answers. Only when the person said yes, the main AI
 * reads pictures and the page is not kept out; otherwise the page goes as its text, which is already in the prompt.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { ContentPart } from '../adapters/types';
import type { RagContextItem } from '../ragContextMerger';
import { buildRagParts } from '../ragPayloadBuilder';
import { isMultimodalService, pluginContext } from '../llmFacade';
import { isKeptOutOfSearch } from './visualStart';
import { err, type Result } from '../../core/result';
import type { PdfPageRef } from './types';

export interface FoundPagePictures {
    /** Caption and picture, page by page. */
    pictures: ContentPart[];
    /** Pages with a drawing were found, the AI could look at them, and the person has not said yes. */
    heldBack: boolean;
}

export async function foundPagePictures(plugin: AIOrganiserPlugin, items: RagContextItem[] | undefined): Promise<FoundPagePictures> {
    const none: FoundPagePictures = { pictures: [], heldBack: false };
    // Only pages with a drawing are in the picture index, so every found page has one.
    const pages = (items ?? []).filter((item) => item.kind === 'attachment-page'
        && !isKeptOutOfSearch(plugin.settings, item.filePath) && !isKeptOutOfSearch(plugin.settings, item.sourceAttachment.path));
    if (pages.length === 0) return none;
    const service = pluginContext(plugin).llmService;
    if (plugin.settings.serviceType !== 'cloud' || !isMultimodalService(service) || service.getMultimodalCapability() === 'text-only') return none;
    if (!plugin.settings.allowVisualSynthesisImages) return { pictures: [], heldBack: true };

    const renderPage = async (ref: PdfPageRef): Promise<Result<string>> => {
        const file = plugin.app.vault.getAbstractFileByPath(ref.pdfPath);
        if (!plugin.visualPool || isKeptOutOfSearch(plugin.settings, ref.pdfPath) || !(file instanceof TFile)) return err('pdf-not-available');
        const lease = await plugin.visualPool.lease(file);
        if (!lease.ok) return err(lease.error);
        try {
            return await lease.value.handle.renderPageImage(ref.page);
        } finally {
            lease.value.release();
        }
    };
    const { parts } = await buildRagParts(pages, {
        allowVisualSynthesisImages: true,
        allowVisualPageTextInRag: true,
        modelCapability: service.getMultimodalCapability(),
    }, { renderPage });
    // A page that went as text is in the prompt already: keep the pictures and their captions.
    const pictures = parts.filter((part, i) => part.type === 'image' || parts[i + 1]?.type === 'image');
    return { pictures, heldBack: false };
}
