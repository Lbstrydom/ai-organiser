/**
 * The change a KPI tile shows, read by code from what the slide states. One reader for the
 * designer's menu and for the build, so a KPI row is offered exactly when it can be built: the
 * designer chooses the pattern and never supplies a number or a direction.
 *
 * A change is stated in one of two places:
 *   - in the figure's own value: `42% (+5 pts)`, or `96% → 89%` (shown as 89%, down, "from 96%");
 *   - in the title or a point naming the tile: "North grew 15%", "Costs fell by 2%".
 * Anything less certain (two different changes, a negation, "grew to 42") is no change.
 *
 * Pure module.
 */
import { numberTokens } from './designerItems';
import { contentWords } from './slideDefects';
import { budgetFor } from './slotBudgets';
import type { Direction } from './patternBlocks';

export interface KpiChange {
    /** The tile's value without the change. */
    readonly value: string;
    readonly delta: string;
    readonly direction: Direction;
}

const MINUS = /^[-\u2212]/;
const IN_BRACKETS = /^(.*\d.*?)\s*\(\s*([+\-\u2212]\s*[^()]*\d[^()]*?)\s*\)$/;
const FROM_TO = /^(\S.*?)\s*(?:\u2192|->)\s*(\S.*)$/;

/** The one number of a text and its unit ("$1.2bn" -> 1.2, "$bn"), or null when it holds none or several. */
function measure(text: string): { n: number; unit: string } | null {
    const t = text.replace(/\u2212/g, '-');
    const nums = numberTokens(t);
    return nums.length === 1 ? { n: Number(nums[0]), unit: t.replace(/-?\d[\d,]*(?:\.\d+)?/, '').replace(/\s+/g, '').toLowerCase() } : null;
}

/** A change written inside a figure's value, or null. */
export function changeInValue(value: string): KpiChange | null {
    const b = IN_BRACKETS.exec(value.trim());
    if (b && measure(b[2])) return { value: b[1].trim(), delta: b[2].replace(/\s+/g, ' '), direction: MINUS.test(b[2]) ? 'down' : 'up' };
    const f = FROM_TO.exec(value.trim());
    const from = f && measure(f[1]);
    const to = f && measure(f[2]);
    // Only two values of one unit compare: "96% → 89%", never "3 sites → 40%".
    if (!f || !from || !to || from.unit !== to.unit) return null;
    return { value: f[2].trim(), delta: `from ${f[1].trim()}`, direction: to.n > from.n ? 'up' : to.n < from.n ? 'down' : 'flat' };
}

const UP = '(?:grew|grow|grows|rose|rises?|increased?|increases|gained|gains?|improved?|improves|climbed|up)';
const DOWN = '(?:fell|falls?|dropped|drops?|declined?|declines|decreased?|decreases|shrank|lost|down)';
const AMOUNT = '([+\\-\\u2212]?[$€£]?\\d[\\d,]*(?:\\.\\d+)?)(\\s?(?:%|percent\\b|pp\\b|pts?\\b|points?\\b|bn\\b|mn?\\b|k\\b|x\\b))?';
/** A change verb, then its amount ("grew 15%", "fell by 2 points", "a rise of 7%"), or a signed amount. */
const CHANGE_RE = new RegExp(`\\b(?:(${UP})|(${DOWN}))\\s+(?:by\\s+|of\\s+)?${AMOUNT}|(?:^|\\s)([+\\-\\u2212])(\\d[\\d,]*(?:\\.\\d+)?)(\\s?(?:%|pp\\b|pts?\\b|points?\\b))`, 'giu');
const NEGATORS = new Set(['not', 'no', 'never', "didn't", 'didnt', "wasn't", 'wasnt', "hasn't", 'hasnt', "haven't", 'failed', 'without']);

/** "A grew 5% and B grew 2%" is two claims; "revenue and margin grew 5%" is one: a part with no number joins the next. */
function splitOnAnd(clause: string): string[] {
    const out: string[] = [];
    let carry = '';
    for (const part of clause.split(/\band\b/i)) {
        const joined = carry ? `${carry} and ${part}` : part;
        if (numberTokens(part).length > 0) { out.push(joined); carry = ''; } else carry = joined;
    }
    if (carry) { if (out.length > 0) out[out.length - 1] = `${out[out.length - 1]} and ${carry}`; else out.push(carry); }
    return out;
}

/** One claim at a time: "North grew 5%, while South grew 2%" lends South nothing. A comma inside a number is no break. */
const clausesOf = (texts: readonly string[]): string[] => texts
    .flatMap((t) => t.split(/[;:]|,(?!\d)|\b(?:while|whereas|but|although|though)\b/i).flatMap(splitOnAnd))
    .map((c) => c.trim()).filter(Boolean);

/** The one change the texts state for `label` (every content word of the label is in the clause), or null. */
export function changeInTexts(label: string, texts: readonly string[]): { delta: string; direction: Direction } | null {
    const want = [...contentWords(label)];
    if (want.length === 0) return null;
    const found = new Map<string, { delta: string; direction: Direction }>();
    for (const clause of clausesOf(texts)) {
        const have = contentWords(clause);
        if (!want.every((w) => have.has(w))) continue;
        if (clause.toLowerCase().split(/[^\p{L}']+/u).some((w) => NEGATORS.has(w))) continue;
        for (const m of clause.matchAll(CHANGE_RE)) {
            const direction: Direction = m[1] ? 'up' : m[2] ? 'down' : MINUS.test(m[5]) ? 'down' : 'up';
            const amount = (m[3] ?? m[6]).replace(/^[+\-\u2212]/, '');
            const unit = m[4] ?? m[7] ?? '';
            // A bare number followed by a word measures something else ("grew 5 times", "up 3 places").
            if (!unit && /^\s+(?!in\b|on\b|over\b|since\b|from\b|to\b|versus\b|vs\b|year\b|this\b|last\b)\p{L}/iu.test(clause.slice((m.index ?? 0) + m[0].length))) return null;
            const delta = `${direction === 'down' ? '-' : '+'}${amount}${unit}`;
            found.set(delta, { delta, direction });
        }
    }
    return found.size === 1 ? [...found.values()][0] : null;
}

/**
 * The change of every tile, in order, or null when one tile states none (then a stat grid is the
 * honest exhibit). `texts` are the slide's title and its plain points or sentences.
 */
export function tileChanges(rows: readonly { readonly value?: string; readonly label?: string; readonly text: string }[], texts: readonly string[]): KpiChange[] | null {
    const maxValue = budgetFor('kpi-row', 'value') ?? 10;
    const maxDelta = budgetFor('kpi-row', 'delta') ?? 12;
    const out: KpiChange[] = [];
    for (const r of rows) {
        if (!r.value) return null;
        const stated = changeInTexts(r.label ?? r.text, texts);
        const change = changeInValue(r.value) ?? (stated ? { value: r.value, ...stated } : null);
        if (!change || change.value.length > maxValue || change.delta.length > maxDelta) return null;
        out.push(change);
    }
    return out;
}
