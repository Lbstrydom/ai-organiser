/**
 * The effective recipients of a recording's audio and text: who a request would REALLY go to, resolved the way the request itself is
 * resolved (so a key fallback to another provider shows as that provider). One function serves the consent window and the queue's
 * check immediately before every dispatch; a difference from what the person approved pauses the queue.
 *
 * Descriptors are canonical and non-secret: provider, host, deployment. Never a key.
 */
import { ownAddress } from '../adapters/ownAddress';
import type AIOrganiserPlugin from '../../main';
import { getAudioTranscriptionApiKey } from '../apiKeyHelpers';
import { AZURE_SPEECH_MAI_MODEL } from '../../core/azureDefaults';
import { resolveDiarizationFor, type DiarizationSelection } from '../diarization/diarizationSelection';
import { sameRecipient, type EgressKind, type MeetingConsent, type Recipient } from './meetingConsent';

const FIXED_HOSTS: Record<string, string> = {
    openai: 'api.openai.com',
    groq: 'api.groq.com',
    'openai-gpt-audio': 'api.openai.com',
    deepgram: 'api.deepgram.com',
};

/** The host part of a URL, lower-case, or '' when it is not one (never throws). */
export function hostOf(url: string | undefined): string {
    if (!url) return '';
    try { return new URL(url).host.toLowerCase(); } catch { return ''; }
}

export interface ResolvedEgress {
    transcription: Recipient | null;
    diarization: Recipient | null;
    llm: Recipient;
}

/** The LLM recipient from settings alone (pure). */
export function describeLlm(s: Pick<AIOrganiserPlugin['settings'], 'serviceType' | 'localEndpoint' | 'localModel' | 'localServiceType' | 'cloudEndpoint' | 'cloudModel' | 'cloudServiceType'>): Recipient {
    if (s.serviceType === 'local') return { provider: `local:${s.localServiceType ?? 'openai_compatible'}`, host: hostOf(s.localEndpoint), deployment: s.localModel };
    return { provider: s.cloudServiceType, host: hostOf(s.cloudEndpoint) || '', deployment: s.cloudModel };
}

/** A recipient as a button or a line names it. */
export const recipientName = (r: Recipient): string => [r.provider, r.deployment].filter((x) => x !== '').join(' · ');

/** Who a plain transcription with this key and endpoint goes to (pure). */
export function transcriptionRecipient(stt: { provider: string; azureEndpoint?: string } | null): Recipient | null {
    return stt ? { provider: stt.provider, host: hostOf(stt.azureEndpoint) || (stt.provider.startsWith('openai') ? hostOf(ownAddress('openai', '')) : '') || FIXED_HOSTS[stt.provider] || '', deployment: '' } : null;
}

/** Who a speaker transcription with this choice goes to, from the settings as they are now (pure). */
export function diarizationRecipient(selection: DiarizationSelection, s: Pick<AIOrganiserPlugin['settings'], 'azureSpeechEndpoint' | 'azureSpeechRegion' | 'azureSpeechModel'>): Recipient | null {
    // Azure Speech goes to the person's own resource: its endpoint (or, failing that, its region) is the recipient, so changing either re-asks.
    const speechHost = hostOf(s.azureSpeechEndpoint) || (s.azureSpeechRegion ? `region:${s.azureSpeechRegion.trim().toLowerCase()}` : '');
    return selection.kind === 'available'
        ? { provider: selection.providerName, host: selection.providerName === 'azure-speech' ? speechHost : FIXED_HOSTS[selection.providerName] ?? '', deployment: selection.providerName === 'azure-speech' && s.azureSpeechModel === 'mai-transcribe' ? AZURE_SPEECH_MAI_MODEL : '' }
        : null;
}

export async function resolveMeetingEgress(plugin: AIOrganiserPlugin): Promise<ResolvedEgress> {
    const transcription = transcriptionRecipient(await getAudioTranscriptionApiKey(plugin));
    const diarization = diarizationRecipient(await resolveDiarizationFor(plugin), plugin.settings);
    return { transcription, diarization, llm: describeLlm(plugin.settings) };
}

/** The first recipient that differs from what was approved, or null when the request may go ahead. */
export function egressMismatch(approved: MeetingConsent | null, kind: EgressKind, resolved: Recipient | null): EgressKind | null {
    if (!approved) return kind;
    const want = approved.recipients[kind];
    return sameRecipient(want, resolved) ? null : kind;
}
