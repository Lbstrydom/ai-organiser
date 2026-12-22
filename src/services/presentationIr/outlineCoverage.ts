/**
 * What of a source a summary outline left out, found by code: the source's sections, and the points of a list in them, against the
 * words on the slides. A help for the person, not a verdict: it names what they may want back. Pure.
 */
import { matterWordsOf } from '../meetingPipeline/heldTalk';
import { DOCS_HEADING } from '../meetingPipeline/meetingDocs/documentBlock';
import { sameWord } from '../meetingPipeline/execBriefFigure';
import type { ConsultantStoryboard, EvidenceSpan, StoryboardSlide } from './consultantStoryboard';

export interface LeftOut {
    /** The section's own name */
    readonly name: string;
    /** The name is a source's, not a heading's: the source has no headings. */
    readonly source?: true;
    /** Set when only some points of the section are missing */
    readonly points?: { readonly missing: number; readonly of: number };
}

/** A point is told when at least this share of its words of substance stands on one slide. */
const POINT_SHARE = 0.4;
/** When less than this share of the slides' own words stands in the source, words say nothing (another language): citations decide. */
const WORDS_USABLE = 0.35;
const ACTIONS = /^(?:actions?|action items|next steps|asked of you)$/i;
/** The meeting note's own check of its agenda: bookkeeping of the plugin, not a matter of the meeting. */
const BOOKKEEPING = DOCS_HEADING.replace(/^#+\s*/, '');
const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;

interface Section { name: string; source?: true; points: Array<{ words: string[]; spanIds: string[] }> }

/** The whole of a source without headings counts as one section, called after the source. */
function sectionsOf(catalog: readonly EvidenceSpan[]): Section[] {
    const headed = new Set(catalog.filter((s) => s.section).map((s) => s.source_ref));
    const byKey = new Map<string, Section>();
    for (const span of catalog) {
        const title = span.section || (headed.has(span.source_ref) ? '' : span.source_ref);
        if (!title) continue;
        // Actions grouped by person are one list to a reader, whoever they are for
        const names = span.section ? title.split(' / ') : [title];
        if (span.section && names.includes(BOOKKEEPING)) continue;
        const list = names.findIndex((n) => ACTIONS.test(n));
        const own = list >= 0 ? names.slice(0, list + 1) : names;
        const key = `${span.source_ref}\u0000${own.join(' / ')}`;
        const s: Section = byKey.get(key) ?? { name: own[own.length - 1], ...(span.section ? {} : { source: true as const }), points: [] };
        byKey.set(key, s);
        // A list gives a point per item with the lines under it; other text is one point. The headings at the top are no point.
        const lines = span.text.split('\n').filter((l) => l.trim() !== '' && !names.includes(l.trim()));
        const points: string[] = [];
        for (const line of lines) {
            if (LIST_ITEM.test(line) || points.length === 0) points.push(line);
            else points[points.length - 1] += ` ${line}`;
        }
        points.forEach((p, i) => {
            const words = matterWordsOf(p);
            const last = s.points[s.points.length - 1];
            // A long line runs on in the next span: still one point
            if (i === 0 && span.continues && last) { last.words.push(...words); last.spanIds.push(span.id); }
            else if (words.length > 0) s.points.push({ words, spanIds: [span.id] });
        });
    }
    return [...byKey.values()].filter((s) => s.points.length > 0);
}

/** Finds a word in a list by its first letter, so a long source against a long outline stays quick. */
function wordFinder(words: Iterable<string>): (w: string) => boolean {
    const byLetter = new Map<string, string[]>();
    for (const w of new Set(words)) {
        const list = byLetter.get(w[0]);
        if (list) list.push(w); else byLetter.set(w[0], [w]);
    }
    const known = new Map<string, boolean>();
    return (w) => {
        let is = known.get(w);
        if (is === undefined) { is = (byLetter.get(w[0]) ?? []).some((x) => sameWord(w, x)); known.set(w, is); }
        return is;
    };
}

const slideText = (s: StoryboardSlide): string => `${s.action_title}\n${s.core_message}\n${JSON.stringify(s.points ?? '')}\n${JSON.stringify(s.visual_data)}`;

/** The sections, and points of them, that no slide tells. In the order of the source. */
export function leftOutOf(catalog: readonly EvidenceSpan[], storyboard: ConsultantStoryboard): LeftOut[] {
    const sections = sectionsOf(catalog);
    const slides = storyboard.slides.map((s) => matterWordsOf(slideText(s)));
    const cited = new Set(storyboard.slides.flatMap((s) => s.evidence_span_ids));
    const onSlide = slides.map(wordFinder);
    const told = (words: readonly string[]): boolean => onSlide.some((has) => words.filter(has).length >= Math.max(1, words.length * POINT_SHARE));
    const marks = sections.map((s) => s.points.map((p) => told(p.words)));
    const own = [...new Set(slides.flat())];
    const byWords = own.filter(wordFinder(sections.flatMap((s) => s.points.flatMap((p) => p.words)))).length >= own.length * WORDS_USABLE;
    return sections.flatMap((s, i) => {
        const called = { name: s.name, ...(s.source ? { source: true as const } : {}) };
        // A cited span may hold several points, so a citation speaks for the section, never for one point
        if (!byWords) return s.points.some((p) => p.spanIds.some((id) => cited.has(id))) ? [] : [called];
        const seen = marks[i];
        const missing = seen.filter((x) => !x).length;
        if (missing === 0) return [];
        return missing === s.points.length ? [called] : [{ ...called, points: { missing, of: s.points.length } }];
    });
}
