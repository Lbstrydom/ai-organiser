/** A model switch pauses automatic meeting processing; the person is told as they switch, not when a recording waits. */
import { describe, it, expect, vi } from 'vitest';
import { createConsentStaleWatch } from '../src/services/meetingPipeline/meetingConsentNotice';
import { describeLlm } from '../src/services/meetingPipeline/meetingEgress';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';

function setup(extra: Partial<AIOrganiserSettings> = {}) {
    const settings: AIOrganiserSettings = {
        ...DEFAULT_SETTINGS, cloudServiceType: 'azure-claude', cloudModel: 'claude-sonnet-5-5',
        featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true },
        ...extra,
    };
    const llm = describeLlm(settings);
    settings.plaudAutoProcess = extra.plaudAutoProcess ?? true;
    settings.plaudAutoProcessConsent = {
        at: '2026-12-01T00:00:00Z', recipients: { transcription: llm, diarization: null, llm },
    };
    const tell = vi.fn();
    return { settings, tell, check: createConsentStaleWatch(() => settings, tell) };
}

describe('the person is told when a model switch pauses meeting processing', () => {
    it('tells once, at the switch', () => {
        const { settings, tell, check } = setup();
        check();
        expect(tell).not.toHaveBeenCalled();
        settings.cloudModel = 'claude-sonnet-5-6';
        check();
        check();
        expect(tell).toHaveBeenCalledTimes(1);
    });

    it('tells again after a new switch that follows a return', () => {
        const { settings, tell, check } = setup();
        for (const model of ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-opus-5-6']) { settings.cloudModel = model; check(); }
        expect(tell).toHaveBeenCalledTimes(2);
    });

    it('stays quiet when processing is off', () => {
        const { settings, tell, check } = setup({ plaudAutoProcess: false });
        settings.cloudModel = 'claude-sonnet-5-6';
        check();
        expect(tell).not.toHaveBeenCalled();
    });

    it('stays quiet about a pause that was already there at start', () => {
        const made = setup();
        made.settings.cloudModel = 'claude-sonnet-5-6';
        const tell = vi.fn();
        createConsentStaleWatch(() => made.settings, tell)();
        expect(tell).not.toHaveBeenCalled();
    });
});
