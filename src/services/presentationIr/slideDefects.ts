/**
 * Slide defect codes and cross-slide checks (slide-designer-framework plan §4.5).
 *
 * Pure, deterministic predicates over a storyboard (the storyline path) or a finished
 * IR deck (the direct path, §2.5 item 2). No DOM, no model, no Obsidian imports.
 * Every code is a catalogue entry in `data/slide-check-thresholds.json` (severity,
 * status, fix transform, numeric thresholds) and starts in `shadow`.
 *
 * Precision first: a check that cannot decide (missing units, an ambiguous metric
 * label, a clause with two figures) is silent, never a guess. The whole run is
 * wrapped, so an internal exception returns no findings and never fails a build.
 */
import { logger } from '../../utils/logger';
import { boundDetail } from './findings';
import type { Finding, FindingEvidence, FindingFamily, FindingSeverity, FindingStatus, PassVerdict } from './findings';
import type { PlanMode } from './featurePolicy';
import type { ConsultantStoryboard, StoryboardSlide, VisualData } from './consultantStoryboard';
import type { Block, SlideDeckIr, SlideIr } from './slideIr';
import { barFigures } from './barFigures';
import { NUMERIC_RE, normaliseNumeric } from './evidenceGrounding';
import thresholdsJson from './data/slide-check-thresholds.json';
import genericTitlesJson from './data/generic-titles.json';
import { splitSentences } from './designerItems';
import { missingLinesFor, outlineItems } from './outlineItems';

export { splitSentences };

// ── Catalogue ────────────────────────────────────────────────────────────────

interface CodeEntry {
    readonly family: FindingFamily;
    readonly severity: FindingSeverity;
    readonly status: FindingStatus;
    readonly fix: string;
}

interface Thresholds {
    readonly version: number;
    readonly titles: { readonly topicMaxWords: number };
    readonly fill: { readonly low: number; readonly high: number };
    readonly diversity: { readonly minBodySlides: number; readonly maxShare: number };
    readonly process: { readonly minSteps: number };
    readonly shareSum: { readonly target: number; readonly tolerance: number };
    readonly execSummary: { readonly minSharedContentWords: number; readonly minSharedNumberOrEntity: number };
    readonly codes: Readonly<Record<string, CodeEntry>>;
}

export const SLIDE_CHECK_THRESHOLDS = thresholdsJson as unknown as Thresholds;
const GENERIC_TITLES: ReadonlySet<string> = new Set((genericTitlesJson as { titles: string[] }).titles);

/** Build one code finding from the catalogue (every code starts `shadow`). */
export function codeFinding(
    code: string,
    id: string,
    subject: Finding['subject'],
    evidenceKind: FindingEvidence['kind'],
    detail: string,
    path: PlanMode,
): Finding {
    const entry = SLIDE_CHECK_THRESHOLDS.codes[code];
    return {
        id,
        source: 'code',
        family: entry.family,
        ruleId: code,
        status: entry.status,
        subject,
        predicate: code,
        coverage: 'failed',
        severity: entry.severity,
        evidence: { kind: evidenceKind, detail: boundDetail(detail) },
        fixHint: entry.fix,
        path,
    };
}

// ── Text helpers (shared with execSummaryCheck) ──────────────────────────────

