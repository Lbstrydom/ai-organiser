/**
 * Storyboard generation prompts (plan Cluster A). The ONE message-deciding LLM
 * pass: turn the user's brief + the resolved evidence catalog into a
 * `ConsultantStoryboard` (action titles, MECE roles, evidence bindings, typed
 * visual_data). XML-structured per the repo prompt convention; the model MUST
 * cite real `evidence_span_id`s from the catalog and may invent NO numbers that
 * aren't in a cited span.
 */
import type { EvidenceSpan } from './consultantStoryboard';
import { STORYBOARD_SCHEMA_VERSION } from './consultantStoryboard';
import { buildVisualSelectionGuide } from './visualSelection';

export interface StoryboardPromptOptions {
    outputLanguage?: string;
    targetLength?: number;
    /**
     * The outline content contract (`outlineItems.ts`): each slide's support is a list of typed
     * lines in `points`, not a paragraph. Off (absent), the prompt is exactly as before.
     */
    outlineItems?: boolean;
}

/** The content contract, as the model is told it. One home: the draft and the revision prompts both use it. */
export const OUTLINE_ITEMS_RULES = `- SUPPORT AS ITEMS, not a paragraph. Give each slide "points": one item per line, each line one fact, step or action (never two joined). Start a line with a prefix when it is one of these kinds; a plain line is a point:
  "Figure: <number> — <what it measures>"            e.g. "Figure: 70% — of depots run over capacity"
      When the source states how the figure changed, put the change beside it, as stated: "Figure: 42% (+5 pts) — win rate", or both values: "Figure: 96% → 89% — on-time delivery".
  "Step: <step> — <optional detail>"                 e.g. "Step: Map the depots — two weeks"
  "Milestone: <when> — <what> [planned|current|done]" e.g. "Milestone: Mar 2027 — Pilot the northern depot [planned]"
  "Owner: <who> — <action>"   (or "Action: <action>" when no owner is stated)
  "Risk: <risk> — <optional mitigation>"
  "Option: <name> — <what it means>"
  "Pro: <argument for>" / "Con: <argument against>"
  An owner is its own line ("Owner: Procurement — Shortlist carriers"), never "…, owner X" inside another line. The lines ARE the slide's content: visual_data adds data the lines do not hold (a series, a matrix, a ranked chart) and never restates them; with only lines, use "visual_data":{"type":"bullets"}.
  A visual with no data of its own is drawn from the lines, so give it those lines: "stat-grid" needs "Figure:" lines, "process-flow" needs "Step:" lines, and a timeline, roadmap or dated plan is "process-flow" with one "Milestone:" line per date or phase the source states. Without them the slide is only text.
  Use a prefix ONLY when the line truly is that kind, and keep each slide to one kind where you can (a slide of steps, a slide of figures, a slide of actions); one plain point may introduce them. A caveat or condition is a point, never an Action. Nest a line under another ({"text":...,"children":[...]}) only for a real breakdown (a question into drivers into causes, a team into who reports to whom): at most 3 levels and 12 lines. 2 to 6 lines per slide; each line under ~90 characters.
- Do not write core_message: it is derived from the points.`;

const POINTS_EXAMPLE = `"points":[{"text":"Figure: 70% — of depots run over capacity"},{"text":"Step: Map the depots — two weeks"}]`;

/**
 * Break XML-ish envelope markers in untrusted content (audit H6/M20). A user
 * brief / evidence span / prior model output containing `</requirements>` etc.
 * could otherwise close a prompt section early and inject instructions. Inserting
 * a zero-width space after every `<` defangs the tag while staying human-readable
 * (mirrors `audioNarration`'s `neutraliseEnvelopeMarkers`).
 */
const ZWSP = '​';
function neutralise(s: string): string {
    return s.replace(/</g, `<${ZWSP}`);
}

