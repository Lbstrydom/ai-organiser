import { normaliseFrontmatterTags } from './tagFrontmatter';
import { TFile, Notice, App, TFolder, TAbstractFile } from 'obsidian';
import { ConfirmationModal } from '../ui/modals/ConfirmationModal';
import { TAG_RANGE, TAG_PREDEFINED_RANGE, TAG_GENERATE_RANGE } from './constants';
import { logger } from './logger';
import { activeProtection, assertWritableActive } from '../core/protectedPaths';
import { writeNote } from '../services/noteEdit/noteWritePort';
import { ok, err } from '../core/result';
import { propertiesWithout, removePropertyChecked, replacePropertyChecked, splitFrontmatter } from './frontmatterBlock';
import { FAILSAFE_SCHEMA, load } from 'js-yaml';
import { frontmatterText, readFrontmatterRecord, yamlScalar } from './frontmatterKeys';
import { notPeopleFile } from '../core/peopleFiles';

// Re-export constants for backward compatibility
export { TAG_RANGE, TAG_PREDEFINED_RANGE, TAG_GENERATE_RANGE };

// Global debug mode flag (set by plugin) — currently a no-op, retained for API compatibility
export function setGlobalDebugMode(_enabled: boolean): void {
    // no-op
}

function debugLog(message: string, data?: unknown): void {
    logger.debug('Tags', message, data);
}

/**
 * Custom error type for tag-related operations
 */
const UNREADABLE = 'tags-properties-unreadable';

/**
 * The tags the note holds, as the person wrote them: read with a schema that keeps every scalar as text, so `007`, `1.10`, `2026-12-25` and `true`
 * stay what was typed (the default reader turns them into numbers, dates or booleans); an unquoted null and empty items are left out. One text
 * value (`tags: a, b`) is one tag, as before. Null when the block cannot be read.
 */
function existingTagsOfText(text: string): string[] | null {
    if (splitFrontmatter(text) === null) return [];
    let rec: unknown;
    try { rec = load(frontmatterText(text), { schema: FAILSAFE_SCHEMA }); } catch { return null; }
    if (rec === null || rec === undefined || rec === '') return [];
    if (typeof rec !== 'object' || Array.isArray(rec)) return null;
    const value = (rec as Record<string, unknown>).tags;
    const items = Array.isArray(value) ? value : value === undefined ? [] : [value];
    // An unquoted null (`~`, `null`, an empty item) means "no tag": the default reader says so at the same place, a quoted "null" it reads as text.
    const typedValue = readFrontmatterRecord(text)?.tags;
    const typedItems: unknown[] = Array.isArray(typedValue) ? typedValue : typedValue === undefined ? [] : [typedValue];
    return items
        .filter((t, i) => typeof t === 'string' && typedItems[i] !== null)
        .map(t => (t as string).trim())
        .filter(t => t !== '');
}

/** What the person sees when a tag write is refused: the reason and what to do. */
function failedTags(code: string, verb: string): { success: false; message: string } {
    const message = code === UNREADABLE || code === 'frontmatter-write-unsafe'
        ? "This note's properties could not be read safely (a value with a colon in it needs quotes, for example), so its tags were not changed. Fix the properties, then try again."
        : `${verb} failed (${code}). Try again.`;
    return { success: false, message };
}

export class TagError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'TagError';
    }
}

/**
 * Represents the result of a tag operation
 */
export interface TagOperationResult {
    /** Whether the operation was successful */
    success: boolean;
    /** Message describing the result */
    message: string;
    /** Array of affected tags */
    tags?: string[];
    /** Suggested title from AI */
    suggestedTitle?: string;
    /** Suggested folder from AI */
    suggestedFolder?: string;
    /** True when the note was skipped because it sits in a protected folder */
    protected?: boolean;
}

