/**
 * Frontmatter Utilities
 * Handles reading and writing AI Organiser metadata in note frontmatter
 */

import { App, TFile } from 'obsidian';
import { AIO_META, SUMMARY_HOOK_MAX_LENGTH, ContentType, StatusValue, SourceType } from '../core/constants';
import { logger } from './logger';
import { assertWritableActive } from '../core/protectedPaths';

/**
 * AI Organiser metadata structure
 */
export interface AIOMetadata {
    [AIO_META.SUMMARY]?: string;
    [AIO_META.STATUS]?: StatusValue;
    /** The same mark, kept here instead of `status` once the user opts in (`aiStatusProperty`) */
    'aio-status'?: StatusValue;
    [AIO_META.TYPE]?: ContentType;
    [AIO_META.PROCESSED]?: string;
    [AIO_META.MODEL]?: string;
    [AIO_META.SOURCE]?: SourceType;
    [AIO_META.SOURCE_URL]?: string;
    [AIO_META.WORD_COUNT]?: number;
    [AIO_META.LANGUAGE]?: string;
    [AIO_META.PERSONA]?: string;
}

/**
 * Update AI Organiser metadata in a note's frontmatter
 * Uses Obsidian's processFrontMatter API to properly sync with editor state
 * This prevents race conditions where manual vault.read() might miss unsaved editor changes
 */
export async function updateAIOMetadata(
    app: App,
    file: TFile,
    metadata: Partial<AIOMetadata>
): Promise<boolean> {
    // Protected folders: never write metadata into a protected note (counted as "not updated").
    if (!assertWritableActive('modify', file.path).ok) return false;
    try {
        // An open note can hold an unsaved change (a summary just inserted). Written under it, Obsidian
        // reports that the note was "modified externally", so the editor's text is saved first.
        await saveOpenViews(app, file);
        // Use Obsidian's processFrontMatter API which properly syncs with editor
        // This avoids race conditions with vault.read() missing unsaved editor changes
        await app.fileManager.processFrontMatter(file, (frontmatter) => {
            // Decide again at the mutation, against the file's current path (it may have moved meanwhile).
            if (!assertWritableActive('modify', file.path).ok) throw new Error('protected-path');
            // Merge new AIO metadata with existing frontmatter
            for (const [key, value] of Object.entries(metadata)) {
                if (value !== undefined && value !== null) {
                    frontmatter[key] = value;
                }
            }
        });
        await untilViewsShow(app, file);
        return true;
    } catch (error) {
        logger.error('Core', 'Error updating AIO metadata', error);
        return false;
    }
}

async function saveOpenViews(app: App, file: TFile): Promise<void> {
    for (const leaf of app.workspace?.getLeavesOfType?.('markdown') ?? []) {
        const view = leaf.view as unknown as { file?: TFile | null; save?: () => Promise<void> };
        if (view.file === file && view.save) await view.save();
    }
}

/** An edit made while an open view has not yet read what was written counts as an outside change; waits about a second at most. */
async function untilViewsShow(app: App, file: TFile): Promise<void> {
    for (const leaf of app.workspace?.getLeavesOfType?.('markdown') ?? []) {
        const view = leaf.view as unknown as { file?: TFile | null; getViewData?: () => string };
        if (view.file !== file || !view.getViewData) continue;
        for (let i = 0; i < 50 && view.getViewData() !== await app.vault.read(file); i++) {
            await new Promise((resolve) => window.setTimeout(resolve, 20));
        }
    }
}

/**
 * Read AI Organiser metadata from a note's frontmatter
 */
export function getAIOMetadata(app: App, file: TFile): AIOMetadata | null {
    const cache = app.metadataCache.getFileCache(file);
    const frontmatter = cache?.frontmatter;
    
    if (!frontmatter) {
        return null;
    }
    
    const metadata: AIOMetadata = {};
    
    // Extract all AIO properties
    for (const value of Object.values(AIO_META)) {
        const propName = value;
        if (propName in frontmatter) {
            (metadata as Record<string, unknown>)[propName] = frontmatter[propName];
        }
    }
    
    return Object.keys(metadata).length > 0 ? metadata : null;
}

/**
 * Create a 280-character summary hook from full summary
 * Truncates at sentence boundary when possible
 */