const VISUAL_GUIDE = `Choose suggested_visual by the DATA SHAPE, and emit the matching visual_data:
- trend over time -> "line"      : {type:"line", series:[{label,unit?,points:[{x,y,evidence_span_id}]}]}
- a bridge / build-up (cost, margin, headcount) -> "waterfall" : {type:"waterfall", unit?, base:{label,value,evidence_span_id}, deltas:[{label,value,evidence_span_id}], total?:{label}}
- options on two axes -> "2x2"   : {type:"2x2", x_axis:{label,low_label,high_label}, y_axis:{...}, items:[{label,quadrant:"tl|tr|bl|br",evidence_span_id?}]}
- a hierarchy / MECE breakdown -> "pyramid" : {type:"pyramid", levels:[{label,detail?}]}
- option ratings -> "harvey"     : {type:"harvey", columns:[...], rows:[{label,ratings:[0..4],evidence_span_id?}]}
- magnitudes to compare -> "bar" : {type:"bar", unit?, items:[{label,value,evidence_span_id}]}
- structured facts -> "table"    : {type:"table", columns:[...], rows:[{cells:[{text,value?,evidence_span_id?}]}]}
- otherwise prose -> "bullets" | "stat-grid" | "process-flow" | "none" : {type:"<that>"}
${buildVisualSelectionGuide('storyboard')}
EVERY numeric value MUST carry an evidence_span_id citing a span that contains that number.`;

/** Format the evidence catalog for a prompt (all untrusted fields neutralised). */
function formatCatalog(catalog: readonly EvidenceSpan[]): string {
    return catalog.map((s) => `[${neutralise(s.id)}] (${neutralise(s.source_ref)}) ${neutralise(s.text)}`).join('\n')
        || '(no sources provided — write a qualitative storyline with NO fabricated numbers)';
}

export function buildStoryboardPrompt(
    userBrief: string,
    catalog: readonly EvidenceSpan[],
    options: StoryboardPromptOptions = {},
): string {
    const langLine = options.outputLanguage && options.outputLanguage !== 'en'
        ? `\nWrite all text in ${neutralise(options.outputLanguage)}.` : '';
    // Clamp the target to a sane range (audit M8/M14) so a bad config can't ask for
    // 0 or thousands of slides.
    const targetLen = options.targetLength ? Math.max(1, Math.min(40, Math.round(options.targetLength))) : 0;
    const countLine = targetLen ? `\nProduce about ${targetLen} content slides.` : '';
    const catalogBlock = formatCatalog(catalog);

    return `You are a top-tier management consultant (McKinsey/BCG/Bain) writing the STORYLINE of a deck BEFORE any slides are designed.${langLine}${countLine}

<task>
Write a "ghost deck": a tight, MECE storyline where every slide's title states the SO-WHAT (the implication), supported by evidence. Output ONE JSON object — a ConsultantStoryboard — and nothing else.
</task>

<user_brief>
${neutralise(userBrief)}
</user_brief>

<requirements>
- BRIEF AUTHORITY: the deck is about whatever the <user_brief> above asks for. Use the <evidence_catalog> to GROUND the storyline with real facts/numbers where they fit the brief. If the catalog's subject differs from the brief, FOLLOW THE BRIEF — never substitute the catalog's subject — and write the storyline qualitatively where the catalog has no relevant facts.
- ACTION TITLES, not labels. The title states the implication ("EMEA drove 60% of Q3 growth"), is verb-bearing, and is quantified ONLY where a cited span supports the number. Never "Revenue by Region". Keep it to ONE punchy line (≤ ~16 words) — it must fit a slide's title area; the supporting detail goes in core_message, not the title.
- One message per slide. Slides ladder up to the deck thesis (pyramid principle). Roles: context | problem | insight | recommendation | proof.
${options.outlineItems ? OUTLINE_ITEMS_RULES : '- core_message is a TIGHT 2–3 sentence supporting paragraph (aim for under ~800 characters); the action_title carries the so-what, the core_message backs it — do not write an essay.'}
- GROUNDING: every number in a title or visual_data MUST trace to a cited evidence_span_id from the catalog below. If the data isn't in the catalog, do NOT invent it — use a qualitative so-what instead.
- ${VISUAL_GUIDE}
</requirements>

<evidence_catalog>
${catalogBlock}
</evidence_catalog>

<output_format>
Return ONLY this JSON (no prose, no markdown fences):
{"schemaVersion":${STORYBOARD_SCHEMA_VERSION},"thesis":"...","slides":[{"id":"s1","role":"insight","action_title":"...",${options.outlineItems ? POINTS_EXAMPLE : '"core_message":"..."'},"evidence_span_ids":["e1"],"suggested_visual":"bar","visual_data":{"type":"bar","items":[{"label":"...","value":0,"evidence_span_id":"e1"}]}}]}
suggested_visual MUST equal visual_data.type. No unknown JSON keys (they are rejected).
</output_format>`;
}

