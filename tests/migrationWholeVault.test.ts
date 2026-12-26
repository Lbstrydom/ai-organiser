import { describe, it, expect } from 'vitest';
import { TFile } from 'obsidian';
import { MigrationService } from '../src/services/migrationService';
import { DEFAULT_SETTINGS } from '../src/core/settings';

const file = (path: string) => Object.assign(new TFile(), { path, name: path.split('/').pop(), basename: path.split('/').pop()!.replace(/\.md$/, ''), extension: 'md' });

describe('add properties to all notes', () => {
    it('leaves the instruction files and the plugin\'s own files alone', () => {
        const files = ['Notes/a.md', 'AGENTS.md', 'Sub/CLAUDE.md', 'AI-Organiser/Config/taxonomy.md', 'Vault upkeep report.md', 'My agents.md'].map(file);
        const app = { vault: { getMarkdownFiles: () => files } };
        const service = new MigrationService(app as never, { settings: { ...DEFAULT_SETTINGS }, app } as never);
        const seen = (service as unknown as { wholeVault(): TFile[] }).wholeVault().map((f) => f.path);
        expect(seen).toEqual(['Notes/a.md', 'My agents.md']);
    });
});
