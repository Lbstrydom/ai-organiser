/**
 * Speaker name suggestions from the conversation (voice-memory Phase 1).
 *
 * After an ACOUSTIC diarization (Deepgram / Azure Speech) one LLM call
 * proposes a name per `Speaker N` label from what people say. A suggestion
 * survives only if its quote appears verbatim in the transcript near the
 * stated time and contains the name (deterministic grounding). Text only,
 * no audio, no biometrics. Default off; callers gate on the setting.
 */

import type AIOrganiserPlugin from '../../main';
import { summarizeText, pluginContext } from '../llmFacade';
import { withBusyIndicator } from '../../utils/busyIndicator';
import type { SummarizeOptions } from '../types';
import type { LabelledTimedTranscript } from '../transcriptTypes';
import { ok, err, type Result } from '../../core/result';
import { logger } from '../../utils/logger';
import { buildSpeakerNamePrompt, type PromptUtterance } from './speakerNamePrompt';

export type SuggestionBasis = 'self-introduced' | 'addressed';

export interface SpeakerNameSuggestion {
    label: string;
    name: string;
    basis: SuggestionBasis;
    /** Verbatim line fragment that mentions the name. */
    quote: string;
    atMs: number;
}

/** Budget: first minutes of talk plus every utterance that names someone. */
const HEAD_WINDOW_MS = 3 * 60 * 1000;
const MAX_PROMPT_CHARS = 24_000;
/** How far (ms) a quote may sit from the time the model reported. */
const GROUNDING_WINDOW_MS = 30_000;
const MAX_NAME_CHARS = 60;

/** Output budget scales with the speaker count (one short JSON row each). */
function suggestionOptions(speakerCount: number): SummarizeOptions {
    return {
        maxTokens: Math.min(8192, 512 + 160 * speakerCount),
        disableThinking: true,
        timeoutMs: 60_000,
    };
}

/** A suggestion as the review panel shows it. */
export interface SpeakerHint {
    name: string;
    quote: string;
    atMs: number;
    source: 'conversation';
}

const BASES: ReadonlySet<string> = new Set(['self-introduced', 'addressed']);

