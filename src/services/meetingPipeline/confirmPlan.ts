/**
 * What Confirm does to a finished note that has an added transcript: nothing, correct words in it, or write its summary again. It is
 * decided against what the note was last made with, never against what was stored last: after a write that failed, the next Confirm still
 * sees what is missing. Pure.
 */
import type { AddedTranscript } from './addedTranscript';
import type { CorrectionRule } from './transcriptCorrections';
import { isGenericSpeaker } from './speakerLabels';

/** What a note was last made with. `fixes`: the spellings for the whole meeting that are in it. The two hashes cover everything else. */
export interface Applied { namesSha256: string; restSha256: string; fixes: CorrectionRule[] }

export type RewriteReason = 'first-time' | 'names' | 'lines' | 'taken-away' | 'overlap';
export type ConfirmPlan =
    | { do: 'nothing' }
    | { do: 'correct'; fixes: CorrectionRule[] }
    /** `gone`: spellings the note has that are not wanted any more */
    | { do: 'rewrite'; reason: RewriteReason; gone: CorrectionRule[] };

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Hashed: the speakers as they are called, and who was there. */
export const namesText = (labels: readonly { label: string; name: string }[], present: readonly string[]): string =>
    JSON.stringify([labels.filter((l) => isGenericSpeaker(l.label)).map((l) => [l.label, l.name]).sort((a, b) => order(a[0], b[0])), [...new Set(present)].sort(order)]);
/** Hashed: everything that was ticked except the spellings for the whole meeting. The corrections list in the settings is not part of it. */
export const restText = (a: AddedTranscript): string => JSON.stringify([a.transcriptSha256, a.fixes.filter((f) => f.in).map((f) => [f.in!.at, f.in!.nth ?? 1, f.from, f.to]), a.splits.map((s) => [s.in.at, s.in.nth ?? 1, s.label, s.speaker]), a.lines]);
export const wholeFixes = (a: Pick<AddedTranscript, 'fixes'>): CorrectionRule[] => a.fixes.filter((f) => !f.in).map(({ from, to }) => ({ from, to }));

const words = (r: CorrectionRule): string[] => `${r.from} ${r.to}`.normalize('NFC').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w !== '');
const key = (r: CorrectionRule): string => JSON.stringify([r.from.toLowerCase(), r.to]);

/** `applied` undefined: not known. `namesStale`: the note was made with another answer. */
export function planConfirm(applied: Applied | undefined, next: Applied, namesStale: boolean): ConfirmPlan {
    const want = new Set(next.fixes.map(key));
    const gone = (applied?.fixes ?? []).filter((f) => !want.has(key(f)));
    const rewrite = (reason: RewriteReason): ConfirmPlan => ({ do: 'rewrite', reason, gone });
    if (!applied) return rewrite('first-time');
    if (namesStale || applied.namesSha256 !== next.namesSha256) return rewrite('names');
    if (applied.restSha256 !== next.restSha256) return rewrite('lines');
    if (gone.length > 0) return rewrite('taken-away');
    const has = new Set(applied.fixes.map(key));
    const fixes = next.fixes.filter((f) => !has.has(key(f)));
    if (fixes.length === 0) return { do: 'nothing' };
    // One after the other would not give what all at once gives.
    const used = new Set(applied.fixes.flatMap(words));
    const twice = (f: CorrectionRule): boolean => { const w = words(f); return new Set(w).size < w.length; };
    // One that makes a word another one corrects: doing it again after an interruption would not give the same.
    const wrongs = fixes.flatMap((f) => [...new Set(words({ from: f.from, to: '' }))]);
    const wrong = new Set(wrongs);
    const chained = (f: CorrectionRule): boolean => words({ from: '', to: f.to }).some((w) => wrong.has(w));
    // Two that correct the same word: which one wins depends on their order.
    return wrong.size < wrongs.length || fixes.some((f) => twice(f) || chained(f) || words(f).some((w) => used.has(w))) ? rewrite('overlap') : { do: 'correct', fixes };
}