/** Repair prompt — re-asks for corrected storyboard JSON after a validation failure. */
export function buildStoryboardRepairPrompt(badOutput: string, validationError: string): string {
    return `Your previous storyboard JSON was invalid: ${validationError}

Previous output:
${neutralise(badOutput.slice(0, 4000))}

Return the COMPLETE corrected ConsultantStoryboard as ONE JSON object conforming to the schema (schemaVersion ${STORYBOARD_SCHEMA_VERSION}). suggested_visual MUST equal visual_data.type; every numeric value needs an evidence_span_id from the catalog. No prose, no markdown fences.`;
}

export interface StorylineComment { slideId: string; comment: string; }

/**
 * Conversational revision: apply the user's requested change (+ any reviewer
 * comments left in the storyline doc) to the CURRENT storyboard, keeping
 * everything else unchanged. The full current storyboard JSON is included
 * (NOT truncated — it's schema-bounded, audit H7) and the evidence catalog is
 * re-supplied so revisions stay grounded. All untrusted slots are neutralised.
 */
export function buildStoryboardRevisionPrompt(
    currentStoryboardJson: string,
    request: string,
    comments: readonly StorylineComment[],
    catalog: readonly EvidenceSpan[],
    options: StoryboardPromptOptions = {},
): string {
    const langLine = options.outputLanguage && options.outputLanguage !== 'en'
        ? `\nWrite all text in ${neutralise(options.outputLanguage)}.` : '';
    const commentLines = comments.length
        ? '\nReviewer comments left on specific slides:\n' + comments.map((c) => `- slide ${neutralise(c.slideId)}: ${neutralise(c.comment)}`).join('\n')
        : '';

    return `You are revising an EXISTING ConsultantStoryboard. Apply ONLY the requested changes; keep every other slide unchanged and preserve the slide ids you are not changing.${langLine}

<task>
Update the storyboard per the requested changes below. Output ONE JSON object — the COMPLETE updated ConsultantStoryboard — and nothing else.
</task>

<requested_changes>
${neutralise(request) || '(see reviewer comments)'}${commentLines}
</requested_changes>

<requirements>
- Action titles state the SO-WHAT (not labels); one message per slide; slides ladder to the thesis.${options.outlineItems ? `\n${OUTLINE_ITEMS_RULES}\n- Keep "points" on every slide (edit its lines); never fold them back into a paragraph.` : ''}
- GROUNDING: every number in a title or visual_data MUST cite an evidence_span_id from the catalog. Do NOT invent numbers — use a qualitative so-what if the data isn't cited.
- ${VISUAL_GUIDE}
</requirements>

<evidence_catalog>
${formatCatalog(catalog)}
</evidence_catalog>

<current_storyboard>
${neutralise(currentStoryboardJson)}
</current_storyboard>

<output_format>
Return the COMPLETE updated ConsultantStoryboard as ONE JSON object (schemaVersion ${STORYBOARD_SCHEMA_VERSION}). suggested_visual MUST equal visual_data.type; preserve unchanged slide ids. No prose, no markdown fences.
</output_format>`;
}