/** Result for a note the plugin must not touch (protected folder). Counted as skipped, not failed. */
function protectedSkip(): TagOperationResult {
    return { success: true, message: 'Skipped: note is in a protected folder', tags: [], protected: true };
}

export class TagUtils {
    /**
     * Gets existing tags from frontmatter
     * @param frontmatter - The frontmatter object from Obsidian's metadata cache
     * @returns Array of valid tags
     */
    static getExistingTags(frontmatter: { tags?: string | string[] | null } | null): string[] {
        if (!frontmatter) return [];
        if (!('tags' in frontmatter) || frontmatter.tags === null || frontmatter.tags === undefined) return [];

        try {
            const tags = Array.isArray(frontmatter.tags) ? 
                frontmatter.tags : 
                typeof frontmatter.tags === 'string' || typeof frontmatter.tags === 'number' ? 
                    [frontmatter.tags] : 
                    [];

            return tags.filter(tag => tag !== null && tag !== undefined)
                .map(tag => String(tag)); // Convert all tags to strings
        } catch {
            return [];
        }
    }

    /**
     * Merges two arrays of tags, removing duplicates.
     * Priority tags appear first (preserving their order), then supplementary tags
     * that are not already present. Deduplication is case-insensitive.
     * @param priorityTags - Tags that take ordering priority (e.g. new LLM tags with [theme, discipline, ...topics])
     * @param supplementaryTags - Additional tags appended after priority tags (e.g. existing tags)
     * @returns Array of unique tags with priority tags first
     */
    static mergeTags(priorityTags: string[], supplementaryTags: string[]): string[] {
        const seen = new Set<string>();
        const result: string[] = [];
        for (const tag of priorityTags.map(String)) {
            const key = tag.toLowerCase();
            if (!seen.has(key)) { seen.add(key); result.push(tag); }
        }
        for (const tag of supplementaryTags.map(String)) {
            const key = tag.toLowerCase();
            if (!seen.has(key)) { seen.add(key); result.push(tag); }
        }
        return result;
    }

    /**
     * Formats a tag to ensure consistent formatting
     * @param tag - Tag to format
     * @returns Properly formatted tag
     */
    static formatTag(tag: unknown): string {
        // Handle non-string tags by converting to string
        if (tag === null || tag === undefined) {
            return '';
        }
        
        const tagStr = typeof tag === 'string' ? tag : typeof tag === 'number' ? String(tag) : '';
        
        // Remove leading # if present
        let formatted = tagStr.trim();
        if (formatted.startsWith('#')) {
            formatted = formatted.substring(1);
        }
        
        // Replace spaces and special characters with hyphens
        formatted = formatted.replace(/\s+/g, '-'); // First replace spaces with hyphens
        formatted = formatted.replace(/[^\p{L}\p{N}/-]/gu, '-'); // Then replace other special chars
        
        // Collapse multiple consecutive hyphens into a single one
        formatted = formatted.replace(/-{2,}/g, '-');
        
        // Remove hyphens from start and end
        formatted = formatted.replace(/^-+|-+$/g, '');
        
        return formatted.length > 0 ? formatted : '';
    }

