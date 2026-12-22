/**
 * Dot-dash serializer (plan §2b): render a `ConsultantStoryboard` (+ its
 * structural-audit findings) as a human-readable storyline `.md` the user reviews
 * BEFORE any slides are designed — the consulting "storyline sign-off" gate.
 *
 * The HUMAN-EDITABLE surface is the prose (action titles `##`, supporting dot-dash
 * bullets). The MACHINE STATE (slide id, role, suggested_visual, the full
 * visual_data, evidence ids) rides in a hidden `<!-- aio-slide: {…} -->` anchor so
 * the round-trip parser reconstructs identity + evidence bindings even after heavy
 * editing (plan: provenance across the round-trip). The ⚠ Storyline check shows
 * the audit findings inline so the user reviews WITH the checks visible.
 */
import type { ConsultantStoryboard, StoryboardSlide } from './consultantStoryboard';
// Neutral, same-layer type import (audit M16 — no upward dependency on chat/).
import type { StructuralFinding } from './structuralAuditTypes';
import { DECK_LEVEL_KEY } from './structuralAuditTypes';
import { encodeAnchor, encodeMetaComment, SLIDE_ANCHOR } from './dotDashAnchor';
import type { OutlineKind } from './outlineKind';
import { outlineToMarkdownLines, singleLine } from './outlineItems';

function slideAnchor(slide: StoryboardSlide): string {
    // Compact machine state — id/role/visual + the full visual_data + evidence ids.
    // base64-encoded by encodeAnchor so a value containing `-->` can't break the
    // comment fence (audit H5/H9).
    return encodeAnchor({
        id: slide.id,
        role: slide.role,
        suggested_visual: slide.suggested_visual,
        evidence_span_ids: slide.evidence_span_ids,
        visual_data: slide.visual_data,
        // Content contract only: the visual that was asked for and could not be drawn, so the finding survives a reload.
        ...(slide.visual_dropped ? { visual_dropped: slide.visual_dropped } : {}),
    });
}

/**
 * Collapse newlines to spaces so a title / message / finding can't inject a new
 * `##` heading or `>`/`-` line that the parser would mis-split (audit H9). The
 * machine state rides the base64 anchor, so the human prose lines must stay single-line.
 */
function oneLine(s: string): string {
    // Defang HTML-comment tokens (audit H5) so a human field can't forge a hidden anchor.
    return singleLine(s);
}

/** The italic line under the thesis when the caller gives none (the saved note's wording). */
export const DEFAULT_OUTLINE_INTRO = '_Edit the titles and points below, then run **Create slides from this outline**, or click **Create slides** in the chat. To change a chart, say it in the chat (for example "make slide 3 a 2×2"). Leave the hidden lines in place: they hold the chart data._';

/**
 * Every finding in one collapsed callout at the end, so the outline itself reads cleanly.
 * Callout lines start with `>`, so the parser never reads them as a slide's points.
 */
function checkCallout(storyboard: ConsultantStoryboard, bySlide: SerializeOptions['bySlide']): string {
    const lines: string[] = [];
    for (const f of bySlide?.get(DECK_LEVEL_KEY) ?? []) lines.push(`> - Whole outline: ${oneLine(f.message)}`);
    storyboard.slides.forEach((slide, i) => {
        for (const f of bySlide?.get(slide.id) ?? []) lines.push(`> - Slide ${i + 1}: ${oneLine(f.message)}`);
    });
    const head = lines.length ? `> [!warning]- Outline check (${lines.length})` : '> [!success]- Outline check';
    return [head, ...(lines.length ? lines : ['> No issues found.'])].join('\n');
}

export interface SerializeOptions {
    /** Per-slide audit findings (slideId → findings), e.g. from `auditStoryboard().bySlide`. */
    bySlide?: ReadonlyMap<string, readonly StructuralFinding[]>;
    /** The italic line under the thesis: how to work with the outline where it is shown (chat or note). */
    intro?: string;
    /** A summary has no thesis: its line says what the sources come to. The parser reads both labels. */
    kind?: OutlineKind;
}

/**
 * Serialize a storyboard to the dot-dash `.md`. Pure (no fs). Round-trips with
 * `markdownToStoryboard`. No `#` title: the note's file name is its title.
 */
export function storyboardToMarkdown(storyboard: ConsultantStoryboard, options: SerializeOptions = {}): string {
    const out: string[] = [];
    out.push(`> **${options.kind === 'summarise' ? 'In one line' : 'Thesis'}:** ${oneLine(storyboard.thesis)}`);
    // Preserve the LLM's section groupings across the round-trip (renderer-gate MEDIUM —
    // they have no visible prose form, so they ride a hidden deck-level meta comment).
    if (storyboard.sections?.length) out.push(encodeMetaComment('aio-sections', storyboard.sections));
    out.push('');
    out.push(options.intro ?? DEFAULT_OUTLINE_INTRO);
    out.push('');

    for (const slide of storyboard.slides) {
        out.push(`## ${oneLine(slide.action_title)}`);
        out.push(slideAnchor(slide));
        out.push('');
        // Under the content contract every item is its own line, nested by indentation;
        // without items the slide's message is one line, as before.
        if (slide.points?.length) out.push(...outlineToMarkdownLines(slide.points));
        else out.push(`- ${oneLine(slide.core_message)}`);
        out.push(`> visual: ${slide.suggested_visual}`);
        out.push('');
    }
    out.push(checkCallout(storyboard, options.bySlide));
    return out.join('\n');
}

export { SLIDE_ANCHOR };
