import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import {
    DEFAULT_SETTINGS, getPluginManagedFolders, getOutputSubfolderPath, migrateOldSettings, SWEEP_ARCHIVE_FOLDER,
} from '../src/core/settings';

const migrate = (stored: Record<string, unknown>) => migrateOldSettings(stored)! as Record<string, unknown>;

describe('stored whole numbers', () => {
    it.each(['captureMaxPerRun', 'captureMinWords', 'captureStabilitySeconds'] as const)('%s: a blank string is the default, not the minimum', (key) => {
        expect(migrate({ [key]: '  ' })[key]).toBe(DEFAULT_SETTINGS[key]);
    });
});

describe('brand folder seeding', () => {
    it('seeds from a backslash path, once', () => {
        const first = migrate({ presentationBrandGuidelinesPath: 'Brand\\Acme\\rules.md' });
        expect(first.brandFolderPath).toBe('Brand/Acme');
        const second = migrate({ ...first, brandFolderPath: DEFAULT_SETTINGS.brandFolderPath });
        expect(second.brandFolderPath).toBe(DEFAULT_SETTINGS.brandFolderPath);
    });
});

describe('picker category ids', () => {
    it('keeps an inherited-property name as the string it is', () => {
        const ids = migrate({ pickerExpandedCategoryIds: ['constructor'] }).pickerExpandedCategoryIds as unknown[];
        expect(ids.every((id) => typeof id === 'string')).toBe(true);
    });
});

describe('managed folders under a split output root', () => {
    it('include the sweep archive', () => {
        const settings = { ...DEFAULT_SETTINGS, pluginFolder: 'Config', outputRootFolder: 'Output' };
        expect(getPluginManagedFolders(settings)).toContain(getOutputSubfolderPath(settings, SWEEP_ARCHIVE_FOLDER));
    });
});
