/**
 * Azure AI Speech Fast Transcription diarization adapter (azure-audio plan D2).
 *
 * Transcribes AND separates speakers in ONE synchronous REST call — exactly the
 * seam Deepgram fills, so this is a second `DiarizationProvider` impl behind
 * the existing injectable coordinator seam (no new abstraction). This is the
 * in-region (strict-compliance) diarizer: Speech endpoints are regional,
 * unlike Deepgram / Azure OpenAI audio (Global-Standard).
 *
 * HTTP + multipart + retry/pacing live in `fastTranscribeRequest`
 * (audioTranscriptionService) — shared with the plain-STT path. This module
 * owns credential resolution (plan D9: dedicated Speech secret → shared
 * Foundry key, NEVER a personal cloud key), per-op readiness (explicit
 * custom-domain endpoint, plan D10), preflight size cap (G3 — reject BEFORE
 * buffering more), and the response → `LabelledTimedTranscript` mapping.
 *
 * Long audio (G4/§8): v1 is single-call only, capped at the shared 200 MB app
 * limit (the service itself accepts ~2 h / ~2 GB). Over-cap → typed
 * `file-too-large` error with a "split large recordings" message — chunked
 * Azure diarization (with chunk-local speaker disclosure) is deferred.
 */

import { Notice, type App } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { err, ok, type Result } from '../../core/result';
import {
    fastTranscribeRequest,
    normalizeSpeechLocale,
    type FastTranscriptionResponse,
} from '../audioTranscriptionService';
import { resolveAzureSpeechCredential } from '../azure/azureSpeechCredential';
import { getMaiAvailability, isMaiUnavailable, isPhraseListRefused, maiLocale, resolveSpeechModelRequest } from '../azure/speechModel';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { getSpeechFastTranscriptionEndpoint } from '../azure/endpointResolver';
import type {
    LabelledTimedSegment,
    LabelledTimedTranscript,
} from '../transcriptTypes';
import {
    DEEPGRAM_MAX_FILE_BYTES,
    type DiarizationOptions,
    type DiarizationProvider,
    type DiarizationResult,
} from './types';
import { AZURE_SPEECH_MAX_SPEAKERS_MAX, AZURE_SPEECH_MAX_SPEAKERS_MIN } from '../../core/constants';

/** Clamp helper mirroring the settings migration bound (Azure accepts 2–35). */
function clampMaxSpeakers(v: unknown): number {
    const n = Math.floor(Number(v));
    return Number.isFinite(n)
        ? Math.min(AZURE_SPEECH_MAX_SPEAKERS_MAX, Math.max(AZURE_SPEECH_MAX_SPEAKERS_MIN, n))
        : 4;
}

export class AzureSpeechDiarizationAdapter implements DiarizationProvider {
    public readonly name = 'azure-speech' as const;

    constructor(private readonly plugin: AIOrganiserPlugin) {}

