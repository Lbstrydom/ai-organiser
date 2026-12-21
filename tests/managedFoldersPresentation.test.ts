import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS, getPluginManagedFolders } from '../src/core/settings';

describe('managed folders keep presentation exports out of tagging', () => {
	it('covers presentation exports (written under the plugin folder) when the output root is split', () => {
		const s = { ...structuredClone(DEFAULT_SETTINGS), pluginFolder: 'AI-Organiser', outputRootFolder: 'Generated', presentationOutputFolder: 'Presentations' };
		const managed = getPluginManagedFolders(s);
		// Decks are written to `${pluginFolder}/${presentationOutputFolder}`, which sits inside the plugin folder entry.
		const deckFolder = `${s.pluginFolder}/${s.presentationOutputFolder}`;
		expect(managed.some((f) => deckFolder === f || deckFolder.startsWith(`${f}/`))).toBe(true);
	});

	it('lists the presentation output folder itself in the split-root branch', () => {
		const s = { ...structuredClone(DEFAULT_SETTINGS), pluginFolder: 'AI-Organiser', outputRootFolder: 'Generated', presentationOutputFolder: 'Decks' };
		expect(getPluginManagedFolders(s)).toContain('AI-Organiser/Decks');
	});
});
