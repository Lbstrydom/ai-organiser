/**
 * A meeting's agenda compared with the talk (pure): for each point, whether it was settled, left open or not discussed. The model
 * answers with words of the agenda and a passage number; code keeps only words that stand in the agenda, and quotes the talk itself.
 */
import { err, ok, type Result } from '../../../core/result';
import { answerJson } from './documentPictures';
import { escapeData, type Passage } from './documentLinks';
import type { ReadDocument } from './documentTypes';

/** `taken-on`: agreed that someone does it after the meeting. Apart from `settled`, because a point is not finished by promising it. */
export type AgendaState = 'settled' | 'taken-on' | 'open' | 'not-discussed' | 'unsure';
export interface AgendaPoint {
    /** Copied from the agenda */
    words: string;
    state: AgendaState;
    /** Where in the talk, for a point that was talked about */
    said?: { at: number; text: string };
}
export interface AgendaResult { points: AgendaPoint[]; leftOut: number }

export const MAX_AGENDA_POINTS = 40;
export const MAX_AGENDA_REQUEST_CHARS = 200_000;
export const AGENDA_ANSWER_TOKENS = 5_000;
const MIN_WORDS = 2;
const MAX_WORDS_CHARS = 300;

export const agendaText = (document: ReadDocument): string =>
    document.places.flatMap((p) => [p.title, ...p.parts.filter((x) => !x.isTitle && x.kind !== 'notes').map((x) => x.text)]).filter((t) => t.trim() !== '').join('\n');

export const talkData = (passages: readonly Passage[]): string => passages.map((p) => `${p.id} ${escapeData(p.text)}`).join('\n');
/** As `escapeData`, but the agenda keeps its lines: a point is a line. */
export const agendaData = (text: string): string => text.split('\n').map(escapeData).join('\n');

const plain = (s: string): string => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const STATES: Readonly<Record<string, AgendaState>> = { settled: 'settled', 'taken on': 'taken-on', open: 'open', 'not discussed': 'not-discussed' };

export function parseAgendaAnswer(content: string, passages: readonly Passage[], document: ReadDocument): Result<AgendaResult> {
    const json = answerJson(content) as { points?: unknown } | null;
    if (!json || !Array.isArray(json.points)) return err('meeting-docs-find-failed');
    const source = plain(agendaText(document));
    const byId = new Map(passages.map((p) => [p.id, p]));
    const points: AgendaPoint[] = [];
    const seen = new Set<string>();
    let leftOut = 0;
    for (const entry of json.points) {
        const { words, state, t } = (entry ?? {}) as { words?: unknown; state?: unknown; t?: unknown };
        const text = typeof words === 'string' ? words.replace(/\s+/g, ' ').trim() : '';
        const key = plain(text);
        // Words the agenda does not have would put a point into the note that nobody wrote.
        if (text.length > MAX_WORDS_CHARS || key.trim().split(' ').length < MIN_WORDS || !source.includes(key)) { leftOut++; continue; }
        if (seen.has(key) || points.length >= MAX_AGENDA_POINTS) continue;
        seen.add(key);
        let at = typeof state === 'string' ? STATES[state.toLowerCase()] ?? 'unsure' : 'unsure';
        const passage = typeof t === 'string' ? byId.get(t) : undefined;
        // A state that says it was talked about cannot be checked without its place in the talk, so it is not stated.
        const talked = at === 'settled' || at === 'taken-on' || at === 'open';
        if (talked && !passage) at = 'unsure';
        points.push({ words: text, state: at, ...(talked && passage ? { said: { at: passage.at, text: passage.text } } : {}) });
    }
    return ok({ points, leftOut });
}