    async transcribeWithDiarization(
        _app: App,
        audioBytes: ArrayBuffer,
        options: DiarizationOptions = {},
    ): Promise<Result<DiarizationResult>> {
        if (audioBytes.byteLength === 0) return err('empty-audio');
        // Preflight size cap BEFORE any further buffering (G3). Shared app cap
        // with the Deepgram path; the v1 single-call decision (G4) means no
        // chunking fallback — the message tells the user what to do instead.
        if (audioBytes.byteLength > DEEPGRAM_MAX_FILE_BYTES) {
            return err(`file-too-large:${audioBytes.byteLength}:${DEEPGRAM_MAX_FILE_BYTES}`);
        }

        // Taken before the first wait: endpoint and model are those the caller checked, whatever changes while the key is read.
        const settings = { ...this.plugin.settings };
        const endpoint = getSpeechFastTranscriptionEndpoint(settings);
        if (!endpoint.ok) return err(endpoint.error);
        const cred = await resolveAzureSpeechCredential(this.plugin);
        if (!cred.ok) return err(cred.error);

        const locale = normalizeSpeechLocale(options.languageHint);
        const availability = getMaiAvailability(this.plugin);
        const generation = availability.observe(settings);
        const wanted = resolveSpeechModelRequest(settings, {
            ...(options.timestamps ? { timestamps: options.timestamps } : {}),
            ...(options.phraseNames && options.phraseNames.length > 0 ? { extraNames: options.phraseNames } : {}),
        });
        const base = {
            endpoint: endpoint.value,
            key: cred.value.key,
            audioBytes,
            filename: options.filename,
            mimeType: options.mimeType,
            signal: options.signal,
            timeoutMs: options.timeoutMs,
            ...(options.stopOnGatewayTimeout ? { stopOnGatewayTimeout: options.stopOnGatewayTimeout } : {}),
        };
        const defaultCall = (phrases?: string[]): ReturnType<typeof fastTranscribeRequest> => fastTranscribeRequest({
            ...base,
            locales: locale ? [locale] : undefined,
            diarization: { enabled: true, maxSpeakers: clampMaxSpeakers(options.maxSpeakers ?? settings.azureSpeechMaxSpeakers) },
            ...(phrases ? { phrases } : {}),
        });
        let hints = 0;
        let model: 'default' | 'mai-transcribe' = 'default';
        let r: Result<FastTranscriptionResponse>;
        if (wanted.enhanced && !availability.isUnavailable()) {
            const maiLoc = maiLocale(locale);
            r = await fastTranscribeRequest({
                ...base,
                ...(maiLoc ? { locales: [maiLoc] } : {}),
                diarization: { enabled: true, maxSpeakers: 0 },
                enhanced: wanted.enhanced,
                ...(wanted.phrases ? { phrases: wanted.phrases } : {}),
            });
            if (r.ok) { model = 'mai-transcribe'; hints = wanted.phrases?.length ?? 0; } else if (isMaiUnavailable(r.error) && !options.signal?.aborted) {
                // One retry on the default model, once per generation: never a loop.
                if (availability.markUnavailable(generation)) new Notice(formatGuidance(describeError(this.plugin.t, 'azure-speech-mai-unavailable')));
                r = await defaultCall();
            }
        } else {
            const phrases = wanted.enhanced || options.withoutPhrases ? undefined : wanted.phrases;
            r = await defaultCall(phrases);
            hints = phrases?.length ?? 0;
            if (phrases && !r.ok && isPhraseListRefused(r.error) && !options.signal?.aborted) {
                const noted = await options.onPhrasesRefused?.();
                if (noted && !noted.ok) return err(noted.error);
                hints = 0;
                r = await defaultCall();
            }
        }
        if (!r.ok) return err(r.error);
        const parsed = parseFastTranscription(model === 'mai-transcribe' ? foldMinorSpeakers(withOneBasedSpeakers(r.value)) : r.value);
        if (!parsed.ok) return parsed;
        return ok({ ...parsed.value, model, ...(wanted.phrases ? { hints } : {}), ...(wanted.left !== undefined && hints > 0 ? { hintsLeft: wanted.left } : {}) });
    }
}

/** MAI may number speakers from 0; the rest of the plugin expects `Speaker 1`.. . Shifts the ids only when a 0 is present. */
export function withOneBasedSpeakers(body: FastTranscriptionResponse): FastTranscriptionResponse {
    const phrases = body.phrases;
    if (!Array.isArray(phrases) || !phrases.some((p) => !!p && p.speaker === 0)) return body;
    return { ...body, phrases: phrases.map((p) => (p && typeof p.speaker === 'number' ? { ...p, speaker: p.speaker + 1 } : p)) };
}

