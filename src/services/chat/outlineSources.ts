/**
 * What an outline is written from: the open note and the attached sources, cleaned, each once, within the model's budget. A source that
 * does not fit is named, so the outline step can say that only part of it was read. Pure.
 */
import type { EvidenceSpan } from '../presentationIr/consultantStoryboard';
import { buildSourceCatalog } from '../presentationIr/evidenceCatalog';
import { outlineSourceText } from '../presentationIr/outlineSourceText';
import type { LeftOut } from '../presentationIr/outlineCoverage';
import type { Translations } from '../../i18n/types';
import type { PromptSource } from './presentationTypes';
import { allocateBudget } from './presentationSourceBudget';

const NAMES_SHOWN = 6;
const CUT_MARK = /\s*\[Content truncated\.\.\.\]\s*$/;
export const OPEN_NOTE = 'active note';

export interface OutlineSources {
    readonly catalog: EvidenceSpan[];
    /** The refs of the sources that were read only in part (`OPEN_NOTE` for the open note). */
    readonly cut: readonly string[];
}

export function gatherOutlineSources(openNote: string | undefined, attached: readonly PromptSource[], maxTotalChars: number, firstId = 1): OutlineSources {
    const note = openNote ? outlineSourceText(openNote).trim() : '';
    // The open note stays the open note when it is attached as well
    const seen = new Set<string>([note]);
    const clean = attached
        .map((s) => ({ ...s, content: outlineSourceText(s.content, s.kind === 'note' ? s.ref : undefined).trim() }))
        .filter((s) => { if (s.content === '' || seen.has(s.content)) return false; seen.add(s.content); return true; });
    if (note) clean.push({ kind: 'note', ref: OPEN_NOTE, content: note } as PromptSource);
    // The open note is last in line to be shortened, and first to be read. The budget keeps the order, and a text that fits as it is.
    const fitted = allocateBudget(clean, maxTotalChars).map((s, i) => ({ ref: s.ref, whole: s.content === clean[i].content, content: s.content }));
    const own = fitted.filter((s) => s.ref === OPEN_NOTE);
    const ordered = [...own, ...fitted.filter((s) => s.ref !== OPEN_NOTE)].map((s) => (s.whole ? s : { ...s, content: s.content.replace(CUT_MARK, '') }));
    const { spans, leftOut } = buildSourceCatalog(ordered, { maxTotalChars, firstId });
    return { catalog: spans, cut: [...new Set([...ordered.filter((s) => !s.whole).map((s) => s.ref), ...leftOut.map((l) => l.ref)])] };
}

type OutlineStrings = Translations['modals']['unifiedChat'];
const listed = (names: readonly string[], t: OutlineStrings): string =>
    names.length > NAMES_SHOWN ? `${names.slice(0, NAMES_SHOWN).join(', ')} ${t.outlineAndMore.replace('{n}', String(names.length - NAMES_SHOWN))}` : names.join(', ');

/** The line that names what was read only in part; '' when all was read. */
export function cutLine(cut: readonly string[], t: OutlineStrings): string {
    if (cut.length === 0) return '';
    return t.outlineSourceCut.replace('{names}', () => listed(cut.map((ref) => sourceName(ref, t)), t));
}
const sourceName = (ref: string, t: OutlineStrings): string => (ref === OPEN_NOTE ? t.outlineOpenNote : (ref.split('/').pop() ?? ref).replace(/\.md$/, ''));

/** The line that names what a summary leaves out; '' when nothing is missing. */
export function leftOutLine(leftOut: readonly LeftOut[], t: OutlineStrings): string {
    if (leftOut.length === 0) return '';
    const shown = (l: LeftOut): string => (l.source ? sourceName(l.name, t) : l.name);
    const names = leftOut.map((l) => (l.points
        ? t.outlineLeftOutPoints.replace('{n}', String(l.points.missing)).replace('{of}', String(l.points.of)).replace('{name}', () => shown(l)) : shown(l)));
    return t.outlineLeftOut.replace('{names}', () => listed(names, t));
}
