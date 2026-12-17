/**
 * The "sections" summary of a meeting note (glance v2): the stored contract. Pure, and a leaf: it imports nothing from the pipeline,
 * so the parser, the prompt and the renderer can all depend on it without a cycle.
 *
 * A v2 glance is a short list of typed sections the model chose for this meeting (a decision, a risk, key figures, options, a sequence,
 * context, one quote). The code, not the model, decides their order. Everything stored here has already been grounded in the
 * transcript and made safe by the parser; `isGlanceV2` re-checks it without changing it, so a stored file that fails is regenerated.
 */

export const GLANCE_TAGS = [
    'Decision', 'Schedule risk', 'Cost', 'Commercial', 'Technical', 'Regulatory', 'Dependency',
    'Open question', 'Financing', 'Customer', 'People', 'Context',
] as const;
export type GlanceTag = typeof GLANCE_TAGS[number];

export type SectionKind = 'decision' | 'risk' | 'figures' | 'options' | 'sequence' | 'context' | 'quote';
/** The order sections are rendered in, whatever order the model gave. */
export const SECTION_ORDER: readonly SectionKind[] = ['decision', 'risk', 'figures', 'options', 'sequence', 'context', 'quote'];

export interface SectionHead { heading: string; tag?: GlanceTag; at: string }
export type Figure = { label: string; at: string } & ({ value: string; from?: undefined; to?: undefined } | { from: string; to: string; value?: undefined });
export interface GlanceOption { name: string; pros: string[]; cons: string[] }
export interface GlanceStep { title: string; detail?: string }

export type GlanceSection =
    | (SectionHead & { kind: 'decision'; points: string[] })
    | (SectionHead & { kind: 'risk' | 'context'; text: string })
    | (SectionHead & { kind: 'figures'; figures: Figure[] })
    | (SectionHead & { kind: 'options'; options: GlanceOption[] })
    | (SectionHead & { kind: 'sequence'; steps: GlanceStep[] })
    | { kind: 'quote'; at: string; text: string; speaker?: string };

export interface GlanceV2 { schemaVersion: 2; subtitle?: string; sections: GlanceSection[] }

/** What is stored and shown at most. A heading and a figure value have room above what the prompt asks for (`SECTIONS_ASKS`), so one that runs a little long is kept whole. */
export const SECTIONS_BOUNDS = {
    title: 80, subtitle: 300, sections: 5, heading: 100, text: 300,
    points: { min: 1, max: 4, chars: 320 },
    figures: { min: 1, max: 4, label: 60, value: 48 },
    options: { min: 2, max: 3, name: 60, prosCons: 3, chars: 120 },
    steps: { min: 2, max: 6, title: 60, detail: 140 },
    quote: 280, speaker: 60,
    /** Everything a reader sees in the summary, summed */
    visibleChars: 2400,
} as const;

/** The lengths the prompt asks for where the stored bound is wider. */
export const SECTIONS_ASKS = { point: 200, subtitle: 160, heading: 60, figureValue: 24 } as const;

const B = SECTIONS_BOUNDS;
/** The largest body one section can carry, in characters. */
const MAX_BODY = Math.max(
    B.points.max * B.points.chars,
    B.text,
    B.figures.max * (B.figures.label + 3 * B.figures.value + 8),
    B.options.max * (B.options.name + 2 * B.options.prosCons * B.options.chars),
    B.steps.max * (B.steps.title + B.steps.detail),
);
/** The reply the sections prompt may need, JSON overhead included: the basis of the output cap. */
export const SECTIONS_OUT_CHARS = Math.ceil((B.title + B.subtitle + B.sections * (B.heading + 16 + 8 + MAX_BODY)) * 1.25);

// ---- safe text --------------------------------------------------------------------------------------------------------------

/**
 * Sequences that would turn one line of text into structure or into a fetch when the note renders: a line break, an owned-block marker,
 * a block id, a leading heading, quote, list or checkbox marker, a callout opener, an embed or image, a wikilink or link, raw HTML, and the
 * inline syntax of Markdown and Obsidian: emphasis markers and backslash escapes (either could also break the renderer's own
 * `**value**`), an Obsidian comment, highlight or strikethrough, inline math (two dollar signs), a footnote, and a tag.
 */
