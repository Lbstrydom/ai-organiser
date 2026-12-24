/**
 * Import Plaud meetings is default off and byte-identical when off: no runtime, no command, no transcript folder for the capture scan,
 * no stored record, and the feature is only reachable through its gates.
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { FEATURE_BY_ID, SECTION_FEATURE } from '../src/core/features';
import { isFeatureEnabled } from '../src/services/featureService';
import { plaudImportActive, plaudTranscriptRoots } from '../src/services/plaudImport/plaudGate';
import { createPlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { ACTIONS } from '../src/core/actionRegistry';
import { DATA_ONLY_KEYS } from '../src/core/pluginDataStore';
import type AIOrganiserPlugin from '../src/main';

const on = { ...DEFAULT_SETTINGS, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true } };

describe('default off', () => {
    it('is a feature that is off until it is turned on, and needs nothing else', () => {
        expect(FEATURE_BY_ID['plaud-import']).toMatchObject({ defaultOn: false, stage: 'capture', requires: [] });
        expect(isFeatureEnabled(DEFAULT_SETTINGS, 'plaud-import')).toBe(false);
        expect(plaudImportActive(DEFAULT_SETTINGS)).toBe(false);
        expect(plaudImportActive(on)).toBe(true);
    });

    it('gives the capture scan no transcript folder while off; while on, the folder in use and the plugin folder fallback', () => {
        expect(plaudTranscriptRoots(DEFAULT_SETTINGS)).toEqual([]);
        expect(plaudTranscriptRoots(on)).toEqual(['AI-Organiser/Transcripts/Plaud', 'AI-Organiser/Plaud transcripts']);
    });

    it('starts no runtime while off', () => {
        expect(createPlaudRuntime({ settings: DEFAULT_SETTINGS } as unknown as AIOrganiserPlugin)).toBeNull();
    });

    it('makes no meeting notes from transcripts until its own setting is turned on', () => {
        expect(DEFAULT_SETTINGS.meetingTranscriptImport).toBe(false);
    });

    it('asks Plaud for no transcript in the meeting pipeline until its own setting is turned on', () => {
        expect(DEFAULT_SETTINGS.meetingUsePlaudTranscript).toBe(false);
    });

    it('its actions belong to the feature, fifteen daily and one setup, and the import is desktop only', () => {
        const mine = ACTIONS.filter((a) => a.feature === 'plaud-import');
        expect(mine.map((a) => a.id).sort()).toEqual(['add-call-transcript', 'add-meeting-documents', 'add-to-meeting', 'check-plaud-recordings', 'copy-meeting-actions', 'export-meeting-docx', 'import-meeting-transcript', 'import-plaud-meetings', 'name-meeting-speakers', 'new-meeting-note', 'note-for-meeting', 'open-plaud-import-settings', 'regenerate-meeting-summary', 'review-meeting-actions', 'share-meeting', 'update-meeting-note']);
        expect(mine.find((a) => a.id === 'import-meeting-transcript')).toMatchObject({ kind: 'daily', platform: 'desktop', stage: 'capture' });
        expect(mine.find((a) => a.id === 'import-plaud-meetings')).toMatchObject({ kind: 'daily', platform: 'desktop', stage: 'capture' });
        expect(mine.find((a) => a.id === 'open-plaud-import-settings')?.kind).toBe('setup');
    });

    it('its settings section is gated by the feature, and its record is a data-only key', () => {
        expect(SECTION_FEATURE['sub-plaud-import']).toBe('plaud-import');
        expect(DATA_ONLY_KEYS).toContain('plaud-ledger');
        expect(DATA_ONLY_KEYS).toContain('plaud-ledger-backup');
    });

    it('ships the settings it needs with safe defaults', () => {
        expect(DEFAULT_SETTINGS).toMatchObject({ plaudImportFolder: '0 Inbox', plaudLookbackDays: 14, plaudNodePath: '', plaudCliEntry: '', plaudImportDeviceId: '', plaudImportAs: 'transcript' });
    });
});
