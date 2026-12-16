/** With the setting off (the default) the documents action is listed on no surface, and its command reports unavailable. */
import { describe, expect, it, vi } from 'vitest';
import { en } from '../src/i18n/en';
import { registerPlaudImportCommands } from '../src/commands/plaudImportCommands';
import { planActivation } from '../src/services/featureActivation';
import { buildCommandCategories, type PickerCommand } from '../src/ui/modals/CommandPickerModal';
import { DEFAULT_SETTINGS } from '../src/core/settings';

const ID = 'add-meeting-documents';
const ids = (commands: readonly PickerCommand[]): string[] => commands.flatMap((c) => [c.id, ...ids(c.subCommands ?? [])]);
const picker = (meetingDocuments: boolean, featureOn: boolean): string[] =>
    buildCommandCategories(en, () => {}, [], { settings: { meetingDocuments }, isEnabled: () => featureOn }).flatMap((c) => ids(c.commands));

describe('the documents action while its setting is off', () => {
    it('is off by default', () => expect(DEFAULT_SETTINGS.meetingDocuments).toBe(false));

    it('is in neither the picker nor "Available to turn on"', () => {
        expect(picker(false, true)).not.toContain(ID);
        expect(picker(false, false)).not.toContain(ID);
        expect(picker(true, true)).toContain(ID);
        expect(picker(false, true)).toEqual(picker(true, true).filter((x) => x !== ID));
    });

    it('is not announced when its feature is turned on', () => {
        expect(planActivation({} as never, 'plaud-import', false).adds.map((a) => a.id)).not.toContain(ID);
    });

    it('has an unavailable command', () => {
        const commands = new Map<string, { checkCallback?: (checking: boolean) => boolean }>();
        const file = { path: 'Meetings/a.md', extension: 'md' };
        const plugin = {
            t: en, settings: { ...DEFAULT_SETTINGS }, register: vi.fn(), registerEvent: vi.fn(),
            addCommand: (c: { id: string; checkCallback?: (checking: boolean) => boolean }) => commands.set(c.id, c),
            app: { workspace: { getActiveFile: () => file, on: vi.fn() } },
        };
        registerPlaudImportCommands(plugin as never);
        expect(commands.get(ID)?.checkCallback?.(true)).toBe(false);
    });
});
