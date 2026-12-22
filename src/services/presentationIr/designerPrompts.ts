/**
 * Designer pass prompts (slide-designer-framework plan §2.3 "Prompt and cache"). The
 * instructions + the capability guide are the `stablePrefix` (byte-stable across calls:
 * no ids, counters or dates); the slides and their menus follow the cache marker.
 * "Told, then not trusted": every rule stated here is one code enforces on the answer.
 */
import { itemDisplayText } from './outlineItems';
import type { StoryboardSlide } from './consultantStoryboard';
import type { SlideItem } from './designerItems';
import type { MenuEntry } from './designerMenu';
import type { PresentationFeaturePolicy } from './featurePolicy';
import { buildDesignerGuide } from './visualSelection';

/** Defang angle brackets so slide text cannot open or close a prompt section. */
function neutralise(s: string): string {
    return s.replace(/</g, '<\u200B');
}

/** How a pattern answer is filled (only while patterns are on, so the prefix is unchanged otherwise). */
const PATTERN_RULES = `- An entry whose menu line says "no slots" is built by code from the slide's items: answer it with "slots":{}. For the others: a pattern answer fills each listed slot with entries {"itemRef": "<item id>"} for the slot's items, in the outline's order. Optional fields, each checked by code: "label" (a shorter label, as above), "status" (on a status card: one of on-track, at-risk, off-track, done, not-started, only when the item states it). For options-recommendation, the slot "recommended" holds the one option the title recommends. For pros-cons, every sentence goes once into "pros" or "cons"; for before-after, once into "before" or "after". For a quote, "label" holds the quoted words copied exactly from the item and "attribution" a name or role copied from it. For a risk matrix, each entry carries "likelihood" and "impact", each one of low, medium, high.
`;

/** Repair rounds only: how to read a slide's <findings> (only while deck repair is on). */
const REPAIR_RULE = `- A slide with <findings> was flagged by checks after your earlier answer. Choose the answer that fixes them within the same rules, or "keep" when nothing on the menu does.
`;

export function buildDesignerStablePrefix(policy: PresentationFeaturePolicy): string {
    return `<task>
You are the slide designer for an approved deck outline. For each slide, choose how to SHOW its content: one entry from that slide's menu, or keep the outline's own visual. You never change the argument: the title, the points and the numbers are fixed.
</task>

<requirements>
- Choose only an entry listed in that slide's <menu>. Anything else is refused and the slide keeps its outline visual.
- Refer to content only by item id (itemRef). Never write new wording, new numbers, new steps or new statuses.
- A label you give an item may only SHORTEN it: use words that already appear in the item, keep every number exactly as written.
- Use every content item of the slide exactly once, in the outline's order. Do not drop, repeat or reorder items.
- "split" is allowed only when the slide has more items than every menu entry can hold; name the item after which the slide splits.
- An exhibit header (at most 60 characters) or unit and period line (at most 40) may only use numbers the slide states.
- Prefer the entry whose "use when" matches what the slide's message is about. When nothing fits better than the outline's own visual, answer "keep".
${policy.patterns ? PATTERN_RULES : ''}${policy.autoRepair === 'deck' || policy.autoRepair === 'both' ? REPAIR_RULE : ''}
${buildDesignerGuide(policy)}
</requirements>

<output_format>
Return ONLY JSON, no prose and no fences:
{"answers":[
 {"slideId":"<id>","outcome":"keep"},
 {"slideId":"<id>","outcome":"visual","entryId":"<menu entry id>","exhibitHeader":"<optional>","unitPeriod":"<optional>"},
 {"slideId":"<id>","outcome":"pattern","entryId":"<menu entry id>","slots":{"<slot>":[{"itemRef":"<item id>","label":"<optional shorter label>"}]}},
 {"slideId":"<id>","outcome":"split","reason":"<at most 120 characters>","splitAfterItemRef":"<item id>"}
]}
One answer per slide given.
</output_format>`;
}

interface BodySlide {
    readonly slide: StoryboardSlide;
    readonly items: readonly SlideItem[];
    readonly menu: readonly MenuEntry[];
    /** A repair round: what code found wrong with the slide's current design. */
    readonly notes?: readonly string[];
}

function menuLine(m: MenuEntry): string {
    const slots = m.slots?.length ? ` slots: ${m.slots.map((s) => `${s.name} (${s.min}-${s.max}, ≤ ${s.maxChars} chars${s.from ? `, from ${s.from}` : ''})`).join('; ')}.` : m.kind === 'pattern' ? ' no slots.' : '';
    return `  - ${m.id} [${m.kind}] items ${m.minItems}-${m.maxItems} (${m.itemKind}s), labels ≤ ${m.maxLabelChars} chars. Use when: ${m.use}${m.never ? ` Never: ${m.never}` : ''}${slots}`;
}

/** The volatile part: the slides, their items and their menus (after the cache marker). */
export function buildDesignerBody(slides: readonly BodySlide[]): string {
    const parts = slides.map(({ slide, items, menu, notes }) => {
        const findings = notes && notes.length > 0 ? `\n<findings>\n${notes.map((n) => `  - ${neutralise(n)}`).join('\n')}\n</findings>` : '';
        // A line under the content contract says what it is (step, figure, …) and where it sits in a tree.
        const itemLines = items.map((i) => (i.role
            ? `  ${'  '.repeat(i.depth ?? 0)}- ${i.itemId} (${i.role}${i.status ? `, ${i.status}` : ''}): ${neutralise(itemDisplayText({ kind: i.role, text: i.role === 'figure' ? (i.label ?? i.text) : i.text, value: i.value, when: i.when, owner: i.owner, detail: i.detail }))}`
            : `  - ${i.itemId} (${i.kind}): ${neutralise(i.text)}`)).join('\n');
        return `<slide id="${neutralise(slide.id)}" outline_visual="${slide.visual_data.type}">
<title>${neutralise(slide.action_title)}</title>
<items>
${itemLines || '  (none)'}
</items>
<menu>
${menu.map(menuLine).join('\n')}
</menu>${findings}
</slide>`;
    });
    return `<slides>\n${parts.join('\n')}\n</slides>`;
}

/** One repair after an unreadable answer: the same slides, the bad output and the parse error. */
export function buildDesignerRepairBody(body: string, badOutput: string, error: string): string {
    return `${body}

<repair>
Your previous answer could not be read (${neutralise(error.slice(0, 200))}). Answer again with ONLY the JSON object of <output_format>. Previous answer, for reference:
${neutralise(badOutput.slice(0, 4000))}
</repair>`;
}
