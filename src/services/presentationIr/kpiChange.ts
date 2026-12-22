/**
 * The change a KPI tile shows, read by code from what the slide states. One reader for the
 * designer's menu and for the build, so a KPI row is offered exactly when it can be built: the
 * designer chooses the pattern and never supplies a number or a direction.
 *
 * A change is stated in one of two places:
 *   - in the figure's own value: `42% (+5 pts)`, or `96% → 89%` (shown as 89%, down, "from 96%");
 *   - in the title or a point naming the tile: "North grew 15%", "Costs fell by 2%".
 * A claim is read only when the whole clause has one plain form with the tile's label as its subject.
 * Anything else (a forecast, a condition, a negation, two different changes, "grew to 42", "North
 * grew 5% after buying South" for South) is no change, and the slide is offered stat cards.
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
const FROM_TO = /^(\S.*?)\s*(?:\u2192|->)\s*(\S.*)$/;

/** An amount: optional sign, optional currency, number, optional unit. Four groups: sign, currency, number, unit. */
const AMOUNT = '([+\\-\\u2212]\\s?)?([$\u20ac\u00a3])?(\\d[\\d,]*(?:\\.\\d+)?)(\\s?(?:%|percent|percentage points|pp|pts?|points?|bps|basis points|bn|mn|m|k|x))?';
/** What may follow the amount: nothing, or a comparison ("on last year", "since March", "to 42%"). */
const TAIL = '(?:\\s+(?:on|over|since|from|to|versus|vs|compared|in|this|last|year-on-year|yoy|quarter-on-quarter)\\b[^?!]*)?';
/** Words that make a claim something other than a plain statement of what happened. */
const UNCERTAIN = /\b(?:not|no|never|without|fail(?:s|ed)?|may|might|could|would|should|will|shall|can|if|unless|when|until|expect(?:s|ed)?|likely|perhaps|possibly|potential(?:ly)?|target(?:s|ed)?|goal|aim(?:s|ed)?|plan(?:s|ned)?|forecast(?:s|ed)?|project(?:ed|ion)|budget(?:ed)?|scenario|estimate[sd]?|assum(?:e|es|ed|ing)|less|more|nearly|almost|about|around|up to|at least|at most)\b|n['\u2019]t\b/iu;
const IN_BRACKETS = new RegExp(`^(.*\\d.*?)\\s*\\(\\s*(${AMOUNT}${TAIL})\\s*\\)$`, 'iu');

/** The one number of a text and its unit ("$1.2bn" -> 1.2, "$bn"), or null when it holds none or several. */
function measure(text: string): { n: number; unit: string } | null {
    const t = text.replace(/\u2212/g, '-');
    const nums = numberTokens(t);
    return nums.length === 1 ? { n: Number(nums[0]), unit: t.replace(/-?\d[\d,]*(?:\.\d+)?/, '').replace(/\s+/g, '').toLowerCase() } : null;
}

/** A change written inside a figure's value, or null. */
export function changeInValue(value: string): KpiChange | null {
    const b = IN_BRACKETS.exec(value.trim());
    // Only a signed amount is a change: "42% (2025)" and "42% (5 sites)" are not, nor is "+5% planned".
    if (b?.[3] && measure(b[2]) && !UNCERTAIN.test(b[2])) return { value: b[1].trim(), delta: b[2].trim().replace(/\s+/g, ' '), direction: MINUS.test(b[3]) ? 'down' : 'up' };
    const f = FROM_TO.exec(value.trim());
    const from = f && measure(f[1]);
    const to = f && measure(f[2]);
    // Only two values of one unit compare: "96% → 89%", never "3 sites → 40%".
    if (!f || !from || !to || from.unit !== to.unit) return null;
    return { value: f[2].trim(), delta: `from ${f[1].trim()}`, direction: to.n > from.n ? 'up' : to.n < from.n ? 'down' : 'flat' };
}

const UP = 'grew|grows?|rose|rises?|increased|increases?|gained|gains?|improved|improves?|climbed|climbs?|up';
const DOWN = 'fell|falls?|dropped|drops?|declined|declines?|decreased|decreases?|shrank|shrinks?|lost|down';
/**
 * The one form a claim may take, matched whole: subject, change verb, amount, comparison
 * ("Costs fell by 2% on last year"), or subject and a signed amount ("Costs -2%").
 */
const CLAIM = new RegExp(`^(.+?)\\s+(?:(?:(${UP})|(${DOWN}))\\s+(?:by\\s+)?)?${AMOUNT}${TAIL}\\.?$`, 'iu');
/** Words a subject may hold beside the tile's own label. */
const SUBJECT_FILLER = new Set(['the', 'our', 'its', 'a', 'an', 'has', 'have', 'is', 'are', 'was', 'were', 'also', 'both', 'and', 'then', 'meanwhile']);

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

const wordList = (t: string): string[] => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** True when a claim's subject is the label itself: all its words, and nothing beside them but fillers. */
function isSubject(subject: string, label: string): boolean {
    const want = contentWords(label);
    const own = new Set(wordList(label));
    if (want.size === 0) return false;
    // "Revenue and margin grew 5%" states it of each; a label with its own "and" is matched whole.
    return [subject, ...subject.split(/\band\b/i)].some((part) => {
        const have = contentWords(part);
        return [...want].every((w) => have.has(w))
            && wordList(part).every((w) => own.has(w) || SUBJECT_FILLER.has(w) || [...contentWords(w)].some((c) => want.has(c)));
    });
}

/** Every different change the texts state for `label`. A claim that contradicts itself ("grew -5%") is none. */
function statedChanges(label: string, texts: readonly string[]): Array<{ delta: string; direction: Direction }> {
    const found = new Map<string, { delta: string; direction: Direction }>();
    for (const clause of clausesOf(texts)) {
        const m = UNCERTAIN.test(clause) ? null : CLAIM.exec(clause);
        if (!m || !isSubject(m[1], label)) continue;
        const signed: Direction | null = m[4] ? (MINUS.test(m[4]) ? 'down' : 'up') : null;
        const worded: Direction | null = m[2] ? 'up' : m[3] ? 'down' : null;
        const direction = worded ?? signed;
        if (!direction || (signed && worded && signed !== worded)) continue;
        const delta = `${direction === 'down' ? '-' : '+'}${m[5] ?? ''}${m[6]}${m[7] ?? ''}`;
        found.set(delta, { delta, direction });
    }
    return [...found.values()];
}

/** The one change the texts state for `label`, or null when they state none, or more than one. */
export function changeInTexts(label: string, texts: readonly string[]): { delta: string; direction: Direction } | null {
    const all = statedChanges(label, texts);
    return all.length === 1 ? all[0] : null;
}

/** The figure's own change, unless the texts say it went another way; else the one change the texts state. */
function changeOf(value: string, label: string, texts: readonly string[]): KpiChange | null {
    const inline = changeInValue(value);
    const stated = statedChanges(label, texts);
    if (inline) return stated.every((s) => s.direction === inline.direction) ? inline : null;
    return stated.length === 1 ? { value, ...stated[0] } : null;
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
        const change = changeOf(r.value, r.label ?? r.text, texts);
        if (!change || change.value.length > maxValue || change.delta.length > maxDelta) return null;
        out.push(change);
    }
    return out;
}
