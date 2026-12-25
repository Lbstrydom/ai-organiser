/**
 * The rarely used rows of each settings section, by their names in the language file: after a section is drawn they move behind "More options".
 * A row that is not named here stays in view, so a new one is never hidden by accident. `tests/settingsPages.test.ts` fails when a name is not drawn.
 */
import type { Translations } from '../../i18n/types';

type Names = (t: Translations) => readonly string[];

export const RARE_ROWS: Readonly<Record<string, Names>> = {
    'summarization': (t) => { const a = t.settings.summarization; return [a.enableCompanion, a.editPersonas, a.includeMetadata, a.multiSourceOversizedBehavior, a.saveTranscripts, a.transcriptFolder, a.timeout]; },
    'tagging': (t) => { const a = t.settings.tagging; return [a.autoEnsureNoteStructure.name, a.enableGuardrail, a.autoAddNovel, a.excludedFiles]; },
    'sub-digitisation': (t) => { const a = t.settings.digitisation; return [a.offerCompression, a.threshold]; },
    'sub-sketch': (t) => { const a = t.settings.sketch; return [a.outputFolder]; },
    'sub-bases': (t) => { const a = t.settings.bases; return [a.autoDetectContentType, a.aiStatusProperty, a.moveMarksAction, a.migrateAction]; },
    'sub-audio': (t) => { const a = t.recording; return [a.settingsEmbed, a.settingsQuality]; },
    'meeting-minutes': (t) => { const a = t.settings.minutes; return [a.outputFolder, a.defaultTimezone, a.gtdOverlay, a.oversizedBehavior]; },
    'sub-plaud-import': (t) => { const a = t.plaudImport; return [a.folderName]; },
    'sub-semantic-search': (t) => { const a = t.settings.semanticSearch; return [a.indexAttachmentText.name, a.useSharedExcludedFolders.name, a.chatExportFolder, a.ragContextChunks.name, a.relatedNotesCount.name]; },
    'sub-visual-search': (t) => { const a = t.settings.visualSearch; return [a.maxPagesLabel]; },
    'ai-chat': (t) => { const a = t.settings.aichat; return [a.chatRootFolderTitle, a.chatRetentionTitle]; },
    'sub-research': (t) => { const a = t.settings.research; return [a.claudeMaxSearches, a.preferredSites, a.excludedSites, a.outputFolder, a.webUnlockerKey, a.scrapingBrowserUrl, a.citationStyle, a.vaultPrecheck, a.perspectives, a.perspectivePreset, a.perspectiveCustom, a.zotero, a.zoteroCollection]; },
    'sub-newsletter': (t) => { const a = t.settings.newsletter; return [a.fetchLimit, a.outputFolder, a.homeRegion, a.storyMemory, a.readMode, a.forgetRead, a.markCaughtUp, a.briefCutoffHour, a.briefCutoffMinute, a.autoTag, a.resetHistory]; },
    'sub-kindle': (t) => { const a = t.settings.kindle; return [a.amazonEmail, a.amazonPassword, a.outputFolder, a.highlightStyle, a.groupByColor, a.includeCoverImage, a.autoTag]; },
    'sub-audio-narration': (t) => { const a = t.settings.audioNarration; return [a.outputFolder, a.embedInNote, a.modes.codeBlockLabel, a.modes.tableLabel, a.modes.imageLabel, a.defaultPlaybackSpeed, a.enhancement.label]; },
    'sub-pres-models': (t) => { const a = t.settings.aichat, b = t.presentationModels; return [a.presentationOutputFolderTitle, a.groundWebSearchTitle, b.modelsHeading, b.generatorName, b.criticName, b.designerName, b.frameworkName, b.slideChecksName, b.frameworkHeading]; },
    'sub-export': (t) => { const a = t.settings.export; return [a.outputFolder, a.fontFace, a.fontSize]; },
    'sub-brand': (t) => { const a = t.settings.brand; return [a.folderPathTitle, a.minFontBodyTitle, a.minFontCaptionTitle, a.minFontTableTitle, a.resolvedFontTitle]; },
    'sub-canvas': (t) => { const a = t.canvas; return [a.outputFolder, a.enableEdgeLabels, a.useLLMClustering]; },
    'sub-mermaid': (t) => { const a = t.modals.mermaidChat; return [a.includeNoteContext, a.includeBacklinks, a.includeRAG, a.ragChunks, a.exportTheme, a.stalenessNoticeSetting, a.stalenessGutter, a.generateAltText]; },
    'sub-agent-index': (t) => { const a = t.agentIndex; return [a.autoRebuildName]; },
    'sub-agent-connectors': (t) => { const a = t.agentConnectors; return [a.folderName]; },
    'sub-ai-workspaces': (t) => { const a = t.aiWorkspaces; return [a.packFolderName]; },
    'sub-notebooklm': (t) => { const a = t.settings.notebookLM; return [a.selectionTag, a.exportFolder, a.exportFormat, a.includeFrontmatter, a.includeTitle, a.postExport]; },
};

const isHeading = (el: Element): boolean => /^H[1-6]$/.test(el.tagName);
const isRow = (el: Element): boolean => el.classList.contains('setting-item');

/**
 * Move the rare rows of a drawn section into one closed fold at its end, in their order. What stands directly under a row (its status line) goes with it,
 * and so does a heading that keeps no row. Returns the fold.
 */
export function foldRareRows(el: HTMLElement, t: Translations, sectionId: string): HTMLDetailsElement | null {
    const rare = new Set(RARE_ROWS[sectionId]?.(t) ?? []);
    const isRare = (row: Element): boolean => {
        const name = row.querySelector('.setting-item-name');
        // A name can carry a mark behind it ("no key set").
        return rare.has(name?.textContent ?? '') || rare.has(name?.firstChild?.textContent ?? '');
    };
    const parts: Element[][] = [[]];
    for (const child of Array.from(el.children)) {
        if (isHeading(child)) parts.push([]);
        parts[parts.length - 1].push(child);
    }
    const move: Element[] = [];
    for (const part of parts) {
        const rows = part.filter(isRow);
        if (rows.length === 0) continue;
        if (rows.every(isRare) && isHeading(part[0])) { move.push(...part); continue; }
        let along = false;
        for (const child of part) {
            if (isRow(child)) along = isRare(child);
            if (along) move.push(child);
        }
    }
    const count = move.filter(isRow).length;
    if (count === 0) return null;
    const fold = el.createEl('details', { cls: 'ai-organiser-more-options' });
    fold.createEl('summary', { text: t.settingsPages.more.replace('{n}', String(count)) });
    fold.append(...move);
    return fold;
}
