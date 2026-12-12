/**
 * What the person agreed to when they turned automatic processing on: the recipients of their audio and text, as canonical non-secret
 * descriptors. Pure. The queue compares the recipient it is about to use with these immediately before every dispatch; any difference
 * pauses it until the person confirms again (fail closed).
 */
export interface Recipient {
    /** The service, for example `azure-speech`, `openai`, `azure-openai`, `claude` */
    provider: string;
    /** The host the request goes to, lower-case, or '' when the provider has a fixed one */
    host: string;
    /** The Azure deployment or model alias where there is one */
    deployment: string;
}

export interface MeetingConsent {
    /** ISO time */
    at: string;
    recipients: {
        transcription: Recipient;
        diarization: Recipient | null;
        llm: Recipient;
    };
}

const isRecipient = (v: unknown): v is Recipient => {
    if (typeof v !== 'object' || v === null) return false;
    const r = v as Record<string, unknown>;
    return typeof r.provider === 'string' && typeof r.host === 'string' && typeof r.deployment === 'string';
};

export function isMeetingConsent(v: unknown): v is MeetingConsent {
    if (typeof v !== 'object' || v === null) return false;
    const c = v as { at?: unknown; recipients?: unknown };
    if (typeof c.at !== 'string' || typeof c.recipients !== 'object' || c.recipients === null) return false;
    const r = c.recipients as Record<string, unknown>;
    return isRecipient(r.transcription) && (r.diarization === null || isRecipient(r.diarization)) && isRecipient(r.llm);
}

export const sameRecipient = (a: Recipient | null, b: Recipient | null): boolean =>
    a === null || b === null ? a === b : a.provider === b.provider && a.host.toLowerCase() === b.host.toLowerCase() && a.deployment === b.deployment;

export type EgressKind = 'transcription' | 'diarization' | 'llm';
