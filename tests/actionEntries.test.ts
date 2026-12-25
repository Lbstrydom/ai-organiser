/** Which actions stand together in the full window, and that a window which is said to hold an action really does. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { APPROVED } from './fixtures/action-entries';
import { en } from '../src/i18n/en';
import { ACTIONS } from '../src/core/actionRegistry';
import { PLACES } from '../src/core/settingsPlaces';
import { ENTRIES, WITHOUT_ENTRY, allFormsOf, entriesOf, entryById, formsNow, heldBy } from '../src/core/actionEntries';
import { addOptions } from '../src/commands/plaudImportCommands';
import { inboxStrip } from '../src/services/process/inboxStrip';

describe('the entries', () => {
    it('are those of the approved table: places, order, forms and what a window holds', () => {
        const made = Object.fromEntries(PLACES.map(({ id }) => [id, Object.fromEntries((['daily', 'setup'] as const).map((part) => [part,
            entriesOf(id).filter((e) => e.part === part).map((e) => (e.within ? [e.id, e.forms, e.within] : [e.id, e.forms]))]))]));
        expect(made).toEqual(APPROVED);
    });
    it('hold every action exactly once, and nothing that is no action', () => {
        const all = [...ENTRIES.flatMap(allFormsOf), ...WITHOUT_ENTRY];
        expect([...all].sort()).toEqual(ACTIONS.map((a) => a.id).sort());
        expect(new Set(ENTRIES.map((e) => e.id)).size).toBe(ENTRIES.length);
    });
    it('a set-up action stands with the set-up, a daily one with the rest', () => {
        const kind = new Map(ACTIONS.map((a) => [a.id, a.kind]));
        expect(ENTRIES.filter((e) => e.part === 'setup' && e.forms.some((f) => kind.get(f) === 'daily')).map((e) => e.id)).toEqual([]);
        expect(ENTRIES.filter((e) => e.part === 'daily' && e.forms.every((f) => kind.get(f) === 'setup')).map((e) => e.id)).toEqual([]);
    });
    it('every choice has a name for its row and one for each of its forms, and no text is left over', () => {
        const choices = ENTRIES.filter((e) => e.forms.length > 1);
        expect(Object.keys(en.pluginMenu.entries).sort()).toEqual(choices.map((e) => e.id).sort());
        expect(Object.keys(en.pluginMenu.forms).sort()).toEqual(choices.flatMap(allFormsOf).sort());
    });
    it('what a window holds has a row of its own only while that window cannot be used', () => {
        const entry = entryById('share-meeting')!;
        expect(formsNow(entry, () => true)).toEqual(entry.forms);
        expect(formsNow(entry, (id) => id !== 'share-meeting')).toEqual(['copy-meeting-actions', 'export-minutes-docx', 'export-meeting-docx']);
        expect(heldBy('export-meeting-docx', () => true)).toBe('share-meeting');
        expect(heldBy('export-meeting-docx', (id) => id !== 'share-meeting')).toBeNull();
        expect(heldBy('copy-meeting-actions', () => true)).toBeNull();
    });
});

describe('a window that is said to hold an action has it', () => {
    /** The tests that press these buttons in the real windows; renaming one without looking here fails. */
    const BY_OWN_TEST: Readonly<Record<string, readonly [string, string]>> = {
        'regenerate-meeting-summary': ['tests/meetingNoteChangesModal.test.ts', 'box empty: the main button remakes from the recording'],
        'review-captures': ['tests/captureInboxSkipsHandbacks.test.ts', "{ type: 'command', id: 'review-captures' }"],
        'export-meeting-docx': ['tests/shareMeetingModal.test.ts', 'opened for Word, saving is the main button'],
    };
    const HERE = ['add-meeting-documents', 'add-call-transcript', 'sweep-inbox', 'process-capture-inbox'];

    it('each claim is held by a test', () => {
        expect(ENTRIES.flatMap((e) => e.within ?? []).sort()).toEqual([...Object.keys(BY_OWN_TEST), ...HERE].sort());
        for (const [file, name] of Object.values(BY_OWN_TEST)) expect(readFileSync(file, 'utf8')).toContain(name);
    });
    it('Add to this meeting: documents and the transcript of the call', () => {
        const file = { path: 'M/a.md', extension: 'md' };
        const plugin = { t: en, settings: { meetingDocuments: true, meetingAddTranscript: true, featureFlags: { 'plaud-import': true } } as never,
            app: { metadataCache: { getFileCache: () => ({ frontmatter: { 'aio-note-type': 'meeting', 'aio-meeting-id': '1b4e28ba-2fa1-41d2-883f-0016d3cca427', source: 'plaud' } }) } }, plaudImport: { names: { meetingOf: () => 'plaud:1' } } };
        expect(addOptions(plugin as never, file as never).map((o) => o.label)).toEqual([en.meetingPipeline.addDocuments, en.meetingPipeline.addTranscript]);
    });
    it('Process my inbox: read the captures and find the tasks', () => {
        const strip = inboxStrip({ meetings: 0, captures: 2, other: 3 }, { capture: true, sweep: true }, en.process)!;
        expect(strip.buttons.map((b) => b.id)).toEqual(['process-capture-inbox', 'sweep-inbox']);
    });
});
