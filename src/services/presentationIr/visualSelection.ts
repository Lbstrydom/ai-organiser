/**
 * Visual-selection guidance shared by the storyboard prompt and the IR prompt, so
 * the two stages describe the SAME choices in their own vocabularies (the storyboard
 * picks a `visual_data.type`, the IR picks a block `kind`) and cannot drift apart.
 *
 * Two renderings. With no policy, or `capabilityGuide` off, the guide is today's text,
 * byte for byte (pinned by tests/visualSelectionGuide.test.ts). With `capabilityGuide`
 * on it is generated from the capability registry (slide-designer-framework plan §3):
 * only the primitives the policy allows, each with its capacity, required inputs and
 * forbidden interpretations, plus the consulting-rule prompt lines of the stage's phase.
 * The on-path text is a pure function of the registry, the policy and the stage: no ids,
 * dates or counters, so a cached prefix built from it stays byte-stable.
 */
import { promptLinesFor, type RulePhase } from './consultingRules';
import type { PresentationFeaturePolicy } from './featurePolicy';
import { eligibleCapabilities, type Relationship, type VisualCapability } from './visualCapabilities';

type Stage = 'storyboard' | 'ir';

interface VisualChoice {
    /** What the slide's message is about. */
    message: string;
    /** The storyboard `visual_data.type` to choose. */
    storyboard: string;
    /** The IR block `kind` to choose. */
    ir: string;
}

const VISUAL_CHOICES: readonly VisualChoice[] = [
    { message: 'a component: how parts add up to a whole', storyboard: '"waterfall" for a build-up, "bar" for shares', ir: 'waterfall for a build-up, bar-chart for shares' },
    { message: 'an item comparison: which is bigger, how items rank', storyboard: '"bar"', ir: 'bar-chart' },
    { message: 'a time series: how a value changes over time', storyboard: '"line"', ir: 'line-chart' },
    { message: 'a distribution: how values spread across ranges', storyboard: '"bar" over the ranges', ir: 'bar-chart over the ranges' },
    { message: 'a correlation: whether two measures move together', storyboard: '"2x2" or "table"', ir: 'a matrix-2x2 table or a table' },
];

/** The table-versus-chart rule, in both stages' words. */
const TABLE_VS_CHART = `- Use a TABLE when the reader must look up exact values, compare many attributes of the same items, or spot exceptions. Use a CHART when the message is a visual pattern (a trend, a gap, a ranking, a share). When in doubt: exact values → table, pattern → chart.
- A correlation or a quadrant position never states a cause: do not use arrows, rankings or wording that implies one unless a cited span says so.`;

/** The registry's message vocabulary for the five message types the guide opens with. */
const MESSAGE_LINES: readonly { rel: Relationship; message: string }[] = [
    { rel: 'component', message: VISUAL_CHOICES[0].message },
    { rel: 'item-comparison', message: VISUAL_CHOICES[1].message },
    { rel: 'time-series', message: VISUAL_CHOICES[2].message },
    { rel: 'distribution', message: VISUAL_CHOICES[3].message },
    { rel: 'correlation', message: VISUAL_CHOICES[4].message },
];

const PHASE_OF_STAGE: Readonly<Record<Stage, RulePhase>> = { storyboard: 'storyboard', ir: 'designer' };

/** The name a stage chooses an entry by (`"bar"` for the storyboard, `bar-chart` for the IR). */
function nameIn(entry: VisualCapability, stage: Stage): string {
    if (stage === 'storyboard') return `"${entry.phase1Type ?? entry.id}"`;
    return entry.irStyle ? `${entry.irKind} (style "${entry.irStyle}")` : entry.irKind;
}

/**
 * The exhibits a stage can choose: not text-only blocks, not patterns (a pattern reaches
 * the designer through its own menu, plan §2.3), and for the storyboard only entries
 * that are a storyboard visual type.
 */
function listedEntries(stage: Stage, policy: PresentationFeaturePolicy): VisualCapability[] {
    return eligibleCapabilities(policy).filter((c) =>
        c.irKind !== 'pattern'
        && !c.patternId
        && c.relationships.some((r) => r !== 'text')
        && (stage === 'ir' || c.phase1Type !== undefined));
}

function entryLine(entry: VisualCapability, stage: Stage): string {
    const cap = entry.capacity;
    const series = cap.maxSeries !== undefined ? `, up to ${cap.maxSeries} series` : '';
    const parts = [
        `  - ${nameIn(entry, stage)}: ${entry.intendedUse}.`,
        `Pick when ${entry.pickWhen}.`,
        `Holds ${cap.minItems}–${cap.maxItems} items, labels up to ${cap.maxLabelChars} characters${series}.`,
    ];
    if (entry.requiredInputs.length > 0) parts.push(`Needs: ${entry.requiredInputs.join('; ')}.`);
    if (entry.forbiddenInterpretations.length > 0) parts.push(`Never: ${entry.forbiddenInterpretations.join('; ')}.`);
    parts.push(`If it does not fit: ${entry.ifItDoesNotFit}.`);
    return parts.join(' ');
}

function buildLegacyGuide(stage: Stage): string {
    const lines = VISUAL_CHOICES.map((c) => `  - ${c.message} → ${stage === 'storyboard' ? c.storyboard : c.ir}`);
    return `Match the visual to the MESSAGE the slide makes:\n${lines.join('\n')}\n${TABLE_VS_CHART}`;
}

function buildRegistryGuide(stage: Stage, policy: PresentationFeaturePolicy): string {
    const listed = listedEntries(stage, policy);
    const messageLines = MESSAGE_LINES
        .map(({ rel, message }) => {
            const names = listed.filter((c) => c.relationships.includes(rel)).map((c) => nameIn(c, stage));
            return names.length > 0 ? `  - ${message} → ${names.join(' or ')}` : undefined;
        })
        .filter((l): l is string => l !== undefined);
    const sections = [
        `Match the visual to the MESSAGE the slide makes:\n${messageLines.join('\n')}`,
        `Visuals you may choose, with their limits (stay inside them; never choose one that is not listed):\n${listed.map((c) => entryLine(c, stage)).join('\n')}`,
        TABLE_VS_CHART,
    ];
    const rules = promptLinesFor(PHASE_OF_STAGE[stage]);
    if (rules.length > 0) sections.push(`Consulting rules:\n${rules.map((l) => `  - ${l}`).join('\n')}`);
    return sections.join('\n');
}

/**
 * The designer's guidance. It names no visual: the designer chooses only from each slide's own
 * menu, and a list of other names here is an invitation to answer with one that is not on it.
 */
export function buildDesignerGuide(policy: PresentationFeaturePolicy): string {
    if (!policy.capabilityGuide) return TABLE_VS_CHART;
    const rules = promptLinesFor('designer');
    return rules.length > 0 ? `${TABLE_VS_CHART}\nConsulting rules:\n${rules.map((l) => `  - ${l}`).join('\n')}` : TABLE_VS_CHART;
}

/** The guidance block for one stage (today's text unless the policy turns the registry guide on). */
export function buildVisualSelectionGuide(stage: Stage, policy?: PresentationFeaturePolicy): string {
    if (!policy || !policy.capabilityGuide) return buildLegacyGuide(stage);
    return buildRegistryGuide(stage, policy);
}
