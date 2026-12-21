/**
 * Executive-summary consistency (slide-designer-framework plan §4.7).
 *
 * With a summary slide present, code checks that each summary line maps to a body slide
 * (ES-UNMAPPED), that every figure in a line appears on a slide it maps to (ES-NUMBER-ABSENT),
 * and that no body section is left unmentioned (ES-GAP). Thresholds live in
 * `data/slide-check-thresholds.json`; findings start `shadow`. Precision first: when the deck
 * has no recognisable summary slide the check returns nothing. Pure module, never throws.
 */
import { logger } from '../../utils/logger';
import type { Finding, PassVerdict } from './findings';
import type { ConsultantStoryboard, StoryboardSlide } from './consultantStoryboard';
import { SLIDE_CHECK_THRESHOLDS, codeFinding, contentWords, extractQuantities, namedEntities, splitSentences } from './slideDefects';
import type { ParsedQuantity } from './slideDefects';

const SUMMARY_TITLE_RE = /\b(?:executive summary|at a glance|summary)\b/i;

/** The summary slide: the first of the opening slides whose title reads as a summary. */
function findSummarySlide(storyboard: ConsultantStoryboard): StoryboardSlide | undefined {
    return storyboard.slides.find((s, i) => SUMMARY_TITLE_RE.test(s.action_title) && (i < 3 || s.role === 'context'));
}

function slideText(s: StoryboardSlide): string {
    return `${s.action_title}\n${s.core_message}`;
}

function sameNumber(a: ParsedQuantity, b: ParsedQuantity): boolean {
    return Math.abs(a.value - b.value) <= Math.max(a.tol, b.tol) + 1e-9 * Math.max(1, Math.abs(a.value));
}

function citesId(line: string, id: string): boolean {
    return new RegExp(`(?:^|[^\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(line);
}

/** A line maps to a slide when it cites its id, or shares enough content words and a number or name. */
function lineMapsTo(line: string, slide: StoryboardSlide): boolean {
    if (citesId(line, slide.id)) return true;
    const { minSharedContentWords, minSharedNumberOrEntity } = SLIDE_CHECK_THRESHOLDS.execSummary;
    const text = slideText(slide);
    const lineWords = contentWords(line);
    const shared = [...contentWords(text)].filter((w) => lineWords.has(w)).length;
    if (shared < minSharedContentWords) return false;
    const lineNums = extractQuantities(line).filter((q) => !q.yearLike);
    const slideNums = extractQuantities(text).filter((q) => !q.yearLike);
    const sharedNums = lineNums.filter((a) => slideNums.some((b) => sameNumber(a, b))).length;
    const slideNames = namedEntities(text);
    const sharedNames = [...namedEntities(line)].filter((n) => slideNames.has(n)).length;
    return sharedNums + sharedNames >= minSharedNumberOrEntity;
}

export interface ExecSummaryResult {
    readonly findings: Finding[];
    readonly passes: PassVerdict[];
}

/** ES-UNMAPPED, ES-NUMBER-ABSENT and ES-GAP over a storyboard's summary slide. */
export function runExecSummaryCheck(storyboard: ConsultantStoryboard): ExecSummaryResult {
    try {
        const summary = findSummarySlide(storyboard);
        if (!summary) return { findings: [], passes: [] };
        const findings: Finding[] = [];
        const passes: PassVerdict[] = [];
        const body = storyboard.slides.filter((s) => s.id !== summary.id);
        const lines = splitSentences(summary.core_message);
        const mentioned = new Set<string>();
        let unmapped = 0;
        let absent = 0;
        lines.forEach((line, li) => {
            const path = `core_message.${li}`;
            const mapped = body.filter((s) => lineMapsTo(line, s));
            if (mapped.length === 0) {
                findings.push(codeFinding('ES-UNMAPPED', `ES-UNMAPPED:${summary.id}:${unmapped++}`, { slideId: summary.id, path },
                    'storyboard', `Summary line "${line}" does not map to any body slide.`, 'storyline'));
                return;
            }
            passes.push({ predicate: 'ES-UNMAPPED', subject: { slideId: summary.id, path } });
            mapped.forEach((s) => mentioned.add(s.id));
            const mappedNums = mapped.flatMap((s) => extractQuantities(slideText(s)));
            for (const q of extractQuantities(line)) {
                if (q.yearLike) continue;
                const subject = { slideId: summary.id, path, occurrence: q.raw, relatedSlideIds: mapped.map((s) => s.id) };
                if (mappedNums.some((b) => sameNumber(q, b))) passes.push({ predicate: 'ES-NUMBER-ABSENT', subject });
                else {
                    findings.push(codeFinding('ES-NUMBER-ABSENT', `ES-NUMBER-ABSENT:${summary.id}:${absent++}`, subject,
                        'storyboard', `Summary figure ${q.raw} does not appear on the slides its line maps to.`, 'storyline'));
                }
            }
        });
        let gaps = 0;
        for (const section of storyboard.sections ?? []) {
            if (section.slide_ids.includes(summary.id)) continue;
            const subject = { slideId: summary.id, path: `sections.${section.label}`, relatedSlideIds: section.slide_ids };
            if (section.slide_ids.some((id) => mentioned.has(id))) passes.push({ predicate: 'ES-GAP', subject });
            else {
                findings.push(codeFinding('ES-GAP', `ES-GAP:${summary.id}:${gaps++}`, subject,
                    'storyboard', `No summary line mentions the section "${section.label}".`, 'storyline'));
            }
        }
        return { findings, passes };
    } catch (e) {
        logger.debug('Presentation', `exec-summary-check-skipped: ${e instanceof Error ? e.message : String(e)}`);
        return { findings: [], passes: [] };
    }
}
