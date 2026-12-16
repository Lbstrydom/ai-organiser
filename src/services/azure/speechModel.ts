/**
 * Which Azure Speech model a fast-transcription request uses, and what happens when MAI-Transcribe is not available.
 *
 * `azureSpeechModel: 'default'` (the default) resolves to NO enhanced request: the definition is then built by exactly the code that
 * has always built it, so the request is byte-identical. MAI is opt-in and carries a phrase list (names and glossary), the "clean"
 * style and word timing. `azureSpeechPhraseHints` (off by default) sends a phrase list to the default model too. Pure except for `MaiAvailability`, which the plugin owns.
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
    /** For MAI, and for the default model while `azureSpeechPhraseHints` is on; only when non-empty. */
    phrases?: string[];
    /** The default model only: how many names and terms did not fit */
    left?: number;
}

/** MAI-Transcribe-2.5 takes up to 10,000 words of keywords. */
export const MAI_PHRASE_WORD_CAP = 10_000;

export interface SpeechModelSettings {
    azureSpeechModel: SpeechModelChoice;
    azureSpeechGlossary: string[];
    azureSpeechPhraseHints?: boolean;
    meetingMyNames: string[];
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

/** The limits for the default model. A longer list helps less, and one that Azure refuses helps nothing. */
export const STANDARD_PHRASES = { count: 500, chars: 60, total: 8_000 };
/** Changes when the cleaning below does: a recording that is transcribed in parts is finished with the rules it began with. */
export const PHRASE_RULES = 1;

/** The first ones stay: letters, digits, spaces, hyphens and apostrophes only, no repeats, whole phrases. `left`: those that did not fit. Pure. */
export function buildStandardPhrases(terms: readonly string[]): { phrases: string[]; left: number } {
    const clean = terms.map((t) => (typeof t === 'string' ? t.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}'’ -]+/gu, ' ').replace(/ +/g, ' ').trim() : '')).filter((t) => /[\p{L}\p{N}]/u.test(t));
    const seen = new Map<string, string>();
    for (const t of clean) if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
    const all = [...seen.values()];
    const phrases: string[] = [];
    let chars = 0;
    for (const t of all) {
        if (t.length > STANDARD_PHRASES.chars) continue;
        if (phrases.length >= STANDARD_PHRASES.count || chars + t.length > STANDARD_PHRASES.total) break;
        phrases.push(t);
        chars += t.length;
    }
    return { phrases, left: all.length - phrases.length };
}

/** Whether the default model gets names and terms. */
export const sendsHints = (s: Pick<SpeechModelSettings, 'azureSpeechModel' | 'azureSpeechPhraseHints'>): boolean => s.azureSpeechModel !== 'mai-transcribe' && s.azureSpeechPhraseHints === true;

/** Whether the list of names and terms is sent at all, whichever model is chosen. */
export const sendsWordList = (s: Pick<SpeechModelSettings, 'azureSpeechModel' | 'azureSpeechPhraseHints'>): boolean => s.azureSpeechModel === 'mai-transcribe' || sendsHints(s);

/** What to send, from settings alone. `timestamps` is 'word' when the caller needs word timing (split parts). Pure. */
export function resolveSpeechModelRequest(settings: SpeechModelSettings, opts: { timestamps?: 'segment' | 'word'; extraNames?: readonly string[] } = {}): SpeechModelRequest {
    if (settings.azureSpeechModel !== 'mai-transcribe') {
        if (!sendsHints(settings)) return {};
        const { phrases, left } = buildStandardPhrases([...(opts.extraNames ?? []), ...(settings.meetingMyNames ?? []), ...(settings.azureSpeechGlossary ?? [])]);
        return { ...(phrases.length > 0 ? { phrases } : {}), ...(left > 0 ? { left } : {}) };
    }
    const phrases = buildPhraseList([...(settings.meetingMyNames ?? []), ...(opts.extraNames ?? [])], settings.azureSpeechGlossary ?? []);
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

/** The default model refused the request because of the phrase list. Narrow for the same reason: any other 400 is about something else. */
export const isPhraseListRefused = (error: string): boolean => /^http-400:[\s\S]*phrase.?list/i.test(error);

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