/** Split prose into sentences (and lines). */
function wordsOf(text: string): string[] {
    return text.normalize('NFC').match(/[\p{L}\p{N}][\p{L}\p{N}'’&-]*/gu) ?? [];
}

const STOP_WORDS: ReadonlySet<string> = new Set((
    'a an the and or of in on at to for from by with as is are was were be been being will would should could can may might shall ' +
    'has have had it its this that these those than then per vs versus into over under across within about around approximately ' +
    'roughly nearly almost reached reach hit stood amounted totalled totaled came generated delivered posted recorded reports ' +
    'reported remained remains remain stays currently now today annual annually yearly our we their company group not no our ' +
    'also just only very more most less least which who whose while when where there here so but if then up down out off'
).split(/\s+/));

const UNIT_WORDS: ReadonlySet<string> = new Set((
    'usd eur gbp dollar dollars euro euros pound pounds million billion trillion thousand mn bn m k t pct percent percentage pp ' +
    'kg tonne tonnes ton tons hours hour days day weeks week months month years year minutes minute'
).split(/\s+/));

const TOTAL_WORDS: ReadonlySet<string> = new Set(['total', 'overall', 'combined', 'aggregate', 'sum', 'whole']);

const CHANGE_WORDS: ReadonlySet<string> = new Set((
    'grew grow grows growth rose rise rises fell fall falls declined decline declines increased increase increases decreased ' +
    'decrease decreases gain gains gained drop drops dropped cagr yoy qoq mom change changes changed delta up down higher lower ' +
    'faster slower vs versus than by'
).split(/\s+/));

const SCOPE_ALIASES: Readonly<Record<string, string>> = {
    european: 'europe', asian: 'asia', chinese: 'china', german: 'germany', french: 'france', japanese: 'japan', indian: 'india',
    african: 'africa', nordics: 'nordic', worldwide: 'global', american: 'america', americas: 'america', british: 'uk',
    australian: 'australia', canadian: 'canada', brazilian: 'brazil', spanish: 'spain', italian: 'italy', dutch: 'netherlands',
};

const SCOPE_WORDS: ReadonlySet<string> = new Set([
    ...Object.keys(SCOPE_ALIASES),
    'global', 'europe', 'emea', 'apac', 'asia', 'america', 'us', 'usa', 'uk', 'eu', 'china', 'india', 'germany', 'france', 'japan',
    'africa', 'latam', 'nordic', 'domestic', 'international', 'enterprise', 'smb', 'consumer', 'retail', 'wholesale', 'b2b', 'b2c',
    'online', 'offline', 'north', 'south', 'east', 'west', 'central', 'australia', 'canada', 'brazil', 'spain', 'italy', 'netherlands',
    'regional', 'local', 'urban', 'rural',
]);

/** Words that look like metrics, so a capitalised one is a metric, not a proper-noun scope. */
const METRIC_VOCAB: ReadonlySet<string> = new Set((
    'revenue revenues sales profit profits margin margins cost costs customer customers user users growth share price prices ' +
    'spend headcount ebitda income savings saving churn retention orders employees staff market demand supply output yield ' +
    'return roi arr mrr nps score rate rates traffic conversion capex opex expenses expense budget cash debt assets equity ' +
    'capacity units stores sites emissions energy production throughput backlog pipeline deals leads net gross operating ' +
    'average annual monthly quarterly key strong weak new top major main overall total combined key results result target forecast'
).split(/\s+/));

function stem(word: string): string {
    return word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
}

// ── Number parsing ───────────────────────────────────────────────────────────

export type UnitDimension = 'currency' | 'percent' | 'count' | 'mass' | 'time' | 'other';

export interface ParsedQuantity {
    readonly raw: string;
    /** Absolute value after magnitude normalisation (1.2bn → 1.2e9; 60% → 0.6). */
    readonly value: number;
    /** Half a unit of the last stated digit, in the same scale: the rounding tolerance. */
    readonly tol: number;
    readonly dimension: UnitDimension;
    readonly currency?: string;
    /** A bare integer 1900–2100: a period, not a quantity. */
    readonly yearLike: boolean;
    /** Preceded by about / over / ~ …: not an exact claim. */
    readonly approx: boolean;
    readonly start: number;
    readonly end: number;
}

/** Magnitude multiplier from the token's own suffix ("1.2bn", "$1,200m", "3 million"). */
function magnitudeOf(raw: string): number {
    const suffix = raw.trim().toLowerCase().match(/(billion|trillion|million|thousand|bn|[kmbt])$/)?.[1];
    switch (suffix) {
        case 'billion': case 'bn': case 'b': return 1e9;
        case 'trillion': case 't': return 1e12;
        case 'million': case 'm': return 1e6;
        case 'thousand': case 'k': return 1e3;
        default: return 1;
    }
}
const APPROX_RE = /(?:about|around|approx\.?|approximately|nearly|almost|roughly|over|under|up to|more than|less than|at least|at most|circa|c\.|~)\s*$/i;
const CURRENCY_WORD: Readonly<Record<string, string>> = { usd: 'usd', dollar: 'usd', dollars: 'usd', eur: 'eur', euro: 'eur', euros: 'eur', gbp: 'gbp' };
const CURRENCY_SYMBOL: Readonly<Record<string, string>> = { $: 'usd', '€': 'eur', '£': 'gbp' };

/** Every number occurrence in a text, parsed through the grounding parser. */
export function extractQuantities(text: string): ParsedQuantity[] {
    const out: ParsedQuantity[] = [];
    const re = new RegExp(NUMERIC_RE.source, 'gi');
    for (const m of text.matchAll(re)) {
        let raw = m[0];
        let start = m.index ?? 0;
        const lead = raw.length - raw.trimStart().length;
        raw = raw.trim();
        start += lead;
        if (!/\d/.test(raw)) continue;
        // "2020-2025" / "Q1-2025": a hyphen glued to the previous token is a range, not a minus.
        if (raw.startsWith('-') && start > 0 && !/\s/.test(text[start - 1])) { raw = raw.slice(1).trimStart(); start += 1; }
        const base = normaliseNumeric(raw);
        if (base === null || !Number.isFinite(base)) continue;
        const end = start + raw.length;
        const mag = magnitudeOf(raw);
        const digits = raw.match(/\d[\d,]*(?:\.\d+)?|\.\d+/)?.[0] ?? '';
        const decimals = digits.includes('.') ? digits.length - digits.indexOf('.') - 1 : 0;
        const after = text.slice(end, end + 24);
        const afterWord = after.match(/^\s*([\p{L}]+)/u)?.[1]?.toLowerCase() ?? '';
        const percent = /%|percent/i.test(raw) || /^\s*(?:per cent|pct)\b/i.test(after);
        const symbol = raw.match(/[$€£]/)?.[0];
        const currency = symbol ? CURRENCY_SYMBOL[symbol] : CURRENCY_WORD[afterWord];
        let dimension: UnitDimension;
        if (percent) dimension = 'percent';
        else if (currency) dimension = 'currency';
        else if (/^(?:kg|kilograms?|tonnes?|tons?|grams?)$/.test(afterWord)) dimension = 'mass';
        else if (/^(?:hours?|hrs?|days?|weeks?|months?|years?|minutes?|mins?|seconds?)$/.test(afterWord)) dimension = 'time';
        else dimension = decimals > 0 ? 'other' : 'count';
        const unitScale = percent ? 0.01 : 1;
        const tol = 0.5 * Math.pow(10, -decimals) * mag * unitScale;
        const plain = !/[,%$€£]/.test(raw) && decimals === 0 && mag === 1 && !/[a-z]/i.test(raw);
        const yearLike = plain && base >= 1900 && base <= 2100;
        out.push({
            raw, value: base * mag, tol, dimension, currency, yearLike,
            approx: APPROX_RE.test(text.slice(Math.max(0, start - 18), start)), start, end,
        });
    }
    return out;
}

/** A number from structured data (chart point, table cell) with an optional unit label. */
function structuredQuantity(value: number, unit?: string): ParsedQuantity | null {
    if (!Number.isFinite(value)) return null;
    const u = (unit ?? '').toLowerCase();
    const pct = /%|percent/.test(u);
    const mag = /\b(?:bn|billion)\b|\bbn\b/.test(u) ? 1e9 : /\b(?:m|mn|million)\b|\dm\b|\$m\b|€m\b|£m\b/.test(u) ? 1e6 : /\b(?:k|thousand)\b/.test(u) ? 1e3 : 1;
    const symbol = u.match(/[$€£]/)?.[0];
    const currency = symbol ? CURRENCY_SYMBOL[symbol] : /\busd\b|\bdollars?\b/.test(u) ? 'usd' : /\beur\b|\beuros?\b/.test(u) ? 'eur' : /\bgbp\b/.test(u) ? 'gbp' : undefined;
    const dimension: UnitDimension = pct ? 'percent' : currency ? 'currency' : Number.isInteger(value) ? 'count' : 'other';
    const scale = (pct ? 0.01 : 1) * mag;
    return { raw: String(value), value: value * scale, tol: 0.005 * scale, dimension, currency, yearLike: false, approx: false, start: 0, end: 0 };
}

/** A whole-cell numeric string ("1,200", "$4.5m", "12%") as a quantity; prose cells are not numbers. */
function cellQuantity(cell: string): ParsedQuantity | null {
    const q = extractQuantities(cell.trim());
    if (q.length !== 1) return null;
    const only = q[0];
    if (only.start !== 0 || only.end !== cell.trim().length) return null;
    return only.yearLike ? null : only;
}

// ── Period, scope, metric ────────────────────────────────────────────────────


/** `unstated` when no period token is present; `null` when the phrase is ambiguous (two periods). */
function periodOf(text: string): string | null {
    const t = text.toLowerCase();
    const years = new Set<string>();
    let fy = false;
    for (const m of t.matchAll(/\bfy\s?'?(\d{4}|\d{2})\b/g)) { fy = true; years.add(m[1].length === 2 ? `20${m[1]}` : m[1]); }
    for (const m of t.matchAll(/\b(fy\s?'?)?((?:19|20)\d{2})\b/g)) if (!m[1]) years.add(m[2]);
    const quarters = new Set<string>();
    for (const m of t.matchAll(/\bq([1-4])\b|\b([1-4])q\b/g)) quarters.add(m[1] ?? m[2]);
    const halves = new Set<string>();
    for (const m of t.matchAll(/\bh([12])\b/g)) halves.add(m[1]);
    if (years.size > 1 || quarters.size > 1 || halves.size > 1) return null;
    if (years.size === 0 && quarters.size === 0 && halves.size === 0) return 'unstated';
    const parts: string[] = [];
    if (years.size === 1) parts.push(`${fy ? 'fy' : ''}${[...years][0]}`);
    if (quarters.size === 1) parts.push(`q${[...quarters][0]}`);
    if (halves.size === 1) parts.push(`h${[...halves][0]}`);
    return parts.join('');
}

function scopeTokens(text: string, properNouns: ReadonlySet<string>): string[] {
    const out = new Set<string>();
    for (const w of wordsOf(text)) {
        const l = w.toLowerCase();
        if (SCOPE_WORDS.has(l)) out.add(SCOPE_ALIASES[l] ?? l);
        else if (properNouns.has(l)) out.add(l);
    }
    return [...out].sort();
}

/** Capitalised mid-sentence names (prose only) that are not metric words: part of the scope. */
function properNounsOf(text: string): Set<string> {
    const out = new Set<string>();
    for (const w of wordsOf(text)) {
        if (!/^\p{Lu}/u.test(w) || w.length < 2) continue;
        if (/^[\p{Lu}\d&-]+$/u.test(w)) continue; // acronym: a metric (ARR), or a known scope word handled by the lexicon
        const l = w.toLowerCase();
        if (STOP_WORDS.has(l) || METRIC_VOCAB.has(l) || SCOPE_WORDS.has(l) || UNIT_WORDS.has(l)) continue;
        if (/^(?:q[1-4]|h[12]|fy\d*)$/i.test(w)) continue;
        out.add(l);
    }
    return out;
}

function metricTokens(text: string, exclude: ReadonlySet<string>): string[] {
    const toks: string[] = [];
    for (const w of wordsOf(text)) {
        const l = w.toLowerCase();
        if (/^\d/.test(l) || STOP_WORDS.has(l) || UNIT_WORDS.has(l) || TOTAL_WORDS.has(l) || SCOPE_WORDS.has(l) || exclude.has(l)) continue;
        if (/^(?:q[1-4]|[1-4]q|h[12]|fy\d*)$/.test(l)) continue;
        toks.push(stem(l));
    }
    return toks.sort();
}

// ── Quantity identity (§4.5 "Canonical quantity identity") ───────────────────

export interface QuantityOccurrence {
    readonly slideId: string;
    /** The metric phrase: a card label, a column header, or a clause with its number removed. */
    readonly label: string;
    /** The figure as written, e.g. "$1.2bn". */
    readonly value: string;
    /** A wider phrase searched for scope and period words; defaults to the label. */
    readonly context?: string;
    /** An explicit segment (a table row label): becomes the scope. */
    readonly segment?: string;
    /** The binding's population when bound (§4.1): wins over any scope found in the text. */
    readonly population?: string;
    /** Capitalised names in the phrase are part of the scope (prose clauses only). */
    readonly prose?: boolean;
    /** Already-parsed number (structured data). */
    readonly parsed?: ParsedQuantity;
}

export interface QuantityKey {
    readonly metric: string;
    readonly scope: string;
    readonly unitDimension: UnitDimension;
    /** Absolute value after magnitude normalisation. */
    readonly scale: number;
    readonly period: string;
}

interface AnalysedOccurrence {
    readonly occ: QuantityOccurrence;
    readonly key: QuantityKey;
    readonly parsed: ParsedQuantity;
    readonly isTotal: boolean;
}

function analyse(occ: QuantityOccurrence): AnalysedOccurrence | null {
    const parsed = occ.parsed ?? (() => { const q = extractQuantities(occ.value); return q.length === 1 ? q[0] : null; })();
    if (!parsed || parsed.yearLike) return null;
    const context = occ.context ?? occ.label;
    const period = periodOf(`${occ.label} ${context}`);
    if (period === null) return null;
    const isTotal = wordsOf(`${occ.label} ${occ.segment ?? ''}`).some((w) => TOTAL_WORDS.has(w.toLowerCase()));
    const nouns = occ.prose ? properNounsOf(occ.label) : new Set<string>();
    let scope: string;
    if (occ.population) scope = occ.population.normalize('NFC').toLowerCase().trim() || 'unscoped';
    else if (occ.segment !== undefined) {
        const seg = [...new Set([...scopeTokens(occ.segment, new Set()), ...metricTokens(occ.segment, new Set())])].sort();
        scope = seg.length > 0 ? seg.join(' ') : 'unscoped';
    } else {
        const found = scopeTokens(`${occ.label} ${context}`, nouns);
        scope = found.length > 0 ? found.join(' ') : 'unscoped';
    }
    const metric = metricTokens(occ.label, nouns).filter((t) => !PERIOD_TOKEN_RE.test(t)).join(' ');
    if (!metric) return null;
    return { occ, key: { metric, scope, unitDimension: parsed.dimension, scale: parsed.value, period }, parsed, isTotal };
}
const PERIOD_TOKEN_RE = /^(?:\d{4}|q[1-4]|h[12])$/;

/**
 * The canonical quantity key of one occurrence (§4.5). Returns `null` when the occurrence
 * cannot be decided (no parsable figure, no metric words left, two periods in one phrase).
 */
export function quantityKey(occ: QuantityOccurrence): QuantityKey | null {
    return analyse(occ)?.key ?? null;
}

/** The stable string identity of a key — metric, scope, dimension, period (not the value). */
export function quantityKeyString(key: QuantityKey): string {
    return `${key.metric}|${key.scope}|${key.unitDimension}|${key.period}`;
}

function sameIdentity(a: QuantityKey, b: QuantityKey): boolean {
    return a.metric === b.metric && a.scope === b.scope && a.unitDimension === b.unitDimension && a.period === b.period;
}

/** §4.5 comparability: equal identity; unscoped/unstated only when both are and on the same slide. */
export function quantitiesComparable(a: { slideId: string; key: QuantityKey }, b: { slideId: string; key: QuantityKey }): boolean {
    if (!sameIdentity(a.key, b.key)) return false;
    const open = a.key.scope === 'unscoped' || a.key.period === 'unstated';
    return !open || a.slideId === b.slideId;
}

function valuesDiffer(a: ParsedQuantity, b: ParsedQuantity): boolean {
    const tol = Math.max(a.tol, b.tol);
    return Math.abs(a.value - b.value) > tol + 1e-9 * Math.max(1, Math.abs(a.value), Math.abs(b.value));
}

// ── The slide view both paths reduce to ──────────────────────────────────────

interface ListedText { readonly text: string; readonly path: string }
interface CountPair { readonly text: string; readonly path: string; readonly listCount: number }
interface ShareSet { readonly items: ReadonlyArray<{ label: string; value: number }>; readonly hint: string }
interface ScoreItem { readonly label: string; readonly value: number }

interface ViewSlide<S> {
    readonly id: string;
    readonly source: S;
    readonly title: string;
    readonly titlePath: string;
    readonly body: ListedText[];
    readonly bullets: string[];
    readonly exhibit: ParsedQuantity[];
    readonly hasExhibit: boolean;
    readonly isProcessVisual: boolean;
    readonly primitive: string;
    readonly textLength: number;
    readonly countPairs: CountPair[];
    readonly scores: ScoreItem[];
    readonly lineSeries: ReadonlyArray<{ label: string; xs: string[] }>;
    readonly shares: ShareSet[];
    readonly occurrences: QuantityOccurrence[];
}

const SHARE_HINT_RE = /\b(?:share|shares|mix|split|breakdown|composition|distribution)\b|% of\b|percent of\b/i;
const PARTIAL_HINT_RE = /\btop\s*(?:\d+|three|four|five|six|seven|eight|nine|ten)\b|\b(?:largest|leading|selected|main|major|excluding|excl\.|subset|partial)\b/i;

/** Prose clauses with exactly one decidable figure: one occurrence each. */
function proseOccurrences(slideId: string, text: string): QuantityOccurrence[] {
    const out: QuantityOccurrence[] = [];
    for (const sentence of splitSentences(text)) {
        const clauses = sentence.split(/;|,\s+|\s+(?:and|but|while|whereas)\s+/i);
        for (const clause of clauses) {
            const quantities = extractQuantities(clause).filter((q) => !q.yearLike);
            if (quantities.length !== 1) continue;
            const q = quantities[0];
            if (q.approx) continue;
            const without = `${clause.slice(0, q.start)} ${clause.slice(q.end)}`;
            if (wordsOf(without).some((w) => CHANGE_WORDS.has(w.toLowerCase()))) continue;
            // A sentence-level proper noun belongs to every clause that repeats it; keep the whole sentence's names.
            out.push({ slideId, label: without, value: q.raw, context: without, prose: true, parsed: q });
        }
    }
    return out;
}

function tableOccurrences(slideId: string, headers: readonly string[], rows: ReadonlyArray<ReadonlyArray<string>>): QuantityOccurrence[] {
    const out: QuantityOccurrence[] = [];
    const periodHeaders = headers.length > 1 && headers.slice(1).every((h) => {
        const p = periodOf(h);
        return p !== null && p !== 'unstated' && metricTokens(h, new Set()).length === 0;
    });
    for (const row of rows) {
        const rowLabel = row[0] ?? '';
        for (let c = 1; c < row.length; c++) {
            const q = cellQuantity(row[c] ?? '');
            if (!q) continue;
            if (periodHeaders) out.push({ slideId, label: rowLabel, value: row[c], context: `${rowLabel} ${headers[c] ?? ''}`, parsed: q });
            else if ((headers[c] ?? '').trim()) out.push({ slideId, label: headers[c], value: row[c], context: headers[c], segment: rowLabel, parsed: q });
        }
    }
    return out;
}

/** The single all-numeric column of a table (label column first), as ranking scores. */
function tableScores(rows: ReadonlyArray<ReadonlyArray<string>>): ScoreItem[] {
    if (rows.length < 2) return [];
    const width = Math.max(...rows.map((r) => r.length));
    const numericCols: number[] = [];
    for (let c = 1; c < width; c++) if (rows.every((r) => cellQuantity(r[c] ?? '') !== null)) numericCols.push(c);
    if (numericCols.length !== 1) return [];
    const c = numericCols[0];
    return rows.map((r) => ({ label: r[0] ?? '', value: cellQuantity(r[c])?.value ?? 0 }));
}

function tableShares(headers: readonly string[], rows: ReadonlyArray<ReadonlyArray<string>>, titleHint: string): ShareSet[] {
    const out: ShareSet[] = [];
    for (let c = 1; c < headers.length; c++) {
        const cells = rows.map((r) => cellQuantity(r[c] ?? ''));
        if (cells.length < 2 || !cells.every((q) => q && q.dimension === 'percent')) continue;
        out.push({
            items: rows.map((r, i) => ({ label: r[0] ?? '', value: (cells[i]?.value ?? 0) * 100 })),
            hint: `${titleHint} ${headers[c]} ${headers[0] ?? ''}`,
        });
    }
    return out;
}

function ordinalOfPeriod(x: string): number | null {
    const t = x.trim().toLowerCase();
    const year = t.match(/(?:^|\D)((?:19|20)\d{2})(?!\d)/)?.[1];
    const fy = t.match(/\bfy\s?'?(\d{2}|\d{4})\b/)?.[1];
    const y = fy ? (fy.length === 2 ? 2000 + Number(fy) : Number(fy)) : year ? Number(year) : null;
    const iso = t.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
    if (iso) return Number(iso[1]) * 372 + (Number(iso[2]) - 1) * 31 + Number(iso[3] ?? 0);
    const quarter = t.match(/\bq([1-4])\b|\b([1-4])q\b/);
    if (quarter) return (y ?? 0) * 372 + (Number(quarter[1] ?? quarter[2]) - 1) * 93;
    const half = t.match(/\bh([12])\b/);
    if (half) return (y ?? 0) * 372 + (Number(half[1]) - 1) * 186;
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const mi = months.findIndex((m) => new RegExp(`\\b${m}[a-z]*\\b`).test(t));
    if (mi >= 0) return (y ?? 0) * 372 + mi * 31;
    const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const di = days.findIndex((d) => new RegExp(`^${d}[a-z]*$`).test(t));
    if (di >= 0) return di;
    if (y !== null) return y * 372;
    const n = t.match(/^(?:day|week|wk|w|month|m|year|y|t|period)?\s*(\d{1,4})$/);
    if (n) return Number(n[1]);
    return null;
}

function numberWordValue(w: string): number | null {
    const map: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
    const l = w.toLowerCase();
    if (map[l] !== undefined) return map[l];
    if (/^\d{1,2}$/.test(l)) { const n = Number(l); return n >= 2 && n <= 12 ? n : null; }
    return null;
}

const COUNT_SKIP_NOUNS: ReadonlySet<string> = new Set((
    'years months weeks days hours minutes seconds quarters percent points times fold million billion thousand decades ' +
    'percentage dollars euros pounds cents steps' 
).split(/\s+/));
const COUNT_SKIP_BEFORE_RE = /(?:top|first|last|next|past|bottom|only|least|over|than|fewer|less|about|around|nearly|almost|up to|between|per|every|each)\s*$/i;

/** A count word that directly qualifies a plural noun: "four key drivers" → { n: 4, noun: 'drivers' }. */
function countClaims(text: string): Array<{ n: number; noun: string }> {
    const out: Array<{ n: number; noun: string }> = [];
    for (const m of text.matchAll(/\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})\s+((?:[\p{L}-]+\s+){0,2}?)([\p{L}]{3,}s)\b/giu)) {
        const n = numberWordValue(m[1]);
        if (n === null) continue;
        const before = text.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0);
        if (COUNT_SKIP_BEFORE_RE.test(before)) continue;
        const between = (m[2] ?? '').trim().split(/\s+/).filter(Boolean).map((w) => w.toLowerCase());
        if (between.some((w) => STOP_WORDS.has(w) && w !== 'key')) continue;
        const noun = m[3].toLowerCase();
        if (COUNT_SKIP_NOUNS.has(noun) || /ss$/.test(noun)) continue;
        // "3 %": not a count of things; "$3 billions"-style forms are skipped by the noun list.
        out.push({ n, noun });
    }
    return out;
}

// ── Storyboard → view ────────────────────────────────────────────────────────

function visualTexts(v: VisualData): string[] {
    switch (v.type) {
        case 'bar': return v.items.map((i) => i.label);
        case 'line': return v.series.flatMap((s) => [s.label, ...s.points.map((p) => p.x)]);
        case 'waterfall': return [v.base.label, ...v.deltas.map((d) => d.label)];
        case '2x2': return [v.x_axis.label, v.y_axis.label, ...v.items.map((i) => i.label)];
        case 'pyramid': return v.levels.flatMap((l) => (l.detail ? [l.label, l.detail] : [l.label]));
        case 'harvey': return [...v.columns, ...v.rows.map((r) => r.label)];
        case 'table': return [...v.columns, ...v.rows.flatMap((r) => r.cells.map((c) => c.text))];
        default: return [];
    }
}

function valueString(y: number, unit?: string): string {
    const u = (unit ?? '').trim();
    if (!u) return String(y);
    if (/%|percent/i.test(u)) return `${y}%`;
    const sym = u.match(/[$€£]/)?.[0] ?? '';
    const mag = /\b(?:bn|billion)\b/i.test(u) ? 'bn' : /\b(?:m|mn|million)\b|\$m\b|€m\b|£m\b/i.test(u) ? 'm' : /\b(?:k|thousand)\b/i.test(u) ? 'k' : '';
    return sym || mag ? `${sym}${y}${mag}` : `${y} ${u}`;
}

function storyboardView(slide: StoryboardSlide): ViewSlide<StoryboardSlide> {
    const v = slide.visual_data;
    const exhibit: ParsedQuantity[] = [];
    const scores: ScoreItem[] = [];
    const shares: ShareSet[] = [];
    const occurrences: QuantityOccurrence[] = [];
    const lineSeries: Array<{ label: string; xs: string[] }> = [];
    let visualList = 0;
    const pushStructured = (n: number, unit?: string): void => { const q = structuredQuantity(n, unit); if (q) exhibit.push(q); };
    switch (v.type) {
        case 'bar': {
            visualList = v.items.length;
            v.items.forEach((i) => { pushStructured(i.value, v.unit); scores.push({ label: i.label, value: i.value }); });
            if (v.unit && /%|percent/i.test(v.unit)) shares.push({ items: v.items.map((i) => ({ label: i.label, value: i.value })), hint: `${slide.action_title} ${v.unit}` });
            if (v.unit) v.items.forEach((i) => occurrences.push({ slideId: slide.id, label: v.unit ?? '', value: valueString(i.value, v.unit), context: v.unit, segment: i.label }));
            break;
        }
        case 'line':
            v.series.forEach((s) => { s.points.forEach((p) => pushStructured(p.y, s.unit)); lineSeries.push({ label: s.label, xs: s.points.map((p) => p.x) }); });
            break;
        case 'waterfall':
            visualList = v.deltas.length;
            pushStructured(v.base.value, v.unit);
            v.deltas.forEach((d) => pushStructured(d.value, v.unit));
            break;
        case 'table': {
            const rows = v.rows.map((r) => r.cells.map((c) => c.value ?? c.text));
            visualList = rows.length;
            rows.forEach((r) => r.slice(1).forEach((c) => { const q = cellQuantity(c); if (q) exhibit.push(q); }));
            scores.push(...tableScores(rows));
            shares.push(...tableShares(v.columns, rows, slide.action_title));
            occurrences.push(...tableOccurrences(slide.id, v.columns, rows));
            break;
        }
        case 'harvey': visualList = v.rows.length; break;
        case 'pyramid': visualList = v.levels.length; break;
        case '2x2': visualList = v.items.length; break;
        default: break;
    }
    const lines = slide.core_message.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const isBulletLine = (l: string): boolean => /^(?:[-*•◆▪]|\d{1,2}[.)])\s+/.test(l);
    const bulletLines = lines.filter(isBulletLine);
    const bulletList = bulletLines.length >= 2 ? bulletLines.length : 0;
    const bullets = (lines.length > 1 ? lines : splitSentences(slide.core_message)).map((l) => l.replace(/^(?:[-*•◆▪]\s+)/, ''));
    const prose = lines.filter((l) => !isBulletLine(l)).flatMap((l) => splitSentences(l));
    const body: ListedText[] = splitSentences(slide.core_message).map((s, i) => ({ text: s, path: `core_message.${i}` }));
    const listCount = visualList > 0 && bulletList === 0 ? visualList : bulletList > 0 && visualList === 0 ? bulletList : 0;
    const countPairs: CountPair[] = listCount > 0
        ? [{ text: slide.action_title, path: 'action_title', listCount }, ...prose.map((s, i) => ({ text: s, path: `core_message.${i}`, listCount }))]
        : [];
    occurrences.push(...proseOccurrences(slide.id, slide.action_title), ...proseOccurrences(slide.id, slide.core_message));
    return {
        id: slide.id, source: slide, title: slide.action_title, titlePath: 'action_title', body, bullets, exhibit,
        hasExhibit: v.type !== 'bullets' && v.type !== 'none', isProcessVisual: v.type === 'process-flow',
        primitive: v.type, textLength: slide.core_message.length + visualTexts(v).join('').length,
        countPairs, scores, lineSeries, shares, occurrences,
    };
}

// ── IR → view ────────────────────────────────────────────────────────────────

const TEXT_KINDS: ReadonlySet<Block['kind']> = new Set(['heading', 'subhead', 'paragraph', 'caption', 'callout']);
const LIST_KINDS: ReadonlySet<Block['kind']> = new Set(['bullets', 'stat-grid', 'process-flow', 'table', 'bar-chart', 'pyramid']);

function listCountOf(b: Block): number {
    switch (b.kind) {
        case 'bullets': return b.items.length;
        case 'stat-grid': return b.cards.length;
        case 'process-flow': return b.steps.length;
        case 'table': return b.rows.length;
        case 'bar-chart': return b.bars.length;
        case 'pyramid': return b.levels.length;
        default: return 0;
    }
}

function blockText(b: Block): string[] {
    switch (b.kind) {
        case 'heading': case 'paragraph': case 'subhead': case 'caption': case 'callout': return [b.text];
        case 'bullets': return b.items;
        case 'stat-grid': return b.cards.flatMap((c) => [c.value, c.label]);
        case 'bar-chart': return [...b.bars.map((x) => x.label), ...(barFigures(b)?.texts ?? [])];
        case 'process-flow': return b.steps.flatMap((s) => (s.sub ? [s.title, s.sub] : [s.title]));
        case 'table': return [...b.headers, ...b.rows.flat()];
        case 'waterfall': return [b.base.label, ...b.deltas.map((d) => d.label)];
        case 'line-chart': return b.series.flatMap((s) => [s.label, ...s.points.map((p) => p.x)]);
        case 'pyramid': return b.levels.flatMap((l) => (l.detail ? [l.label, l.detail] : [l.label]));
        default: return [];
    }
}

function irView(slide: SlideIr): ViewSlide<SlideIr> {
    const title = slide.title ?? slide.action_title ?? '';
    const containers: Block[][] = [slide.blocks];
    for (const b of slide.blocks) if (b.kind === 'two-column') containers.push(b.left as Block[], b.right as Block[]);
    const leaves = containers.flat().filter((b) => b.kind !== 'two-column');
    const exhibit: ParsedQuantity[] = [];
    const scores: ScoreItem[] = [];
    const shares: ShareSet[] = [];
    const occurrences: QuantityOccurrence[] = [];
    const lineSeries: Array<{ label: string; xs: string[] }> = [];
    const body: ListedText[] = [];
    const bullets: string[] = [];
    const countPairs: CountPair[] = [];
    let textLength = 0;
    let hasExhibit = false;
    let isProcessVisual = false;
    let lists = 0;
    let soleListCount = 0;
    const addExhibit = (q: ParsedQuantity | null): void => { if (q) exhibit.push(q); };
    leaves.forEach((b, bi) => {
        textLength += blockText(b).join('').length;
        if (LIST_KINDS.has(b.kind)) { lists++; soleListCount = listCountOf(b); }
        const path = `blocks.${bi}`;
        switch (b.kind) {
            case 'paragraph': case 'callout': case 'caption':
                splitSentences(b.text).forEach((s, i) => body.push({ text: s, path: `${path}.text.${i}` }));
                break;
            case 'bullets':
                b.items.forEach((t, i) => { body.push({ text: t, path: `${path}.items.${i}` }); bullets.push(t); });
                break;
            case 'stat-grid':
                hasExhibit = true;
                b.cards.forEach((c) => {
                    addExhibit(cellQuantity(c.value));
                    const q = cellQuantity(c.value);
                    if (q) occurrences.push({ slideId: slide.id, label: c.label, value: c.value, parsed: q });
                });
                break;
            case 'bar-chart': {
                hasExhibit = true;
                const real = barFigures(b);
                if (real) {
                    b.bars.forEach((x, i) => { addExhibit(structuredQuantity(real.values[i], b.unit ?? b.axisLabel)); scores.push({ label: x.label, value: real.values[i] }); });
                    // Only percentages can be parts of a whole.
                    if (real.percent) shares.push({ items: b.bars.map((x, i) => ({ label: x.label, value: real.values[i] })), hint: `${title} ${b.axisLabel ?? ''} ${b.caption ?? ''}` });
                    break;
                }
                b.bars.forEach((x) => { addExhibit(structuredQuantity(x.pct, '%')); scores.push({ label: x.label, value: x.pct }); });
                shares.push({ items: b.bars.map((x) => ({ label: x.label, value: x.pct })), hint: `${title} ${b.axisLabel ?? ''} ${b.caption ?? ''}` });
                break;
            }
            case 'table':
                hasExhibit = true;
                b.rows.forEach((r) => r.slice(1).forEach((c) => addExhibit(cellQuantity(c))));
                scores.push(...tableScores(b.rows));
                shares.push(...tableShares(b.headers, b.rows, `${title} ${b.caption ?? ''}`));
                occurrences.push(...tableOccurrences(slide.id, b.headers, b.rows));
                break;
            case 'line-chart':
                hasExhibit = true;
                b.series.forEach((s) => { s.points.forEach((p) => addExhibit(structuredQuantity(p.y, b.unit))); lineSeries.push({ label: s.label, xs: s.points.map((p) => p.x) }); });
                break;
            case 'waterfall':
                hasExhibit = true;
                addExhibit(structuredQuantity(b.base.value, b.unit));
                b.deltas.forEach((d) => addExhibit(structuredQuantity(d.value, b.unit)));
                break;
            case 'process-flow': hasExhibit = true; isProcessVisual = true; break;
            case 'pyramid': case 'svg': case 'image': case 'custom': hasExhibit = true; break;
            default: break;
        }
    });
    // Count claims: a text block directly followed by a list in its own container, and the title over a slide's sole list.
    for (const container of containers) {
        container.forEach((b, i) => {
            const next = container[i + 1];
            if (!TEXT_KINDS.has(b.kind) || !next || !LIST_KINDS.has(next.kind)) return;
            for (const text of blockText(b)) countPairs.push({ text, path: `blocks.${i}`, listCount: listCountOf(next) });
        });
    }
    if (lists === 1) countPairs.push({ text: title, path: 'title', listCount: soleListCount });
    // Prose clauses for the same-slide value checks.
    occurrences.push(...proseOccurrences(slide.id, title));
    for (const t of body) occurrences.push(...proseOccurrences(slide.id, t.text));
    const firstExhibit = slide.blocks.find((b) => !TEXT_KINDS.has(b.kind));
    return {
        id: slide.id, source: slide, title, titlePath: 'title', body, bullets, exhibit, hasExhibit, isProcessVisual,
        primitive: firstExhibit ? firstExhibit.kind : 'text', textLength, countPairs, scores, lineSeries, shares, occurrences,
    };
}

// ── The checks ───────────────────────────────────────────────────────────────

export interface SlideCheckOptions<S> {
    /** Character budget of a slide's layout (§2.4); return undefined when unknown (FILL-* skip). */
    readonly budgetFor?: (slide: S) => number | undefined;
    /** The outline is written under the content contract, so a visual drawn from lines needs those lines. */
    readonly outlineItems?: boolean;
}

export interface SlideCheckResult {
    readonly findings: Finding[];
    readonly passes: PassVerdict[];
}

class Collector {
    readonly findings: Finding[] = [];
    readonly passes: PassVerdict[] = [];
    private readonly counters = new Map<string, number>();
    constructor(private readonly path: PlanMode, private readonly kind: FindingEvidence['kind']) {}
    fail(code: string, slideId: string, subject: Finding['subject'], detail: string): void {
        const k = `${code}:${slideId}`;
        const n = this.counters.get(k) ?? 0;
        this.counters.set(k, n + 1);
        this.findings.push(codeFinding(code, `${code}:${slideId}:${n}`, subject, this.kind, detail, this.path));
    }
    pass(code: string, subject: Finding['subject']): void {
        this.passes.push({ predicate: code, subject });
    }
}

const FINITE_VERBS: ReadonlySet<string> = new Set((
    'is are was were be been am has have had do does did will would can could should may might must shall ' +
    'grew grow grows fell fall falls rose rise rises drive drives drove cut cuts cutting reduce reduces increase increases decrease ' +
    'decreases improve improves lead leads led show shows showed need needs require requires make makes made become becomes miss ' +
    'misses meet meets exceed exceeds beat beats reach reaches double doubles halve halves invest invests fund funds win wins lose loses ' +
    'save saves gain gains keep keeps deliver delivers unlock unlocks enable enables stop stops start starts build builds ' +
    'support supports offer offers add adds remove removes change changes outperform outperforms'
).split(/\s+/));

function hasFiniteVerb(words: readonly string[]): boolean {
    return words.some((w) => {
        const l = w.toLowerCase();
        return FINITE_VERBS.has(l) || (l.length >= 4 && (l.endsWith('ed') || (l.endsWith('s') && !l.endsWith('ss') && !l.endsWith('us'))));
    });
}

function normaliseTitle(title: string): string {
    return title.normalize('NFC').toLowerCase().replace(/^\s*(?:slide\s*)?\d+\s*[.):-]\s*/, '').replace(/[^\p{L}\p{N}&\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

const NUMBER_WORD_RE = /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|billion|half|double|doubled|doubles|triple|tripled|twice|thrice|third|quarter|tenfold)\b/i;

function titleStatesNumber(title: string): boolean {
    return extractQuantities(title).length > 0 || NUMBER_WORD_RE.test(title);
}

function checkTitleTopic<S>(v: ViewSlide<S>, c: Collector): void {
    const title = v.title.trim();
    if (!title) return;
    const words = wordsOf(title);
    const topicMax = SLIDE_CHECK_THRESHOLDS.titles.topicMaxWords;
    const generic = GENERIC_TITLES.has(normaliseTitle(title));
    const shortNoVerb = words.length <= topicMax && !hasFiniteVerb(words);
    if (generic || shortNoVerb) {
        c.fail('TI-TOPIC', v.id, { slideId: v.id, path: v.titlePath }, `Title "${title}" is a topic label, not a claim.`);
    } else {
        c.pass('TI-TOPIC', { slideId: v.id, path: v.titlePath });
    }
}

function checkTitleUnquant<S>(v: ViewSlide<S>, c: Collector): void {
    if (v.exhibit.length < 2 || !v.title.trim()) return;
    if (titleStatesNumber(v.title)) c.pass('TI-UNQUANT', { slideId: v.id, path: v.titlePath });
    else c.fail('TI-UNQUANT', v.id, { slideId: v.id, path: v.titlePath }, `The slide shows ${v.exhibit.length} figures but its title states none.`);
}

function sameValue(a: ParsedQuantity, b: ParsedQuantity): boolean {
    return Math.abs(a.value - b.value) <= 1e-9 * Math.max(1, Math.abs(a.value));
}

function checkBodyRestate<S>(v: ViewSlide<S>, c: Collector): void {
    if (v.exhibit.length === 0 || v.body.length === 0) return;
    const informative = v.exhibit.filter((q) => !(Number.isInteger(q.value) && Math.abs(q.value) < 10 && (q.dimension === 'count' || q.dimension === 'other')));
    if (informative.length < 2) return;
    const matched = new Set<number>();
    let sentencesWithExhibit = 0;
    for (const s of v.body) {
        const nums = extractQuantities(s.text).filter((q) => !q.yearLike);
        let any = false;
        for (const q of nums) {
            const i = informative.findIndex((e) => sameValue(e, q));
            if (i >= 0) { matched.add(i); any = true; }
        }
        if (any) sentencesWithExhibit++;
    }
    const restated = matched.size >= 2 && sentencesWithExhibit === v.body.length;
    if (restated) c.fail('BODY-RESTATE', v.id, { slideId: v.id }, `The body repeats ${matched.size} of the exhibit's own figures and adds no driver, caveat or so-what.`);
    else c.pass('BODY-RESTATE', { slideId: v.id });
}

type OrdinalMarker = { kind: 'num'; n: number } | { kind: 'rank'; rank: number } | { kind: 'seq' } | { kind: 'final' };

function ordinalMarker(raw: string): OrdinalMarker | null {
    const t = raw.trim().replace(/^[-*•◆▪]\s+/, '').toLowerCase();
    const step = t.match(/^step\s*(\d{1,2})\b/);
    if (step) return { kind: 'num', n: Number(step[1]) };
    const num = t.match(/^(\d{1,2})\s*[.)](?!\d)/);
    if (num) return { kind: 'num', n: Number(num[1]) };
    const ranks: Array<[RegExp, number]> = [[/^(?:first|firstly|1st)\b/, 1], [/^(?:second|secondly|2nd)\b/, 2], [/^(?:third|thirdly|3rd)\b/, 3], [/^(?:fourth|4th)\b/, 4], [/^(?:fifth|5th)\b/, 5]];
    for (const [re, rank] of ranks) if (re.test(t)) return { kind: 'rank', rank };
    if (/^(?:then|next|after that|afterwards|subsequently|following that)\b/.test(t)) return { kind: 'seq' };
    if (/^(?:finally|lastly|last of all|in the end)\b/.test(t)) return { kind: 'final' };
    return null;
}

function longestOrdinalRun(items: readonly string[]): number {
    let best = 0;
    let run = 0;
    let last = -1;
    for (const item of items) {
        const m = ordinalMarker(item);
        if (!m) { run = 0; last = -1; continue; }
        let rank: number;
        if (m.kind === 'num') rank = m.n;
        else if (m.kind === 'rank') rank = m.rank;
        else if (m.kind === 'final') rank = 99;
        else rank = last >= 0 ? last + 1 : 1;
        if (run > 0 && rank <= last) run = 0;
        run += 1;
        last = rank;
        best = Math.max(best, run);
    }
    return best;
}

function checkProcessAsText<S>(v: ViewSlide<S>, c: Collector): void {
    if (v.isProcessVisual || v.bullets.length === 0) return;
    const run = longestOrdinalRun(v.bullets);
    if (run >= SLIDE_CHECK_THRESHOLDS.process.minSteps) {
        c.fail('PROCESS-AS-TEXT', v.id, { slideId: v.id }, `${run} bullets read as ordered steps; a process or timeline would show the sequence.`);
    } else {
        c.pass('PROCESS-AS-TEXT', { slideId: v.id });
    }
}

function checkFill<S>(v: ViewSlide<S>, c: Collector, opts: SlideCheckOptions<S> | undefined): void {
    const budget = opts?.budgetFor?.(v.source);
    if (budget === undefined || !Number.isFinite(budget) || budget <= 0) return;
    const ratio = v.textLength / budget;
    const { low, high } = SLIDE_CHECK_THRESHOLDS.fill;
    const pct = Math.round(ratio * 100);
    if (ratio < low) c.fail('FILL-LOW', v.id, { slideId: v.id }, `Content fills ${pct}% of the layout budget (below ${Math.round(low * 100)}%).`);
    else c.pass('FILL-LOW', { slideId: v.id });
    if (ratio > high) c.fail('FILL-HIGH', v.id, { slideId: v.id }, `Content fills ${pct}% of the layout budget (above ${Math.round(high * 100)}%).`);
    else c.pass('FILL-HIGH', { slideId: v.id });
}

function checkDiversity<S>(views: ReadonlyArray<ViewSlide<S>>, c: Collector): void {
    const { minBodySlides, maxShare } = SLIDE_CHECK_THRESHOLDS.diversity;
    if (views.length < minBodySlides) return;
    const counts = new Map<string, string[]>();
    for (const v of views) counts.set(v.primitive, [...(counts.get(v.primitive) ?? []), v.id]);
    let top: [string, string[]] | undefined;
    for (const e of counts) if (!top || e[1].length > top[1].length) top = e;
    if (top && top[1].length / views.length > maxShare) {
        c.fail('DIVERSITY-LOW', 'deck', { relatedSlideIds: top[1] }, `${top[1].length} of ${views.length} body slides use "${top[0]}".`);
    } else {
        c.pass('DIVERSITY-LOW', {});
    }
}

function checkCount<S>(v: ViewSlide<S>, c: Collector): void {
    for (const p of v.countPairs) {
        for (const claim of countClaims(p.text)) {
            if (claim.n !== p.listCount) {
                c.fail('X-COUNT', v.id, { slideId: v.id, path: p.path }, `Text says ${claim.n} ${claim.noun} but the adjacent list has ${p.listCount} items.`);
            } else {
                c.pass('X-COUNT', { slideId: v.id, path: p.path });
            }
        }
    }
}

const RANK_HIGH_RE = /\b(?:first|top|tops|leading|leads|lead|largest|biggest|highest|best|#1|number one|dominant|dominates)\b/i;
const RANK_LOW_RE = /\b(?:lowest|smallest|least|worst|bottom|last|trails|lags)\b/i;

function checkRank<S>(v: ViewSlide<S>, c: Collector): void {
    if (v.scores.length < 2 || !v.title.trim()) return;
    const high = RANK_HIGH_RE.test(v.title);
    const low = RANK_LOW_RE.test(v.title);
    if (high === low) return; // no ranking word, or two opposite ones: undecidable
    const titleNorm = ` ${normaliseTitle(v.title)} `;
    const named = v.scores.filter((s) => {
        const l = normaliseTitle(s.label);
        return l.length >= 3 && titleNorm.includes(` ${l} `);
    });
    if (named.length !== 1) return;
    const values = v.scores.map((s) => s.value);
    const target = high ? Math.max(...values) : Math.min(...values);
    if (named[0].value === target) c.pass('X-RANK', { slideId: v.id, path: v.titlePath });
    else c.fail('X-RANK', v.id, { slideId: v.id, path: v.titlePath }, `The title ranks "${named[0].label}" ${high ? 'first' : 'last'} but its score is ${named[0].value}, not the ${high ? 'maximum' : 'minimum'} ${target}.`);
}

function checkLine<S>(v: ViewSlide<S>, c: Collector): void {
    v.lineSeries.forEach((s, si) => {
        const ords = s.xs.map(ordinalOfPeriod);
        const ordered = ords.every((o) => o !== null) && ords.every((o, i) => i === 0 || o >= ords[i - 1]);
        const subject = { slideId: v.id, path: `series.${si}` };
        if (ordered) c.pass('V-LINE-UNORDERED', subject);
        else c.fail('V-LINE-UNORDERED', v.id, subject, `Line "${s.label}" runs over categories that are not ordered periods: ${s.xs.slice(0, 4).join(', ')}.`);
    });
}

function checkShares<S>(v: ViewSlide<S>, c: Collector): void {
    const { target, tolerance } = SLIDE_CHECK_THRESHOLDS.shareSum;
    v.shares.forEach((set, i) => {
        if (set.items.length < 2 || !SHARE_HINT_RE.test(set.hint) || PARTIAL_HINT_RE.test(set.hint)) return;
        if (/\b(?:index|indexed|relative)\b/i.test(set.hint)) return;
        const sum = set.items.reduce((a, x) => a + x.value, 0);
        const subject = { slideId: v.id, path: `shares.${i}` };
        if (Math.abs(sum - target) > tolerance + 1e-9) c.fail('V-SHARE-SUM', v.id, subject, `Shares sum to ${Math.round(sum * 10) / 10}, not ${target} (±${tolerance}).`);
        else c.pass('V-SHARE-SUM', subject);
    });
}

function analyseAll<S>(views: ReadonlyArray<ViewSlide<S>>): AnalysedOccurrence[] {
    const out: AnalysedOccurrence[] = [];
    for (const v of views) for (const occ of v.occurrences) { const a = analyse(occ); if (a) out.push(a); }
    return out;
}

function checkValues(all: readonly AnalysedOccurrence[], sameSlideOnly: boolean, c: Collector): void {
    const groups = new Map<string, AnalysedOccurrence[]>();
    for (const a of all) {
        if (a.isTotal || a.parsed.approx) continue;
        const k = quantityKeyString(a.key);
        groups.set(k, [...(groups.get(k) ?? []), a]);
    }
    for (const [keyStr, group] of groups) {
        const conflicted = new Set<AnalysedOccurrence>();
        const compared = new Set<AnalysedOccurrence>();
        const seen = new Set<string>();
        let reported = 0;
        for (let i = 0; i < group.length; i++) {
            for (let j = i + 1; j < group.length; j++) {
                const a = group[i];
                const b = group[j];
                if (sameSlideOnly && a.occ.slideId !== b.occ.slideId) continue;
                if (a.parsed.currency && b.parsed.currency && a.parsed.currency !== b.parsed.currency) continue;
                if (!quantitiesComparable({ slideId: a.occ.slideId, key: a.key }, { slideId: b.occ.slideId, key: b.key })) continue;
                compared.add(a); compared.add(b);
                if (!valuesDiffer(a.parsed, b.parsed)) continue;
                conflicted.add(a); conflicted.add(b);
                const pairKey = `${a.occ.slideId}|${b.occ.slideId}|${a.parsed.value}|${b.parsed.value}`;
                if (seen.has(pairKey) || reported >= 5) continue;
                seen.add(pairKey);
                reported++;
                c.fail('X-VALUE', a.occ.slideId, {
                    slideId: a.occ.slideId, occurrence: keyStr,
                    relatedSlideIds: b.occ.slideId === a.occ.slideId ? undefined : [b.occ.slideId],
                }, `"${a.key.metric}" is ${a.parsed.raw} here and ${b.parsed.raw}${b.occ.slideId === a.occ.slideId ? ' on the same slide' : ` on slide ${b.occ.slideId}`}.`);
            }
        }
        const passed = new Set<string>();
        for (const a of compared) {
            if (conflicted.has(a) || passed.has(a.occ.slideId)) continue;
            passed.add(a.occ.slideId);
            c.pass('X-VALUE', { slideId: a.occ.slideId, occurrence: keyStr });
        }
    }
}

function checkPartWhole(all: readonly AnalysedOccurrence[], c: Collector): void {
    const bySlide = new Map<string, AnalysedOccurrence[]>();
    for (const a of all) {
        if (a.key.unitDimension === 'percent' || a.parsed.approx) continue;
        bySlide.set(a.occ.slideId, [...(bySlide.get(a.occ.slideId) ?? []), a]);
    }
    for (const [slideId, list] of bySlide) {
        const wholes = list.filter((a) => a.isTotal);
        for (const whole of wholes) {
            const parts = list.filter((a) => !a.isTotal
                && a.key.metric === whole.key.metric
                && a.key.unitDimension === whole.key.unitDimension
                && a.key.period === whole.key.period
                && a.key.scope !== 'unscoped'
                && (!a.parsed.currency || !whole.parsed.currency || a.parsed.currency === whole.parsed.currency));
            const keyStr = quantityKeyString(whole.key);
            const bad = parts.filter((p) => p.parsed.value > whole.parsed.value + Math.max(p.parsed.tol, whole.parsed.tol) + 1e-9 * Math.abs(whole.parsed.value));
            for (const p of bad) {
                c.fail('X-PART-WHOLE', slideId, { slideId, occurrence: keyStr }, `Part "${p.parsed.raw}" (${p.key.scope}) is larger than the stated total ${whole.parsed.raw}.`);
            }
            if (parts.length > 0 && bad.length === 0) c.pass('X-PART-WHOLE', { slideId, occurrence: keyStr });
        }
    }
}

function runChecks<S>(views: ReadonlyArray<ViewSlide<S>>, kind: 'storyboard' | 'ir-text', path: PlanMode, opts: SlideCheckOptions<S> | undefined): SlideCheckResult {
    const c = new Collector(path, kind);
    for (const v of views) {
        checkTitleTopic(v, c);
        checkTitleUnquant(v, c);
        checkBodyRestate(v, c);
        checkProcessAsText(v, c);
        checkFill(v, c, opts);
        checkCount(v, c);
        checkRank(v, c);
        checkLine(v, c);
        checkShares(v, c);
    }
    checkDiversity(views, c);
    const all = analyseAll(views);
    // Direct path: no binding, so values are compared within one slide only (§2.5).
    checkValues(all, path === 'direct', c);
    checkPartWhole(all, c);
    return { findings: c.findings, passes: c.passes };
}

// ── BODY-MULTI (storyboard only) ─────────────────────────────────────────────

function checkBodyMulti(slide: StoryboardSlide, c: Collector): void {
    const cited = splitSentences(slide.core_message)
        .map((s, i) => ({
            i,
            ids: new Set(slide.evidence_span_ids.filter((id) => new RegExp(`(?:^|[^\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(s))),
        }))
        .filter((s) => s.ids.size > 0);
    if (cited.length < 2) return;
    const disjoint = cited.some((a, ai) => cited.some((b, bi) => bi > ai && ![...a.ids].some((id) => b.ids.has(id))));
    if (disjoint) c.fail('BODY-MULTI', slide.id, { slideId: slide.id, path: 'core_message' }, 'The core message holds two sentences backed by different, unrelated evidence: two messages on one slide.');
    else c.pass('BODY-MULTI', { slideId: slide.id, path: 'core_message' });
}

// ── VISUAL-NO-LINES (storyboard under the content contract) ─────────────────

/** A requested exhibit whose content the outline never wrote: the slide would silently be text. */
function checkVisualLines(slide: StoryboardSlide, c: Collector): void {
    const missing = missingLinesFor(slide.visual_data.type, outlineItems(slide.id, slide.points));
    if (missing) c.fail('VISUAL-NO-LINES', slide.id, { slideId: slide.id, path: 'points' }, `A ${slide.visual_data.type} was asked for, but no line starts with ${missing}. Write one such line per item the sources state; if they state none, use "bullets".`);
    else c.pass('VISUAL-NO-LINES', { slideId: slide.id, path: 'points' });
}

// ── Public entry points ──────────────────────────────────────────────────────

/**
 * All storyline-path checks over a storyboard (storyboard slides are all content slides,
 * so TI-TOPIC runs on every one). Never throws: an internal exception yields no findings.
 */
export function runStoryboardChecks(storyboard: ConsultantStoryboard, opts?: SlideCheckOptions<StoryboardSlide>): SlideCheckResult {
    try {
        const views = storyboard.slides.map(storyboardView);
        const result = runChecks(views, 'storyboard', 'storyline', opts);
        const c = new Collector('storyline', 'storyboard');
        storyboard.slides.forEach((s) => checkBodyMulti(s, c));
        if (opts?.outlineItems) storyboard.slides.forEach((s) => checkVisualLines(s, c));
        return { findings: [...result.findings, ...c.findings], passes: [...result.passes, ...c.passes] };
    } catch (e) {
        logger.debug('Presentation', `slide-checks-skipped (storyboard): ${e instanceof Error ? e.message : String(e)}`);
        return { findings: [], passes: [] };
    }
}

/**
 * The direct-path subset (§2.5 item 2) over a finished IR deck: no BODY-MULTI, and the
 * value checks compare within one slide only. Section, closing and title slides carry no
 * blocks and are skipped. Never throws.
 */
export function runIrChecks(deck: SlideDeckIr, opts?: SlideCheckOptions<SlideIr>): SlideCheckResult {
    try {
        const views = deck.slides.filter((s) => s.type === 'content').map(irView);
        return runChecks(views, 'ir-text', 'direct', opts);
    } catch (e) {
        logger.debug('Presentation', `slide-checks-skipped (ir): ${e instanceof Error ? e.message : String(e)}`);
        return { findings: [], passes: [] };
    }
}

/**
 * The quantity-key strings of one IR slide that can link it to another slide (§5.4 dependency
 * groups): only keys with a stated scope and period, because an open key is comparable on one
 * slide only (§4.5). Any slide type; pure; never throws.
 */
export function irSharedQuantityKeys(slide: SlideIr): string[] {
    try {
        const out = new Set<string>();
        for (const occ of irView(slide).occurrences) {
            const key = quantityKey(occ);
            if (key && key.scope !== 'unscoped' && key.period !== 'unstated') out.add(quantityKeyString(key));
        }
        return [...out];
    } catch (e) {
        logger.debug('Presentation', `quantity-keys-skipped: ${e instanceof Error ? e.message : String(e)}`);
        return [];
    }
}

// ── Shared word helpers (exec-summary check) ─────────────────────────────────

/** Lower-case, stemmed content words: no stop words, units, numbers or period tokens. */
export function contentWords(text: string): Set<string> {
    const out = new Set<string>();
    for (const w of wordsOf(text)) {
        const l = w.toLowerCase();
        if (l.length < 3 || /^\d/.test(l) || STOP_WORDS.has(l) || UNIT_WORDS.has(l) || /^(?:q[1-4]|h[12]|fy\d*)$/.test(l)) continue;
        out.add(stem(l));
    }
    return out;
}

/** Capitalised names that are not the sentence's first word (lower-cased). */
export function namedEntities(text: string): Set<string> {
    const out = new Set<string>();
    for (const sentence of splitSentences(text)) {
        wordsOf(sentence).forEach((w, i) => {
            if (i === 0 || w.length < 2 || !/^\p{Lu}/u.test(w)) return;
            if (/^(?:Q[1-4]|H[12]|FY\d*)$/.test(w)) return;
            const l = w.toLowerCase();
            if (!STOP_WORDS.has(l)) out.add(l);
        });
    }
    return out;
}