export function createSummaryHook(fullSummary: string): string {
    if (!fullSummary || fullSummary.length === 0) {
        return '';
    }

    // Remove common LLM preamble patterns first
    let cleaned = fullSummary
        // Remove "Here's your..." style preambles
        .replace(/^Here['']s (your|the|a).*?:\s*/i, '')
        .replace(/^Below is.*?:\s*/i, '')
        .replace(/^This is.*?:\s*/i, '')
        // Remove "Executive Summary" style headers at start
        .replace(/^["']?.*Executive Summary.*?["']?\s*:?\s*/i, '')
        .replace(/^["']?.*Summary.*?["']?\s+of\s+(the\s+)?(provided\s+)?content.*?:\s*/i, '')
        // Remove bullet markers at start
        .replace(/^\*\s*/, '')
        .replace(/^-\s*/, '')
        // Remove section number markers at start
        .replace(/^(\d+\.\s*)?(#{1,6}\s*)?(The\s+)?/i, '');

    // Remove markdown formatting for cleaner preview
    cleaned = cleaned
        .replace(/#{1,6}\s/g, '') // Remove headers
        .replace(/\*\*([^*]+)\*\*/g, '$1') // Remove bold
        .replace(/\*([^*]+)\*/g, '$1') // Remove italic
        .replace(/`([^`]+)`/g, '$1') // Remove inline code
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // Convert links to text
        .replace(/\n+/g, ' ') // Replace newlines with spaces
        .replace(/\s+/g, ' ') // Collapse multiple spaces
        .trim();
    
    if (cleaned.length <= SUMMARY_HOOK_MAX_LENGTH) {
        return cleaned;
    }
    
    // Try to truncate at sentence boundary
    const maxLength = SUMMARY_HOOK_MAX_LENGTH - 3; // Reserve space for '...'
    const sentences = cleaned.match(/[^.!?]+[.!?]+/g) || [];
    
    let hook = '';
    for (const sentence of sentences) {
        if ((hook + sentence).length <= maxLength) {
            hook += sentence;
        } else {
            break;
        }
    }
    
    // If no complete sentence fits, truncate at word boundary
    if (hook.length === 0) {
        const words = cleaned.substring(0, maxLength).split(' ');
        words.pop(); // Remove last partial word
        hook = words.join(' ');
    }
    
    return hook.trim() + '...';
}

/**
 * Check if a note has been processed by AI Organiser
 */
export function isAIOProcessed(app: App, file: TFile): boolean {
    const metadata = getAIOMetadata(app, file);
    return metadata !== null && metadata[AIO_META.STATUS] === 'processed';
}

/**
 * Get all notes with a specific status
 */
export function getNotesWithStatus(
    app: App,
    status: StatusValue,
    folder?: string
): TFile[] {
    const files = app.vault.getMarkdownFiles();
    
    return files.filter(file => {
        // Filter by folder if specified
        if (folder && !file.path.startsWith(folder)) {
            return false;
        }
        
        const metadata = getAIOMetadata(app, file);
        return metadata && metadata[AIO_META.STATUS] === status;
    });
}

/**
 * Count words in text content
 */
export function countWords(text: string): number {
    if (!text || text.trim().length === 0) {
        return 0;
    }
    
    // Remove frontmatter
    const withoutFrontmatter = text.replace(/^---[\s\S]*?---\n?/, '');
    
    // Remove code blocks
    const withoutCode = withoutFrontmatter.replace(/```[\s\S]*?```/g, '');
    
    // Count words
    const words = withoutCode.trim().split(/\s+/);
    return words.filter(w => w.length > 0).length;
}

/**
 * Detect language from text content (simple heuristic)
 */
export function detectLanguage(text: string): string {
    if (!text || text.length < 50) {
        return 'unknown';
    }
    
    // Very basic detection - count character ranges
    const cjkRegex = /[\u4e00-\u9fff\u3040-\u309f\u30a0-\u30ff]/g;
    const cjkMatches = text.match(cjkRegex);
    const cjkRatio = cjkMatches ? cjkMatches.length / text.length : 0;
    
    if (cjkRatio > 0.3) {
        return 'zh'; // Likely Chinese/Japanese
    }
    
    // Default to English for Latin script
    return 'en';
}