const UNSAFE: readonly RegExp[] = [
    /[\r\n]/, /<!--|-->/, /\^aio-/, /^\s*(?:#|>|[-*+]\s|\d+[.)]\s|\[[ xX]?\])/, /\[!/, /!\[/, /\[\[/, /\]\(/, /<[A-Za-z/!]/,
    /[*\\]/, /__/, /%%/, /==/, /~~/, /\$[^$]*\$/, /\^\[|\[\^/, /(?:^|\s)#[\p{L}\p{N}_]/u,
];

/** Text that is one plain line with nothing that could open structure. Headings also may not carry `|`. */
export function isSafeText(s: string, heading = false): boolean {
    if (s !== s.trim() || s === '') return false;
    if (heading && s.includes('|')) return false;
    return UNSAFE.every((r) => !r.test(s));
}

// ---- the canonical validator ------------------------------------------------------------------------------------------------

/** A time exactly as `formatClock` writes it: `mm:ss`, or `h:mm:ss` with no leading zero on the hour. */
const CLOCK = /^(?:[1-9]\d*:)?[0-5]\d:[0-5]\d$/;
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown, max: number, heading = false): x is string => typeof x === 'string' && x.length <= max && isSafeText(x, heading);
const optStr = (x: unknown, max: number): boolean => x === undefined || str(x, max);
const list = (x: unknown, min: number, max: number): x is unknown[] => Array.isArray(x) && x.length >= min && x.length <= max;
const strList = (x: unknown, min: number, max: number, chars: number): boolean => list(x, min, max) && x.every((e) => str(e, chars));
const isTag = (x: unknown): boolean => x === undefined || (typeof x === 'string' && (GLANCE_TAGS as readonly string[]).includes(x));

/** Characters a reader sees in one section. */
export function visibleChars(s: GlanceSection): number {
    switch (s.kind) {
        case 'quote': return s.text.length + (s.speaker?.length ?? 0);
        case 'decision': return s.heading.length + s.points.reduce((n, p) => n + p.length, 0);
        case 'risk': case 'context': return s.heading.length + s.text.length;
        case 'figures': return s.heading.length + s.figures.reduce((n, f) => n + f.label.length + (f.value ?? `${f.from}${f.to}`).length, 0);
        case 'options': return s.heading.length + s.options.reduce((n, o) => n + o.name.length + [...o.pros, ...o.cons].join('').length, 0);
        case 'sequence': return s.heading.length + s.steps.reduce((n, t) => n + t.title.length + (t.detail?.length ?? 0), 0);
    }
}

function isFigure(f: unknown): boolean {
    if (!isObj(f) || !str(f.label, B.figures.label) || typeof f.at !== 'string' || !CLOCK.test(f.at)) return false;
    if (f.value !== undefined) return f.from === undefined && f.to === undefined && str(f.value, B.figures.value);
    return str(f.from, B.figures.value) && str(f.to, B.figures.value);
}

/** The fields each kind may carry: a field of another kind is a malformed section, not an ignored one. */
const KEYS: Record<SectionKind, readonly string[]> = {
    decision: ['points'], risk: ['text'], context: ['text'], figures: ['figures'], options: ['options'], sequence: ['steps'], quote: ['text', 'speaker'],
};

function isSection(s: unknown): s is GlanceSection {
    if (!isObj(s) || typeof s.at !== 'string' || !CLOCK.test(s.at)) return false;
    const kind = s.kind as SectionKind;
    if (!SECTION_ORDER.includes(kind)) return false;
    const allowed = new Set(['kind', 'at', ...(kind === 'quote' ? [] : ['heading', 'tag']), ...KEYS[kind]]);
    if (!Object.keys(s).every((k) => allowed.has(k))) return false;
    if (s.kind === 'quote') return str(s.text, B.quote) && optStr(s.speaker, B.speaker);
    if (!str(s.heading, B.heading, true) || !isTag(s.tag)) return false;
    switch (s.kind) {
        case 'decision': return strList(s.points, B.points.min, B.points.max, B.points.chars);
        case 'risk': case 'context': return str(s.text, B.text);
        case 'figures': return list(s.figures, B.figures.min, B.figures.max) && s.figures.every(isFigure);
        case 'options': return list(s.options, B.options.min, B.options.max) && s.options.every((o) => isObj(o) && str(o.name, B.options.name)
            && strList(o.pros, 0, B.options.prosCons, B.options.chars) && strList(o.cons, 0, B.options.prosCons, B.options.chars));
        case 'sequence': return list(s.steps, B.steps.min, B.steps.max) && s.steps.every((t) => isObj(t) && str(t.title, B.steps.title) && optStr(t.detail, B.steps.detail));
        default: return false;
    }
}

/**
 * The stored v2 glance, checked without changing it: version, known kinds, every field's type and bounds, tags from the list, canonical
 * times, at most one quote and five sections, sections in `SECTION_ORDER`, safe text everywhere, the total visible budget, and at
 * least one section or a subtitle.
 */
export function isGlanceV2(v: unknown): v is GlanceV2 {
    if (!isObj(v) || v.schemaVersion !== 2 || !optStr(v.subtitle, B.subtitle)) return false;
    if (!list(v.sections, 0, B.sections) || !v.sections.every(isSection)) return false;
    const sections = v.sections;
    if (sections.filter((s) => s.kind === 'quote').length > 1) return false;
    const ranks = sections.map((s) => SECTION_ORDER.indexOf(s.kind));
    if (ranks.some((r, i) => i > 0 && r < ranks[i - 1])) return false;
    const subtitle = typeof v.subtitle === 'string' ? v.subtitle.length : 0;
    // Nothing usable (no section and no subtitle) is not a stored glance: the parser never produces it, so such a file is regenerated.
    if (sections.length === 0 && subtitle === 0) return false;
    return subtitle + sections.reduce((n, s) => n + visibleChars(s), 0) <= B.visibleChars;
}
