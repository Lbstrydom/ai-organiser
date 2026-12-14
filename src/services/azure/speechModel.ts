/**
 * Which Azure Speech model a fast-transcription request uses, and what happens when MAI-Transcribe is not available.
 *
 * `azureSpeechModel: 'default'` (the default) resolves to NO enhanced request: the definition is then built by exactly the code that
 * has always built it, so the request is byte-identical. MAI is opt-in and carries a phrase list (names and glossary), the "clean"
 * style and word timing. Pure except for `MaiAvailability`, which the plugin owns.
 */
import { AZURE_SPEECH_MAI_MODEL } from '../../core/azureDefaults';

export type SpeechModelChoice = 'default' | 'mai-transcribe';

export interface EnhancedRequest {
    model: string;
    transcribeStyle: 'clean' | 'verbatim';
    timestamps: 'segment' | 'word' | 'none';
}

export interface SpeechModelRequest {
    /** Present only for MAI. */
    enhanced?: EnhancedRequest;
    /** Present only for MAI, and only when non-empty. */
    phrases?: string[];
}

/** MAI-Transcribe-2.5 takes up to 10,000 words of keywords. */
export const MAI_PHRASE_WORD_CAP = 10_000;

export interface SpeechModelSettings {
    azureSpeechModel: SpeechModelChoice;
    azureSpeechGlossary: string[];
    meetingMyNames: string[];
    /** Optional so older callers and fixtures keep their phrase list; empty adds nothing. */
    meetingKnownPeople?: string[];
    azureSpeechEndpoint?: string;
}

const wordCount = (s: string): number => s.split(/\s+/).filter((w) => w !== '').length;

/** Names then glossary: trimmed, de-duplicated case-insensitively, empties dropped, capped at the word limit (whole terms only). Pure. */
export function buildPhraseList(names: readonly string[], glossary: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    let words = 0;
    for (const raw of [...names, ...glossary]) {
        const term = typeof raw === 'string' ? raw.trim() : '';
        if (term === '') continue;
        const key = term.toLowerCase();
        if (seen.has(key)) continue;
        const w = wordCount(term);
        if (words + w > MAI_PHRASE_WORD_CAP) continue;
        seen.add(key);
        out.push(term);
        words += w;
    }
    return out;
}

/** What to send, from settings alone. `timestamps` is 'word' when the caller needs word timing (split parts). Pure. */
export function resolveSpeechModelRequest(settings: SpeechModelSettings, opts: { timestamps?: 'segment' | 'word' } = {}): SpeechModelRequest {
    if (settings.azureSpeechModel !== 'mai-transcribe') return {};
    const phrases = buildPhraseList([...(settings.meetingMyNames ?? []), ...(settings.meetingKnownPeople ?? [])], settings.azureSpeechGlossary ?? []);
    return {
        enhanced: { model: AZURE_SPEECH_MAI_MODEL, transcribeStyle: 'clean', timestamps: opts.timestamps ?? 'segment' },
        ...(phrases.length > 0 ? { phrases } : {}),
    };
}

/** The Azure `locales` value MAI takes: one short code, only when a locale is known ("en-US" becomes "en"). */
export function maiLocale(locale: string | null | undefined): string | null {
    if (!locale) return null;
    const short = locale.split('-')[0]?.trim().toLowerCase();
    return short ? short : null;
}

/**
 * Whether a failed request says the MAI model, `enhancedMode` or the region is not available on this resource. Deliberately narrow: only a
 * client-side status with a body that names the model, enhanced mode or the region. A 401, a 429, a timeout or a network fault is never a
 * model problem and is returned as it always was. The error string is `fastTranscribeRequest`'s own: `http-<status>: <body>`.
 */
export function isMaiUnavailable(error: string): boolean {
    const m = /^http-(400|404|409|422):\s*([\s\S]*)$/.exec(error);
    if (!m) return false;
    const body = m[2];
    // A 400 that merely names enhancedMode (a malformed field) is the request's fault: it needs an unsupported/unavailable diagnosis.
    if (/enhanced.?mode|MAI-?Transcribe/i.test(body)) return /unsupported|not (supported|available|enabled|found)|unavailable|isn.?t (supported|available)/i.test(body);
    return /unsupported.{0,20}model|model.{0,40}(not|isn.?t).{0,20}(supported|available|found)|not available in (this )?region|region.{0,30}not (supported|available)/i.test(m[2]);
}

/**
 * Whether MAI is currently known to be unavailable on this resource. Owned by the plugin (one instance, dropped with it). The state is
 * keyed by a signature of model + endpoint: any change of either (including switching away and back) starts a new generation and retries
 * MAI. The transition to unavailable is single-flight, so two concurrent first failures give one state change and one notice.
 */
export class MaiAvailability {
    private signature = '';
    private unavailable = false;
    private generation = 0;

    /** Called with the current settings on every request: a changed signature resets the state. */
    observe(settings: Pick<SpeechModelSettings, 'azureSpeechModel' | 'azureSpeechEndpoint'>): number {
        const sig = `${settings.azureSpeechModel}|${(settings.azureSpeechEndpoint ?? '').trim().toLowerCase()}`;
        if (sig !== this.signature) { this.signature = sig; this.unavailable = false; this.generation++; }
        return this.generation;
    }

    isUnavailable(): boolean { return this.unavailable; }

    /** True only for the first caller of this generation: that caller shows the notice. */
    markUnavailable(generation?: number): boolean {
        // A failure of a request issued under an earlier generation (the endpoint or model changed since) says nothing about this one.
        if (generation !== undefined && generation !== this.generation) return false;
        if (this.unavailable) return false;
        this.unavailable = true;
        return true;
    }

    reset(): void { this.unavailable = false; this.signature = ''; this.generation++; }
}

const availabilityByOwner = new WeakMap<object, MaiAvailability>();

/** The one `MaiAvailability` of an owner (the plugin). It lives and dies with it. */
export function getMaiAvailability(owner: object): MaiAvailability {
    let a = availabilityByOwner.get(owner);
    if (!a) { a = new MaiAvailability(); availabilityByOwner.set(owner, a); }
    return a;
}
