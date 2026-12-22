/**
 * What of a source a summary outline left out, found by code: the source's sections, and the points of a list in them, against the
 * words on the slides. A help for the person, not a verdict: it names what they may want back. Pure.
 */
import { matterWordsOf } from '../meetingPipeline/heldTalk';
import { sameWord } from '../meetingPipeline/execBriefFigure';
import type { ConsultantStoryboard, EvidenceSpan, StoryboardSlide } from './consultantStoryboard';

export interface LeftOut {
    /** The section's own name */
    readonly name: string;
    /** Set when only some points of the section are missing */
    readonly points?: { readonly missing: number; readonly of: number };
}

/** A point is told when at least this share of its words of substance stands on one slide. */
const POINT_SHARE = 0.4;
/** Below this share of told points in the whole source, words say nothing (another language): citations decide. */
const WORDS_USABLE = 0.15;
const ACTIONS = /^(?:actions?|action items|next steps|asked of you)$/i;
const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;

interface Section { name: string; points: Array<{ words: string[]; spanIds: string[] }> }

function sectionsOf(catalog: readonly EvidenceSpan[]): Section[] {
    const byKey = new Map<string, Section>();
    for (const span of catalog) {
        if (!span.section) continue;
        // Actions grouped by person are one list to a reader, whoever they are for
        const names = span.section.split(' / ');
        const list = names.findIndex((n) => ACTIONS.test(n));
        const own = list >= 0 ? names.slice(0, list + 1) : names;
        const key = `${span.source_ref}\u0000${own.join(' / ')}`;
        const s: Section = byKey.get(key) ?? { name: own[own.length - 1], points: [] };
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

const slideText = (s: StoryboardSlide): string => `${s.action_title}\n${s.core_message}\n${JSON.stringify(s.points ?? '')}\n${JSON.stringify(s.visual_data)}`;

/** The sections, and points of them, that no slide tells. In the order of the source. */
export function leftOutOf(catalog: readonly EvidenceSpan[], storyboard: ConsultantStoryboard): LeftOut[] {
    const sections = sectionsOf(catalog);
    const slides = storyboard.slides.map((s) => matterWordsOf(slideText(s)));
    const cited = new Set(storyboard.slides.flatMap((s) => s.evidence_span_ids));
    // Each word of the source is looked up once, so a long source stays quick
    const where = new Map<string, boolean[]>();
    const slidesWith = (w: string): boolean[] => {
        let on = where.get(w);
        if (!on) { on = slides.map((ws) => ws.some((x) => sameWord(w, x))); where.set(w, on); }
        return on;
    };
    const told = (words: readonly string[]): boolean => {
        const hits = words.map(slidesWith);
        return slides.some((_, i) => hits.filter((h) => h[i]).length >= Math.max(1, words.length * POINT_SHARE));
    };
    const marks = sections.map((s) => s.points.map((p) => told(p.words)));
    const all = marks.flat();
    const byWords = all.length === 0 || all.filter(Boolean).length / all.length >= WORDS_USABLE;
    return sections.flatMap((s, i) => {
        // A cited span may hold several points, so a citation speaks for the section, never for one point
        if (!byWords) return s.points.some((p) => p.spanIds.some((id) => cited.has(id))) ? [] : [{ name: s.name }];
        const seen = marks[i];
        const missing = seen.filter((x) => !x).length;
        if (missing === 0) return [];
        return missing === s.points.length ? [{ name: s.name }] : [{ name: s.name, points: { missing, of: s.points.length } }];
    });
}