/** A speaker holding less than this share of the spoken time is a fragment candidate (measured: MAI split a 99-minute, 4-person meeting into 27 clusters). */
export const MINOR_SPEAKER_SHARE = 0.05;
/** A fragment is folded only into a speaker whose phrase ends or starts within this gap of it. */
export const FOLD_MAX_GAP_MS = 3000;
/** Folding applies only to a response that looks over-split. A normal meeting with a brief real participant has far fewer clusters, and is left exactly as the provider gave it. */
export const FOLD_MIN_CLUSTERS = 8;
/** ...and at least this many of them minor: one or two small clusters are a real quiet participant, four or more are fragmentation. */
export const FOLD_MIN_MINOR = 4;
/** Candidate phrases examined per fragment: a bound against dense or defective timing, past which the phrase stays uncertain. */
const FOLD_MAX_CANDIDATES = 64;

/**
 * MAI diarizes without `maxSpeakers`, so it over-splits (measured 2026-12-12: 27 clusters, the top one 45%). When a response has at least
 * `FOLD_MIN_CLUSTERS` clusters, fold each phrase of a minor cluster into the major speaker next to it in time, only when the timing is
 * unambiguous: exactly one distinct major speaker has a phrase within `FOLD_MAX_GAP_MS` of it (either side, every candidate considered).
 * Otherwise the phrase keeps no speaker (uncertain), never a guessed one. Labels are only ever ones the provider already gave to a major
 * cluster. When no cluster is major, or the response is not over-split, the body is returned untouched.
 */
export function foldMinorSpeakers(body: FastTranscriptionResponse): FastTranscriptionResponse {
    const phrases = body.phrases;
    if (!Array.isArray(phrases) || phrases.length === 0) return body;
    const time = new Map<number, number>();
    let total = 0;
    for (const p of phrases) {
        if (!p || typeof p.speaker !== 'number' || !Number.isFinite(p.durationMilliseconds)) continue;
        time.set(p.speaker, (time.get(p.speaker) ?? 0) + Math.max(0, p.durationMilliseconds));
        total += Math.max(0, p.durationMilliseconds);
    }
    if (total <= 0 || time.size < FOLD_MIN_CLUSTERS) return body;
    const major = new Set([...time].filter(([, t]) => t / total >= MINOR_SPEAKER_SHARE).map(([id]) => id));
    if (major.size === 0 || time.size - major.size < FOLD_MIN_MINOR) return body;
    type Ph = (typeof phrases)[number];
    // Major phrases by start time; a minor phrase binary-searches its window instead of scanning the whole response.
    const majors = phrases.filter((p): p is Ph => !!p && typeof p.speaker === 'number' && major.has(p.speaker)
        && Number.isFinite(p.offsetMilliseconds) && Number.isFinite(p.durationMilliseconds))
        .sort((x, y) => x.offsetMilliseconds - y.offsetMilliseconds);
    const maxDur = majors.reduce((m, q) => Math.max(m, q.durationMilliseconds), 0);
    const firstStartingAfter = (t: number): number => { let lo = 0, hi = majors.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (majors[mid].offsetMilliseconds <= t) lo = mid + 1; else hi = mid; } return lo; };
    const out = phrases.map((p) => {
        if (!p || typeof p.speaker !== 'number' || major.has(p.speaker)) return p;
        const start = p.offsetMilliseconds, end = p.offsetMilliseconds + p.durationMilliseconds;
        const near = new Set<number>();
        let examined = 0, overflow = false;
        // Every major phrase starting no later than `end + gap` and (start + duration) no earlier than `start - gap`.
        for (let j = firstStartingAfter(end + FOLD_MAX_GAP_MS) - 1; j >= 0 && near.size < 2; j--) {
            const q = majors[j];
            if (q.offsetMilliseconds + maxDur < start - FOLD_MAX_GAP_MS) break;
            if (++examined > FOLD_MAX_CANDIDATES) { overflow = true; break; }
            if (q.offsetMilliseconds + q.durationMilliseconds >= start - FOLD_MAX_GAP_MS) near.add(q.speaker as number);
        }
        const { speaker: _drop, ...rest } = p;
        void _drop;
        return !overflow && near.size === 1 ? { ...rest, speaker: [...near][0] } : rest;
    });
    return { ...body, phrases: out };
}

