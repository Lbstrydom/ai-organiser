/**
 * Participant List Service
 * Manages persistent participant lists for meeting minutes.
 * Stored as markdown files in `<minutes folder>/participants`, or under the plugin folder when minutes arrive in an inbox folder.
 */

import { App, TFile, TFolder, normalizePath } from 'obsidian';
import { isInsideOrEqual, normalisePath } from '../core/protectedPaths';
import { getMinutesOutputFullPath, resolvePluginPath, type AIOrganiserSettings } from '../core/settings';
import { logger } from '../utils/logger';
import { ensureFolderExists } from '../utils/minutesUtils';

export interface ParticipantList {
    id: string;
    name: string;
    entries: string[];  // Raw lines: "Name | Title | Company"
    createdAt: string;
    updatedAt: string;
}

const PARTICIPANTS_FOLDER = 'participants';

/**
 * The folders whose `participants` subfolder holds saved lists, the one lists are saved to first. Lists never go into an inbox folder. The
 * other places are still read (the plugin folder, and where they were while the output root was an inbox folder), so a change of minutes
 * folder or output root loses none of them.
 */
export function participantListFolders(settings: AIOrganiserSettings): string[] {
    const minutes = normalisePath(getMinutesOutputFullPath(settings));
    const own = normalisePath(resolvePluginPath(settings, 'Meetings', 'Meetings'));
    const inboxes = (settings.sweepInboxFolders ?? []).map(normalisePath).filter(Boolean);
    const inAnInbox = (path: string): boolean => inboxes.some((f) => isInsideOrEqual(path, f));
    const typed = normalisePath(settings.minutesOutputFolder ?? '') || 'Meetings';
    const underAnInbox = inAnInbox(typed) ? [] : inboxes.map((f) => `${f}/${typed}`);
    const inUse = inAnInbox(minutes) ? [own, minutes] : [minutes, own];
    return [...new Set([...inUse, ...underAnInbox])];
}

export class ParticipantListService {
    private app: App;
    private configFolder: string;
    private alsoRead: readonly string[];

    constructor(app: App, configFolder: string, alsoRead: readonly string[] = []) {
        this.app = app;
        this.configFolder = configFolder;
        this.alsoRead = alsoRead;
    }

    getParticipantsFolder(): string {
        return normalizePath(`${this.configFolder}/${PARTICIPANTS_FOLDER}`);
    }

    private async ensureFolder(): Promise<void> {
        const folderPath = this.getParticipantsFolder();
        const folder = this.app.vault.getAbstractFileByPath(folderPath);
        if (!folder) {
            try {
                await ensureFolderExists(this.app.vault, folderPath);
            } catch {
                // Folder may already exist
            }
        }
    }

    async listParticipantLists(): Promise<ParticipantList[]> {
        await this.ensureFolder();
        // By id; a list saved to the folder in use replaces the one of the same id in an older place.
        const lists = new Map<string, ParticipantList>();
        for (const folderPath of this.readFolders()) {
            const folder = this.app.vault.getAbstractFileByPath(folderPath);
            if (!folder || !(folder instanceof TFolder)) continue;
            for (const child of folder.children) {
                if (child instanceof TFile && child.extension === 'md' && !lists.has(child.basename)) {
                    try {
                        const list = await this.loadFromFile(child);
                        if (list) lists.set(list.id, list);
                    } catch {
                        logger.warn('Minutes', `Failed to load participant list: ${child.path}`);
                    }
                }
            }
        }

        return [...lists.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    async getById(id: string): Promise<ParticipantList | null> {
        for (const folder of this.readFolders()) {
            const file = this.app.vault.getAbstractFileByPath(normalizePath(`${folder}/${id}.md`));
            if (file instanceof TFile) return this.loadFromFile(file);
        }
        return null;
    }

    private readFolders(): string[] {
        return [this.getParticipantsFolder(), ...this.alsoRead.map((f) => normalizePath(`${f}/${PARTICIPANTS_FOLDER}`))];
    }

    async createParticipantList(name: string, entries: string[]): Promise<ParticipantList> {
        let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        // Fallback for non-Latin names that produce empty slug
        if (!id) {
            id = `list-${Date.now()}`;
        }
        // Prevent silent overwrites — append counter if id already exists
        const baseId = id;
        let counter = 1;
        while (await this.getById(id)) {
            id = `${baseId}-${counter}`;
            counter++;
        }
        const now = new Date().toISOString();
        const list: ParticipantList = { id, name, entries, createdAt: now, updatedAt: now };
        await this.save(list);
        return list;
    }

    async save(list: ParticipantList): Promise<string> {
        await this.ensureFolder();
        list.updatedAt = new Date().toISOString();

        const path = normalizePath(`${this.getParticipantsFolder()}/${list.id}.md`);
        const content = this.serialize(list);

        const existing = this.app.vault.getAbstractFileByPath(path);
        if (existing instanceof TFile) {
            await this.app.vault.modify(existing, content);
        } else {
            await this.app.vault.create(path, content);
        }
        return path;
    }

    private async loadFromFile(file: TFile): Promise<ParticipantList | null> {
        const content = await this.app.vault.read(file);
        return this.parse(content, file.basename);
    }

    private parse(content: string, fallbackId: string): ParticipantList | null {
        let name = fallbackId;
        let createdAt = '';
        let updatedAt = '';
        let body = content;

        // Parse YAML frontmatter
        const fmMatch = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
        if (fmMatch) {
            const yaml = fmMatch[1];
            body = fmMatch[2];

            const nameMatch = yaml.match(/^name:\s*(.+)$/m);
            if (nameMatch) name = nameMatch[1].trim();

            const createdMatch = yaml.match(/^created:\s*(.+)$/m);
            if (createdMatch) createdAt = createdMatch[1].trim();

            const updatedMatch = yaml.match(/^updated:\s*(.+)$/m);
            if (updatedMatch) updatedAt = updatedMatch[1].trim();
        }

        const entries = body
            .split('\n')
            .map(line => line.trim())
            .filter(line => line.length > 0 && !line.startsWith('#'));

        return { id: fallbackId, name, entries, createdAt, updatedAt };
    }

    private serialize(list: ParticipantList): string {
        const lines = [
            '---',
            `name: ${list.name}`,
            `created: ${list.createdAt}`,
            `updated: ${list.updatedAt}`,
            '---',
            '',
            ...list.entries,
            '',
        ];
        return lines.join('\n');
    }
}
