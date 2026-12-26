/** Reads what stands behind the links and files of kept things, one after the other, and says per link when that did not work. */
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { FIXED } from '../../core/fixedValues';
import { err, ok, type Result } from '../../core/result';
import { detectLink, type DetectedContent } from '../../utils/embeddedContentDetector';
import type { KeptEntry } from '../../utils/keptSection';
import { sourcesOfEntry, type SourceReference } from '../../utils/noteStructure';
import { logger } from '../../utils/logger';
import { getAudioTranscriptionApiKey, getYouTubeGeminiApiKey } from '../apiKeyHelpers';
import { ContentExtractionService } from '../contentExtractionService';
import { getServiceType, pluginContext } from '../llmFacade';
import { getPdfProviderConfig } from '../pdfTranslationService';
import { ensurePrivacyConsent } from '../privacyNotice';
import type { ReadKept, UnreadReason } from './workInText';

type Got = { readonly text: string; readonly partly: boolean } | null;
interface Target { readonly source: SourceReference; readonly item: DetectedContent }

/** The links to read of one thing: its sources, and notes only when it is nothing but links. A note that is named in passing is not sent. */
function targetsOf(plugin: AIOrganiserPlugin, entry: KeptEntry, file: TFile): Target[] {
    const sources = sourcesOfEntry(entry);
    const targets: Target[] = sources.map((source) => ({ source, item: detectLink(plugin.app, source.link, source.title, file) }));
    if (wordsOf(entry)) return targets;
    const seen = new Set(sources.map((s) => s.link.toLowerCase()));
    for (const m of entry.text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
        const link = m[1].split('|')[0].split('#')[0].trim();
        if (link && !seen.has(link.toLowerCase())) { seen.add(link.toLowerCase()); targets.push({ source: { type: 'note', title: link.split('/').pop() ?? link, link, isInternal: true }, item: detectLink(plugin.app, link, link, file) }); }
    }
    return targets;
}

/** The words of a thing besides its links. */
const wordsOf = (entry: KeptEntry): string => entry.text
    .replace(/!?\[\[[^\]\n]*\]\]/g, '').replace(/!?\[[^\]\n]*\]\(<?https?:\/\/[^\s>]+>?\)+/g, '').replace(/https?:\/\/\S+/g, '').replace(/[\s\-*+.,;:>|]+/g, '');

function reasonOf({ type, isExternal, resolvedFile }: DetectedContent): UnreadReason {
    if (type === 'image') return 'picture';
    if (type === 'youtube') return 'video';
    if (isExternal) return 'page';
    if (!resolvedFile) return 'missing';
    return 'file';
}

/** A key that cannot be reached is like no key: the captions, the words in the document or the reason do, and the rest is read. */
const orNone = async <T>(key: Promise<T | null>): Promise<T | null> => {
    try { return await key; } catch (e) { logger.warn('KeptForLater', 'A key could not be read', e); return null; }
};

type OnProgress = (name: string, current: number, total: number) => void;

/** Read every link of these things. `cancelled` when the person stopped it or said no to sending; any other error is a text for the person. */
export async function readKept(plugin: AIOrganiserPlugin, entries: readonly KeptEntry[], file: TFile, onProgress: OnProgress, signal?: AbortSignal): Promise<Result<ReadKept[]>> {
    try {
        return await readAll(plugin, entries, file, onProgress, signal);
    } catch (e) {
        logger.error('KeptForLater', 'Reading stopped', e);
        return err(plugin.t.modals.workIn.nothingRead);
    }
}

async function readAll(plugin: AIOrganiserPlugin, entries: readonly KeptEntry[], file: TFile, onProgress: OnProgress, signal?: AbortSignal): Promise<Result<ReadKept[]>> {
    const targets = entries.map((e) => targetsOf(plugin, e, file));
    const has = (type: DetectedContent['type']): boolean => targets.some((of) => of.some((t) => t.item.type === type));
    const [videoKey, audio, pdf] = [has('youtube') ? await orNone(getYouTubeGeminiApiKey(plugin)) : null, has('audio') ? await orNone(getAudioTranscriptionApiKey(plugin)) : null, has('pdf') ? await orNone(getPdfProviderConfig(plugin)) : null];
    const { provider } = getServiceType(pluginContext(plugin));
    for (const company of new Set([...(provider === 'local' ? [] : [provider]), ...(videoKey ? ['gemini'] : []), ...(audio ? [audio.provider] : []), ...(pdf ? [pdf.provider] : [])])) {
        if (!await ensurePrivacyConsent(plugin, company)) return err('cancelled');
    }
    const video = videoKey ? { apiKey: videoKey, model: FIXED.youtubeModel, timeoutMs: plugin.settings.summarizeTimeoutSeconds * 1000 } : undefined;
    const reader = new ContentExtractionService(plugin.app, plugin.pdfService, plugin.documentExtractionService, video);
    reader.setAudioTranscriptionConfig(audio ? { provider: audio.provider, apiKey: audio.key, azureEndpoint: audio.azureEndpoint } : undefined);
    reader.setPdfExtractionConfig(pdf ? {
        provider: pdf.provider, apiKey: pdf.apiKey, model: pdf.model, endpoint: pdf.endpoint, capabilityModel: pdf.capabilityModel, azureClaudeAuthHeader: pdf.azureClaudeAuthHeader,
        language: plugin.settings.summaryLanguage !== 'auto' ? plugin.settings.summaryLanguage : undefined,
    } : undefined);

    const total = targets.reduce((n, of) => n + of.length, 0);
    let current = 0;
    /** What was read already, for a link that stands in more than one thing. */
    const known = new Map<string, Promise<Got>>();
    const textBehind = async (item: DetectedContent): Promise<Got> => {
        try {
            const { items: [got] } = await reader.extractContent([item], undefined, !pdf);
            if (got?.success && got.content.trim() && !got.base64) return { text: got.content.trim(), partly: got.truncated === true };
            logger.warn('KeptForLater', `Could not read ${item.type}`, got?.error);
        } catch (e) {
            logger.warn('KeptForLater', `Could not read ${item.type}`, e);
        }
        return null;
    };
    const out: ReadKept[] = [];
    for (const [i, entry] of entries.entries()) {
        let partly = false;
        const parts: string[] = [], read: SourceReference[] = [], unread: { name: string; reason: UnreadReason }[] = [];
        for (const { source, item } of targets[i]) {
            if (signal?.aborted) return err('cancelled');
            onProgress(item.displayName, ++current, total);
            if (item.type === 'image' || (item.type === 'audio' && !audio)) {
                unread.push({ name: item.displayName, reason: item.type === 'image' ? 'picture' : 'audio-key' });
                continue;
            }
            const got = await (known.get(item.url) ?? known.set(item.url, textBehind(item)).get(item.url)!);
            if (got === null) { unread.push({ name: item.displayName, reason: reasonOf(item) }); continue; }
            parts.push(`Text of ${item.displayName}:\n${got.text}`);
            partly ||= got.partly;
            read.push(source);
        }
        const own = wordsOf(entry) ? entry.text : targets[i].length ? '' : entry.title ?? entry.text;
        out.push({ entry, text: [own, ...parts].filter(Boolean).join('\n\n'), read, unread, partly });
    }
    return signal?.aborted ? err('cancelled') : ok(out);
}