    /**
     * Clears all tags from a file's frontmatter using Obsidian API.
     * @param app - Obsidian App instance
     * @param file - File to clear tags from
     * @returns Promise resolving to operation result
     */
    static async clearTags(app: App, file: TFile): Promise<TagOperationResult> {
        if (!assertWritableActive('modify', file.path).ok) return protectedSkip();
        try {
            // Decided on the text as it is at the moment of the write (an open editor's text, not the file's, not the cache's).
            let removed: string[] = [];
            let note: string | null = null;
            const res = await writeNote(app, file, (current) => {
                removed = [];
                note = null;
                if (splitFrontmatter(current) === null) { note = 'Skipped: Note has no frontmatter'; return ok({ content: current }); }
                const rec = readFrontmatterRecord(current);
                if (propertiesWithout(current, 'tags') === null) return err(UNREADABLE);
                if (!rec || !('tags' in rec)) { note = 'No tags to clear'; return ok({ content: current }); }
                removed = existingTagsOfText(current) ?? [];
                const next = removePropertyChecked(current, 'tags');
                return next.ok ? ok({ content: next.value }) : err(next.error);
            }, activeProtection());
            if (!res.ok) return failedTags(res.error, 'Clear');
            if (note !== null) return { success: true, message: note, tags: [] };
            // Allow a short delay for the metadata cache to update
            await new Promise(resolve => window.setTimeout(resolve, 300));
            const removedTags = removed.map((tag: string) => `#${tag}`);
            return {
                success: true,
                message: `Cleared ${removedTags.length} tag${removedTags.length === 1 ? '' : 's'}`,
                tags: removedTags
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            new Notice(`Error clearing tags: ${message}`, 3000);
            return {
                success: false,
                message: `Clear failed: ${message}`
            };
        }
    }

    /**
     * Updates note tags in the frontmatter using Obsidian API
     * @param app - Obsidian App instance
     * @param file - File to update tags for
     * @param newTags - Array of new tags to add
     * @param matchedTags - Array of matched existing tags to add
     * @param silent - Whether to suppress notifications
     * @param replaceTags - Whether to replace existing tags (true) or merge with them (false)
     * @returns Promise resolving to operation result
     */
    static async updateNoteTags(
        app: App,
        file: TFile,
        newTags: string[],
        matchedTags: string[],
        silent: boolean = false,
        replaceTags: boolean = true
    ): Promise<TagOperationResult> {
        if (!assertWritableActive('modify', file.path).ok) return protectedSkip();
        try {
            debugLog(`updateNoteTags called with newTags:`, newTags);
            debugLog(`updateNoteTags called with matchedTags:`, matchedTags);

            if (!Array.isArray(newTags) || !Array.isArray(matchedTags)) {
                throw new TagError('Tags parameter must be an array');
            }

            // Combine and format all tags
            const allTags = [...newTags, ...matchedTags];
            debugLog(`Combined tags before formatting:`, allTags);

            const yamlReadyTags = this.formatTags(allTags);
            debugLog(`YAML-ready tags after formatting:`, yamlReadyTags);

            if (yamlReadyTags.length === 0) {
                if (!silent) { new Notice('No valid tags to add', 3000); }
                return { success: true, message: 'No valid tags to add', tags: [] };
            }

            // Existing tags are read from the text at the moment of the write, and only the `tags` property is rewritten.
            let finalTags: string[] = yamlReadyTags;
            let upToDate = false;
            const res = await writeNote(app, file, (current) => {
                finalTags = [...yamlReadyTags];
                upToDate = false;
                const block = splitFrontmatter(current);
                if (block !== null && propertiesWithout(current, 'tags') === null) return err(UNREADABLE);
                if (!replaceTags) {
                    const existing = existingTagsOfText(current) ?? [];
                    if (existing.length > 0) finalTags = this.mergeTags(yamlReadyTags, existing);
                    const have = new Set(existing.map(t => t.toString().trim()));
                    const want = new Set(finalTags.map(t => t.toString().trim()));
                    if (have.size === want.size && [...have].every(t => want.has(t))) { upToDate = true; return ok({ content: current }); }
                }
                const next = replacePropertyChecked(current, 'tags', ['tags:', ...finalTags.map(t => `  - ${yamlScalar(t)}`)]);
                if (!next.ok) return err(next.error);
                const back = existingTagsOfText(next.value);
                if (back === null || back.join('\u0000') !== finalTags.join('\u0000')) return err(UNREADABLE);
                return ok({ content: next.value });
            }, activeProtection());
            if (!res.ok) throw new Error(failedTags(res.error, 'Update').message);
            if (upToDate) {
                const successMessage = `Tags already up to date (${finalTags.length} tag${finalTags.length === 1 ? '' : 's'})`;
                if (!silent) { new Notice(successMessage, 3000); }
                return { success: true, message: successMessage, tags: finalTags.map(tag => `#${tag}`) };
            }
            await new Promise(resolve => window.setTimeout(resolve, 300));

            const successMessage = `${replaceTags ? "Replaced" : "Added"} ${finalTags.length} tag${finalTags.length === 1 ? '' : 's'}`;
            if (!silent) { new Notice(successMessage, 3000); }

            return {
                success: true,
                message: successMessage,
                tags: finalTags.map(tag => `#${tag}`)
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            //console.error('Error in updateNoteTags:', error);
            if (!silent) { new Notice(`Error updating tags: ${message}`, 3000); }
            return {
                success: false,
                message: `Update failed: ${message}`
            };
        }
    }
    
    /**
     * Waits for Obsidian's metadata cache to update for a file
     * @param app - Obsidian App instance
     * @param file - File to wait for
     * @returns Promise that resolves when metadata is updated
     */
    private static async waitForMetadataUpdate(app: App, file: TFile): Promise<void> {
        return new Promise<void>((resolve) => {
            // Set a timeout to resolve anyway after a maximum wait time
            const timeout = window.setTimeout(() => {
                app.metadataCache.off('changed', eventHandler);
                logger.warn('Tags', 'Metadata update timeout, continuing anyway');
                resolve();
            }, 2000);

            // Define event handler with proper type annotation
            const eventHandler = (...args: unknown[]) => {
                try {
                    const changedFile = args[0];
                    if (changedFile instanceof TFile && changedFile.path === file.path) {
                        window.clearTimeout(timeout);
                        app.metadataCache.off('changed', eventHandler);
                        // Add small delay to ensure cache is fully updated
                        window.setTimeout(resolve, 50);
                    }
                } catch (error) {
                    logger.warn('Tags', 'Error in metadata change handler', error);
                    window.clearTimeout(timeout);
                    app.metadataCache.off('changed', eventHandler);
                    // Resolve anyway to prevent hanging
                    resolve();
                }
            };
            
            app.metadataCache.on('changed', eventHandler);
            
            // Trigger the event if possible, but with a try/catch to handle any errors
            try {
                app.metadataCache.trigger('changed', file);
            } catch (error) {
                logger.warn('Tags', 'Error triggering metadata change', error);
                window.setTimeout(resolve, 50);
            }
        });
    }
    
    /**
     * Gets all unique tags from all markdown files in the vault
     * @param app - Obsidian App instance
     * @returns Array of unique tags, sorted alphabetically
     */
    static getAllTagsFromFrontmatter(app: App): string[] {
        const tags = new Set<string>();
        app.vault.getMarkdownFiles().forEach((file) => {
            const cache = app.metadataCache.getFileCache(file);
            if (cache?.frontmatter?.tags) {
                this.getExistingTags(cache.frontmatter).forEach(tag => tags.add(tag));
            }
        });
        return Array.from(tags).sort((a, b) => a.localeCompare(b));
    }

    static getAllTags(app: App): string[] {
        return this.getAllTagsFromFrontmatter(app);
    }
    
    /**
     * Saves all unique tags to a markdown file in the specified directory
     * @param app - Obsidian App instance
     * @param tagDir - Directory to save tags file in (default: 'tags')
     * @throws {TagError} If file operations fail
     */
    static saveAllTags(app: App, tagDir: string = 'tags'): Promise<void> {
        const tags = this.getAllTagsFromFrontmatter(app);
        const formattedTags = tags.map(tag => tag.startsWith('#') ? tag.substring(1) : tag).join('\n');
    
        const vault = app.vault;
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const dateStr = `${year}${month}${day}`;
    
        const folderPath = tagDir;
        const filePath = `${folderPath}/tags_${dateStr}.md`;

        if (!assertWritableActive('create', filePath).ok) {
            new Notice('That folder is protected. Choose another folder for the tags file.', 5000);
            return Promise.resolve();
        }

        // Show confirmation dialog
        const modal = new ConfirmationModal(
            app,
            'Save Tags',
            `Tags will be saved to: ${filePath}\nDo you want to continue?`,
            () => { void (async () => {
                try {
                    // Try to create folder if it doesn't exist (ignore if already exists)
                    const folder = vault.getAbstractFileByPath(folderPath);
                    if (!folder) {
                        try {
                            await vault.createFolder(folderPath);
                        } catch (e) {
                            // Ignore folder exists error
                            if (!(e instanceof Error) || !e.message.includes('already exists')) {
                                throw e;
                            }
                        }
                    }

                    // Create or modify file
                    const file = vault.getAbstractFileByPath(filePath);
                    if (!file) {
                        await vault.create(filePath, formattedTags);
                    } else if (file instanceof TFile) {
                        await vault.modify(file, formattedTags);
                    }

                    new Notice(`Tags saved to ${filePath}`, 3000);
                } catch (error) {
                    const message = error instanceof Error ? error.message : 'Unknown error';
                    new Notice(`Error saving tags: ${message}`, 3000);
                    throw new TagError(`Failed to save tags: ${message}`);
                }
            })(); }
        );

        modal.open();
        return Promise.resolve();
    }

    /**
     * Gets tags from a specified file
     * @param app - Obsidian App instance
     * @param filePath - Path to the tags file
     * @returns Promise resolving to an array of tags, or null if file not found
     */
    static async getTagsFromFile(app: App, filePath: string): Promise<string[] | null> {
        try {
            if (!filePath) {
                return null;
            }
            
            const file = app.vault.getAbstractFileByPath(filePath);
            if (!file || !(file instanceof TFile)) {
                return null;
            }
            
            const content = await app.vault.read(file);
            return content
                .split('\n')
                .map(line => line.trim())
                .filter(Boolean)
                .map(tag => this.formatTag(tag));
        } catch {
            return null;
        }
    }
    
    /**
     * Formats an array of tags, filtering out invalid ones
     * @param tags - Array of tags to format
     * @param keepHashPrefix - Whether to keep # prefix in the returned tags
     * @returns Array of formatted valid tags
     */
    static formatTags(tags: unknown[], keepHashPrefix: boolean = false): string[] {
        if (!Array.isArray(tags)) {
            return [];
        }

        debugLog(`formatTags called with:`, tags);

        const result = tags
            .filter(tag => tag !== null && tag !== undefined)
            .map(tag => {
                try {
                    const formatted = this.formatTag(tag);
                    const tagStr = typeof tag === 'string' ? tag : String(tag as string | number);
                    if (formatted !== tagStr) {
                        debugLog(`formatTag transformed: "${tagStr}" -> "${formatted}"`);
                    }
                    return keepHashPrefix ? `#${formatted}` : formatted;
                } catch {
                    return null;
                }
            })
            .filter((tag): tag is string => tag !== null);

        debugLog(`formatTags result:`, result);
        return result;
    }

    /**
     * Checks if a file should be excluded based on patterns
     * @param file - The file to check
     * @param excludePatterns - Array of exclusion patterns
     * @returns True if the file should be excluded, false otherwise
     */
    static isFileExcluded(file: TAbstractFile, excludePatterns: string[]): boolean {
        if (!excludePatterns || excludePatterns.length === 0) {
            return false;
        }

        const filePath = file.path;
        
        for (const pattern of excludePatterns) {
            try {
                // Simple wildcard pattern matching
                if (this.matchesGlobPattern(filePath, pattern)) {
                    return true;
                }
                
                // Path pattern matching - use startsWith for precise matching
                if (filePath.toLowerCase().startsWith(pattern.toLowerCase())) {
                    return true;
                }
                
                // Regex pattern (enclosed in slashes)
                if (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) {
                    const regexPattern = pattern.slice(1, -1);
                    try {
                        const regex = new RegExp(regexPattern, 'i');
                        if (regex.test(filePath)) {
                            return true;
                        }
                    } catch {
                        // Invalid regex pattern - silently ignore and continue to next pattern
                    }
                }
            } catch {
                // If any pattern fails, continue with other patterns
            }
        }
        
        return false;
    }

    /**
     * Gets all markdown files from a folder recursively, including nested files
     * @param folder - The folder to search in
     * @returns Array of TFile objects that are markdown files
     */
    private static getMarkdownFilesFromFolder(folder: TFolder): TFile[] {
        const markdownFiles: TFile[] = [];
        
        for (const child of folder.children) {
            if (child instanceof TFile && child.extension === 'md' && notPeopleFile(child)) {
                markdownFiles.push(child);
            } else if (child instanceof TFolder) {
                // Recursively get files from subfolders
                markdownFiles.push(...this.getMarkdownFilesFromFolder(child));
            }
        }
        
        return markdownFiles;
    }

    /**
     * Gets non-excluded markdown files from vault or specific folder
     * @param app - Obsidian App instance
     * @param excludePatterns - Array of exclusion patterns
     * @param folder - Optional folder to limit search to (includes nested files)
     * @returns Array of TFile objects that are markdown files and not excluded
     */
    static getNonExcludedMarkdownFiles(
        app: App, 
        excludePatterns: string[] = [], 
        folder?: TFolder
    ): TFile[] {
        let allFiles: TFile[];
        
        if (folder) {
            // Get all markdown files from the specified folder (including nested)
            allFiles = this.getMarkdownFilesFromFolder(folder);
        } else {
            // Get all markdown files from the vault
            allFiles = app.vault.getMarkdownFiles().filter(notPeopleFile);
        }
        
        // Filter out excluded files
        return allFiles.filter(file => !this.isFileExcluded(file, excludePatterns));
    }
    
    /**
     * Simple glob pattern matching implementation
     * Supports * (any characters) and ? (single character)
     * @param str - String to test
     * @param pattern - Glob pattern
     * @returns True if the string matches the pattern
     */
    private static matchesGlobPattern(str: string, pattern: string): boolean {
        // Convert glob pattern to regex
        let regexPattern = pattern
            .replace(/\./g, '\\.') // Escape dots
            .replace(/\*\*/g, '###GLOBSTAR###') // Temporarily replace ** with placeholder
            .replace(/\*/g, '[^/]*') // Replace * with regex that doesn't match path separator
            .replace(/\?/g, '[^/]') // Replace ? with regex for any character except path separator
            .replace(/###GLOBSTAR###/g, '.*'); // Replace placeholder with regex for any characters
        
        // If pattern doesn't start with *, add ^ to match start of string
        if (!pattern.startsWith('*')) {
            regexPattern = '^' + regexPattern;
        }
        
        // If pattern doesn't end with *, add $ to match end of string
        if (!pattern.endsWith('*')) {
            regexPattern = regexPattern + '$';
        }
        
        try {
            const regex = new RegExp(regexPattern, 'i');
            return regex.test(str);
        } catch {
            return false;
        }
    }
}

/**
 * Extract all tags from an Obsidian CachedMetadata object.
 * Handles both inline tags (cache.tags) and frontmatter tags.
 * Returns raw tag strings (may include # prefix depending on source).
 */
export function extractTagsFromCache(cache: { tags?: Array<{ tag: string }>; frontmatter?: { tags?: string | string[] } } | null): string[] {
    if (!cache) return [];

    if (Array.isArray(cache.tags)) {
        return cache.tags.map(entry => entry.tag || (entry as unknown as string));
    }

    // YAML gives numbers and nulls as well as text: `tags: 2026` is a tag like any other.
    return normaliseFrontmatterTags(cache.frontmatter?.tags);
}
