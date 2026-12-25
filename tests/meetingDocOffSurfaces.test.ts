/** With the setting off (the default) an action with a setting of its own is listed on no surface, and its command reports unavailable. */
import { describe, expect, it, vi } from 'vitest';
import { en } from '../src/i18n/en';
import { registerPlaudImportCommands } from '../src/commands/plaudImportCommands';
import { planActivation } from '../src/services/featureActivation';
import { searchableRows } from '../src/ui/modals/commandPickerViewModel';
import { windowOf } from './helpers/windowFixtures';
import { DEFAULT_SETTINGS } from '../src/core/settings';

describe.each([['add-meeting-documents', 'meetingDocuments'], ['add-call-transcript', 'meetingAddTranscript']] as const)('%s while its setting is off', (ID, setting) => {
    const picker = (on: boolean, featureOn: boolean): string[] =>
        searchableRows(windowOf({ settings: { [setting]: on }, isEnabled: () => featureOn })).map((r) => r.command.id);

    it('is off by default', () => expect(DEFAULT_SETTINGS[setting]).toBe(false));

    it('is in neither the picker nor "Available to turn on"; with its setting on, search finds it as "Add to this meeting…"', () => {
        expect(picker(false, true)).not.toContain(ID);
        expect(picker(false, false)).not.toContain(ID);
        // One entry for adding to a meeting: the command itself stays out of search, and goes with its setting
        expect(picker(true, true)).not.toContain(ID);
        expect(picker(true, true)).toContain('add-to-meeting');
        expect(picker(false, true)).toEqual(picker(true, true).filter((x) => x !== 'add-to-meeting' && x !== 'note-for-meeting' && x !== 'new-meeting-note'));
    });

    it('is not announced when its feature is turned on', () => {
        expect(planActivation({} as never, 'plaud-import', false).adds.map((a) => a.id)).not.toContain(ID);
    });

    it('has an unavailable command', () => {
        const commands = new Map<string, { checkCallback?: (checking: boolean) => boolean }>();
        const file = { path: 'Meetings/a.md', extension: 'md' };
        const plugin = {
            t: en, settings: { ...DEFAULT_SETTINGS }, register: vi.fn(), plaudImport: { names: { meetingOf: () => 'm1' } }, registerEvent: vi.fn(),
            addCommand: (c: { id: string; checkCallback?: (checking: boolean) => boolean }) => commands.set(c.id, c),
            app: { workspace: { getActiveFile: () => file, on: vi.fn() }, vault: { on: vi.fn() }, metadataCache: { on: vi.fn(), getFileCache: () => ({ frontmatter: { 'aio-meeting-id': '11111111-1111-4111-8111-111111111111', 'aio-note-type': 'meeting', source: 'plaud' } }) } },
        };
        registerPlaudImportCommands(plugin as never);
        expect(commands.get(ID)?.checkCallback?.(true)).toBe(false);
        // The setting is what makes the difference.
        Object.assign(plugin.settings, { [setting]: true, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true } });
        expect(commands.get(ID)?.checkCallback?.(true)).toBe(true);
    });
});