/** A recognisable first-person introduction directly before the name. */
function selfIntroduces(quote: string, name: string): boolean {
    const q = normalise(quote);
    const n = normalise(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b(?:i'?m|i am|my name is|this is|it'?s|call me)\\s+${n}\\b`).test(q);
}

/** Acoustic lanes only: Whisper's labels are text guesses, not speaker segments. */
export function isAcousticProvider(provider: string | undefined): boolean {
    return provider === 'deepgram' || provider === 'azure-speech';
}

function normalise(s: string): string {
    return s.toLowerCase().replace(/\s+/g, ' ').replace(/[“”"']/g, '').trim();
}

/** Pick the utterances worth sending: opening minutes + lines that mention a name or a participant. */
export function selectPromptUtterances(
    labelled: LabelledTimedTranscript,
    participants: string[]
): PromptUtterance[] {
    const lowered = participants.map((p) => p.toLowerCase()).filter(Boolean);
    const nameLike = /\b(?:i'?m|i am|my name is|this is|thanks|thank you|hi|hello|hey|over to|ask|call(?:ing)?)\b|\b[A-Z][a-zà-ÿ]{2,}\b/;
    const segs = labelled.segments;
    const wanted = new Set<number>();
    segs.forEach((seg, i) => {
        if (!seg.speaker || !seg.text?.trim()) return;
        const text = seg.text.trim();
        const inHead = seg.startMs <= HEAD_WINDOW_MS;
        const mentionsParticipant = lowered.some((p) => text.toLowerCase().includes(p));
        if (!inHead && !mentionsParticipant && !nameLike.test(text)) return;
        wanted.add(i);
        // Keep the next different-speaker turn, so "who answers" is never hidden.
        const nextIdx = segs.findIndex((s, k) => k > i && s.speaker && s.speaker !== seg.speaker && !!s.text?.trim());
        if (nextIdx >= 0) wanted.add(nextIdx);
    });
    const picked: PromptUtterance[] = [];
    let chars = 0;
    for (const i of [...wanted].sort((a, b) => a - b)) {
        const seg = segs[i];
        const text = seg.text.trim();
        chars += text.length + 24;
        if (chars > MAX_PROMPT_CHARS) break;
        picked.push({ label: seg.speaker as string, atMs: seg.startMs, text });
    }
    return picked;
}

interface RawSuggestion {
    label?: unknown;
    name?: unknown;
    basis?: unknown;
    quote?: unknown;
    atMs?: unknown;
}

/** Pull the JSON object out of a model reply (tolerates code fences / prose). */
export function parseSuggestionPayload(content: string): RawSuggestion[] | null {
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
        const parsed: unknown = JSON.parse(content.slice(start, end + 1));
        if (!parsed || typeof parsed !== 'object') return null;
        const list = (parsed as { suggestions?: unknown }).suggestions;
        if (!Array.isArray(list)) return null;
        // Row boundary: keep only plain objects; one bad row never drops the rest.
        return list.filter(
            (r): r is RawSuggestion => !!r && typeof r === 'object' && !Array.isArray(r)
        );
    } catch {
        return null;
    }
}

/**
 * Does the evidence at segment `i` support giving the name to `label`?
 *  - self-introduced: the quote is said by that label AND reads as a
 *    first-person introduction of the name ("I'm Anna").
 *  - addressed: the quote is said by someone else and the next turn by a
 *    different speaker than the quoter is this label.
 * Anything else (a name mentioned about someone) is never accepted.
 */
function attributes(
    segments: LabelledTimedTranscript['segments'],
    i: number,
    basis: SuggestionBasis,
    label: string,
    name: string,
    quote: string
): boolean {
    const quoter = segments[i].speaker;
    if (basis === 'self-introduced') return quoter === label && selfIntroduces(quote, name);
    if (quoter === label) return false;
    const next = segments.slice(i + 1).find((s) => s.speaker && s.speaker !== quoter);
    return next?.speaker === label;
}

/**
 * Keep only suggestions whose quote is present verbatim in a transcript line
 * near the reported time, that contains the name, for a known label. A name
 * claimed by two labels, or two names for one label, drops those entries.
 * Schema degrades: bad rows are dropped, never thrown.
 */
export function groundSuggestions(
    raw: RawSuggestion[],
    labelled: LabelledTimedTranscript
): SpeakerNameSuggestion[] {
    const labels = new Set(labelled.speakers);
    const kept: SpeakerNameSuggestion[] = [];
    for (const r of raw) {
        if (typeof r.label !== 'string' || typeof r.name !== 'string' || typeof r.quote !== 'string') continue;
        if (!labels.has(r.label)) continue;
        const name = r.name.trim();
        const quote = r.quote.trim();
        if (!name || name.length > MAX_NAME_CHARS || !quote) continue;
        if (typeof r.basis !== 'string' || !BASES.has(r.basis)) continue;
        const atMs = typeof r.atMs === 'number' && Number.isFinite(r.atMs) ? r.atMs : NaN;
        if (Number.isNaN(atMs)) continue;
        const nq = normalise(quote);
        if (!nq.includes(normalise(name))) continue;
        const basis = r.basis as SuggestionBasis;
        const grounded = labelled.segments.some((seg, i) => {
            if (Math.abs(seg.startMs - atMs) > GROUNDING_WINDOW_MS) return false;
            if (!normalise(seg.text).includes(nq)) return false;
            return attributes(labelled.segments, i, basis, r.label as string, name, quote);
        });
        if (!grounded) continue;
        kept.push({ label: r.label, name, basis: r.basis as SuggestionBasis, quote, atMs });
    }
    // One name per label, one label per name: conflicts drop every party.
    const byLabel = new Map<string, SpeakerNameSuggestion[]>();
    const byName = new Map<string, SpeakerNameSuggestion[]>();
    for (const s of kept) {
        byLabel.set(s.label, [...(byLabel.get(s.label) ?? []), s]);
        const key = s.name.toLowerCase();
        byName.set(key, [...(byName.get(key) ?? []), s]);
    }
    return kept.filter((s) => {
        const sameLabel = byLabel.get(s.label) ?? [];
        const sameName = byName.get(s.name.toLowerCase()) ?? [];
        const labelNames = new Set(sameLabel.map((x) => x.name.toLowerCase()));
        const nameLabels = new Set(sameName.map((x) => x.label));
        return labelNames.size === 1 && nameLabels.size === 1;
    });
}

/**
 * Ask the configured main LLM for name suggestions. Returns `Result`; any
 * failure is a quiet `err` the host ignores (the panel just shows no chips).
 */
export async function suggestSpeakerNames(
    plugin: AIOrganiserPlugin,
    labelled: LabelledTimedTranscript,
    participants: string[],
    signal?: AbortSignal
): Promise<Result<SpeakerNameSuggestion[]>> {
    try {
        if (labelled.speakers.length < 2) return ok([]);
        const utterances = selectPromptUtterances(labelled, participants);
        if (utterances.length === 0) return ok([]);
        const prompt = buildSpeakerNamePrompt(utterances, labelled.speakers, participants);
        const options = { ...suggestionOptions(labelled.speakers.length), ...(signal ? { signal } : {}) };
        const response = await withBusyIndicator(plugin, () =>
            summarizeText(pluginContext(plugin), prompt, options)
        );
        if (!response.success || !response.content) {
            return err(response.error || 'no-response');
        }
        const raw = parseSuggestionPayload(response.content);
        // Unparseable (e.g. truncated) is a failure, not "no suggestions".
        if (raw === null) return err('unparseable-response');
        return ok(groundSuggestions(raw, labelled));
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        logger.warn('SpeakerNames', `suggestion failed: ${message}`);
        return err(message);
    }
}

/**
 * Host entry point: returns panel hints keyed by speaker label.
 *
 * Returns `{}` WITHOUT calling the LLM when the setting is off or the
 * provider is not acoustic, so an off setting is byte-identical to before.
 */
export async function collectSpeakerHints(
    plugin: AIOrganiserPlugin,
    provider: string | undefined,
    labelled: LabelledTimedTranscript,
    participants: string[]
): Promise<Record<string, SpeakerHint>> {
    if (plugin.settings.suggestSpeakerNamesFromConversation !== true) return {};
    if (!isAcousticProvider(provider)) return {};
    const result = await suggestSpeakerNames(plugin, labelled, participants);
    if (!result.ok) return {};
    const hints: Record<string, SpeakerHint> = {};
    for (const s of result.value) {
        hints[s.label] = { name: s.name, quote: s.quote, atMs: s.atMs, source: 'conversation' };
    }
    return hints;
}