/** The phrase's well-formed word timing, when it has any. */
function wordsOf(p: { words?: { text: string; offsetMilliseconds: number; durationMilliseconds: number }[] }): { words?: { text: string; startMs: number; endMs: number }[] } {
    const words = (Array.isArray(p.words) ? p.words : [])
        .filter((w) => w && typeof w.text === 'string' && Number.isFinite(w.offsetMilliseconds) && Number.isFinite(w.durationMilliseconds) && w.durationMilliseconds >= 0)
        .map((w) => ({ text: w.text, startMs: Math.round(w.offsetMilliseconds), endMs: Math.round(w.offsetMilliseconds + w.durationMilliseconds) }));
    return words.length > 0 ? { words } : {};
}

/**
 * Map a verified Fast Transcription response (plan §A) to the canonical
 * `DiarizationResult`. Azure speaker ids are 1-based already → `Speaker N`
 * matches the UX convention shared with the Deepgram/Whisper paths.
 */
export function parseFastTranscription(body: FastTranscriptionResponse): Result<DiarizationResult> {
    const rawPhrases = body.phrases;
    if (!rawPhrases || !Array.isArray(rawPhrases) || rawPhrases.length === 0) {
        return err('no-phrases');
    }

    // Provider payload is untrusted (M4): keep only well-formed phrases —
    // finite non-negative timestamps + non-empty text. All malformed → error.
    const phrases = rawPhrases.filter((p) =>
        p && typeof p.text === 'string' && p.text.length > 0
        && Number.isFinite(p.offsetMilliseconds) && p.offsetMilliseconds >= 0
        && Number.isFinite(p.durationMilliseconds) && p.durationMilliseconds >= 0,
    );
    if (phrases.length === 0) return err('no-phrases');

    const segments: LabelledTimedSegment[] = phrases.map((p, idx) => ({
        startMs: Math.round(p.offsetMilliseconds),
        endMs: Math.round(p.offsetMilliseconds + p.durationMilliseconds),
        text: p.text,
        id: idx,
        speaker: typeof p.speaker === 'number' && Number.isFinite(p.speaker)
            ? `Speaker ${p.speaker}`
            : undefined,
        ...wordsOf(p),
    }));

    const seen = new Set<string>();
    const speakers: string[] = [];
    for (const s of segments) {
        if (s.speaker && !seen.has(s.speaker)) { seen.add(s.speaker); speakers.push(s.speaker); }
    }

    const detectedLanguage = phrases.find((p) => p.locale)?.locale ?? 'und';
    const durationMs = body.durationMilliseconds
        ?? (segments.length > 0 ? segments[segments.length - 1].endMs : 0);
    const text = body.combinedPhrases?.[0]?.text ?? phrases.map((p) => p.text).join(' ');

    const labelled: LabelledTimedTranscript = {
        text,
        segments,
        // Real provider timestamps — same preview-eligibility semantics as the
        // Whisper/Deepgram value (the union member means "real timestamps").
        timestampSource: 'whisper-verbose-json',
        durationMs,
        languageCode: detectedLanguage,
        speakers,
    };

    return ok({
        labelled,
        transcriptText: text,
        durationSec: durationMs / 1000,
        detectedLanguage,
        provider: 'azure-speech',
        // Azure Speech billing is account-level; no per-request price is
        // computed (plan M6 — typed 'unknown', frontmatter omits usd).
        cost: { kind: 'unknown' },
    });
}

/** Production factory (parity with `createDeepgramProvider`). */
export function createAzureSpeechDiarizationProvider(plugin: AIOrganiserPlugin): AzureSpeechDiarizationAdapter {
    return new AzureSpeechDiarizationAdapter(plugin);
}
