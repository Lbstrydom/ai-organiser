import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { noteFilingOn } from '../src/services/filing/filingGate';

const on = (flags: Record<string, boolean>, filing = true) => ({ ...DEFAULT_SETTINGS, noteFiling: filing, featureFlags: { provider: true, 'agent-index': true, ...flags } });

describe('the filing gate (second column of the availability table)', () => {
    it('the setting is off by default and survives a settings round trip as a boolean', () => {
        expect(DEFAULT_SETTINGS.noteFiling).toBe(false);
        expect((migrateOldSettings({ noteFiling: true }) as { noteFiling: boolean }).noteFiling).toBe(true);
        expect((migrateOldSettings({ noteFiling: 'yes' }) as { noteFiling: boolean }).noteFiling).toBe(false);
    });

    it('needs the switch and an inbox: capture-inbox, inbox-sweep or plaud-import', () => {
        for (const id of ['capture-inbox', 'inbox-sweep', 'plaud-import']) {
            expect(noteFilingOn(on({ [id]: true }) as never), id).toBe(true);
            expect(noteFilingOn(on({ [id]: true }, false) as never), `${id} without the switch`).toBe(false);
        }
    });

    it('with no inbox feature, or with AI workspaces alone, filing does not exist', () => {
        expect(noteFilingOn(on({}) as never)).toBe(false);
        expect(noteFilingOn(on({ 'ai-workspaces': true }) as never)).toBe(false);
        expect(noteFilingOn(DEFAULT_SETTINGS)).toBe(false);
    });
});

import { registerCommands } from '../src/commands/index';

describe('the command exists only while filing is on', () => {
    const run = (settings: typeof DEFAULT_SETTINGS) => {
        const added: string[] = [];
        const plugin = { settings, t: { commands: {} }, app: { workspace: { onLayoutReady: () => undefined, on: () => ({}) }, vault: { on: () => ({}) } }, addCommand: (c: { id: string }) => { added.push(c.id); }, registerEvent: () => undefined, register: () => undefined };
        try { registerCommands(plugin as never); } catch { /* an unrelated registrar needing more of the plugin */ }
        return added;
    };
    it('off adds nothing; on adds the command', () => {
        const flags = { 'inbox-sweep': true, provider: true };
        expect(run({ ...DEFAULT_SETTINGS, featureFlags: flags })).not.toContain('file-note');
        expect(run({ ...DEFAULT_SETTINGS, noteFiling: true, featureFlags: flags })).toContain('file-note');
    });
});
