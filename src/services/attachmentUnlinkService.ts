/**
 * Attachment helper: "Remove the link and delete".
 *
 * A kept file is blocked because a note still links to it. This service plans the removal of those
 * links, and applies it ONLY as the exact plan the user approved in the preview:
 *
 *  - `planLinkRemoval` is pure. It finds the references to one file in one note with the same
 *    extractor the scan uses, resolves each from the note's own path (a same-named file elsewhere is
 *    untouched) and rewrites body lines only (frontmatter and code fences are never edited).
 *  - `removeLinks` writes one note at a time through `applyNoteEdit` (composite target, `review:false`
 *    because the caller's preview is the approval). The commit re-plans against the live text and
 *    refuses unless the re-plan equals what was approved, so a note that changed after the preview is
 *    never edited behind the user's back. It stops at the first note that is not written and never
 *    rolls back (a rollback could overwrite the user's own edits).
 *  - The write is a capability: `isLinkRemovalEnabled` (Find embeds on AND the setting on, default off)
 *    is checked again before any write.
 */
import type AIOrganiserPlugin from '../main';
import { Result, ok, err, type BatchResult } from '../core/result';
import { nonBodyLines, frontmatterLineCount } from '../utils/markdownRegions';
import { isProtectedPath } from '../core/protectedPaths';
import type { Eligibility } from './attachmentEligibility';
import { isFeatureEnabled } from './featureService';
import { applyNoteEdit, type CompositeTarget } from './noteEdit/applyNoteEdit';
import { extractReferenceSpansFromLine, isExternalUrl, normalizeEmbedPath, referenceLinktext } from './embedScanService';
import type { AIOrganiserSettings } from '../core/settings';

export type Resolve = (linktext: string, sourcePath: string) => string | null;

/** One changed line. `after: null` means the line is dropped. */
export interface LineChange {
    /** 1-based line number in the note as it was planned */
    line: number;
    before: string;
    after: string | null;
}

export interface NotePlan {
    notePath: string;
    /** The note text the plan was made from */
    baseline: string;
    changes: LineChange[];
    nextText: string;
}

/** Where a reference sits that this action does not edit, or why editing it is unsafe. */
export type TextBlock = 'properties' | 'code' | 'unsafe';

export type PlanResult =
    /** `leftover`: another reference in the note stays after this plan, so the file would still be in use */
    | { status: 'ok'; plan: NotePlan; leftover?: TextBlock }
    /** No reference to the file in this note any more */
    | { status: 'nothing' }
    /** References exist, but only where this action does not edit (frontmatter, code) */
    | { status: 'not-removable'; reason: TextBlock };

/** Why "Remove the link and delete" cannot succeed for a kept file. */
export type RemovalBlock =
    | TextBlock
    /** Something besides plain references keeps the file (ambiguity, unreadable, changed, missing, protected file) */
    | 'other-blocker'
    | 'canvas'
    | 'protected'
    /** The link index knows a reference the note text does not show */
    | 'not-found'
    | 'unreadable';

export type RemovalAssessment =
    | { removable: true; plans: NotePlan[] }
    | { removable: false; block: RemovalBlock; notePath?: string };

/** The part of the decision that needs no note text. Null: nothing rules removal out yet. */
export function removalPrecheck(eligibility: Eligibility, protectedFolders: readonly string[]): RemovalBlock | null {
    if (eligibility.reasons.length !== 1 || eligibility.reasons[0] !== 'still-referenced') return 'other-blocker';
    const referrers = eligibility.blockers?.referrers ?? [];
    if (referrers.length === 0) return 'other-blocker';
    if (referrers.some((r) => r.extension !== 'md')) return 'canvas';
    if (referrers.some((r) => isProtectedPath(protectedFolders, r.path))) return 'protected';
    return null;
}

/**
 * The one decision on whether removing links would free a file: the card asks it before offering the action,
 * and the action asks it again before showing the preview. Removable only when every reference in every
 * referring note can be edited. `plans` may be empty (no referring note holds a link any more).
 */
export async function assessLinkRemoval(input: {
    filePath: string;
    eligibility: Eligibility;
    protectedFolders: readonly string[];
    /** The note's current text, or null when it cannot be read */
    readNote: (notePath: string) => Promise<string | null>;
    resolve: Resolve;
}): Promise<RemovalAssessment> {
    const early = removalPrecheck(input.eligibility, input.protectedFolders);
    if (early) return { removable: false, block: early };
    const plans: NotePlan[] = [];
    let missing: string | undefined;
    for (const notePath of new Set((input.eligibility.blockers?.referrers ?? []).map((r) => r.path))) {
        const text = await input.readNote(notePath);
        if (text === null) return { removable: false, block: 'unreadable', notePath };
        const planned = planLinkRemoval(text, input.filePath, notePath, input.resolve);
        if (planned.status === 'nothing') { missing ??= notePath; continue; }
        if (planned.status === 'not-removable') return { removable: false, block: planned.reason, notePath };
        if (planned.leftover) return { removable: false, block: planned.leftover, notePath };
        plans.push(planned.plan);
    }
    // Every note has lost its link: the caller re-checks the file. Only some: one reference cannot be found.
    if (missing !== undefined && plans.length > 0) return { removable: false, block: 'not-found', notePath: missing };
    return { removable: true, plans };
}

export type UnlinkStatus = 'written' | 'stale' | 'refused-protected' | 'failed' | 'skipped';

export interface UnlinkOutcome {
    notePath: string;
    status: UnlinkStatus;
}

/** The two gates of the write capability, in one place. Fails closed. */
export function isLinkRemovalEnabled(settings: Pick<AIOrganiserSettings, 'attachmentAllowLinkRemoval' | 'featureFlags'>): boolean {
    return isFeatureEnabled(settings, 'embed-scan') && settings.attachmentAllowLinkRemoval === true;
}

const WIKI_FULL = /^\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/;
const LIST_MARKER_ONLY = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]*(?:\[[ xX]\][ \t]*)?)$/;

/** What replaces one reference: nothing for an embed, its visible text for a link. */
function replacementFor(hit: { originalText: string; label?: string }): string {
    const originalText = hit.originalText;
    if (originalText.startsWith('![')) return '';
    const wiki = originalText.match(WIKI_FULL);
    if (wiki) {
        if (wiki[2] !== undefined && wiki[2].trim() !== '') return wiki[2];
        const target = normalizeEmbedPath(wiki[1]);
        return target.split('/').pop() ?? target;
    }
    // A markdown link: the label the destination reader saw (the destination may hold parentheses or spaces).
    if (hit.label !== undefined) return hit.label;
    return '';
}

/** The line without any leading blockquote markers, so a list inside a quote is measured like one outside it. */
function unquoted(line: string): string {
    return line.replace(/^(?:[ \t]*>[ ]?)+/, '');
}

function indentOf(line: string): number {
    const m = unquoted(line).match(/^[ \t]*/);
    return m ? m[0].replaceAll('\t', '    ').length : 0;
}

/**
 * Character ranges of inline code spans in a text. A run of backticks closes at the next run of the same
 * length, and a run with no matching later run is literal text (it does not swallow the rest). An OPENING run
 * preceded by an odd number of backslashes loses its first backtick to the escape.
 */
function inlineCodeRanges(text: string): Array<[number, number]> {
    const runs = [...text.matchAll(/`+/g)].map((m) => ({ start: m.index ?? 0, len: m[0].length }));
    const ranges: Array<[number, number]> = [];
    for (let i = 0; i < runs.length; i++) {
        let slashes = 0;
        for (let k = runs[i].start - 1; k >= 0 && text[k] === '\\'; k--) slashes++;
        const escaped = slashes % 2 === 1;
        const len = runs[i].len - (escaped ? 1 : 0);
        if (len <= 0) continue;
        const close = runs.findIndex((r, j) => j > i && r.len === len);
        if (close < 0) continue;
        ranges.push([escaped ? runs[i].start + 1 : runs[i].start, runs[close].start + runs[close].len]);
        i = close;
    }
    return ranges;
}

const HEADING = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/;
const BLOCK_START = /^[ \t>]*(?:#{1,6}(?:[ \t]|$)|[-*+][ \t]|\d{1,9}[.)][ \t]|(?:[-*_][ \t]*){3,}$)/;
const startsBlock = (line: string): boolean => BLOCK_START.test(line);

/**
 * Display text that, once the link wrapper is gone, would start a block construct it did not start before
 * (a heading, a quote, a list item, a rule, a fence). Removal is refused rather than changing the note's structure.
 */
function createsBlockSyntax(before: string, after: string): boolean {
    // Includes a bare run of = or - (a setext heading underline), which turns the line above into a heading.
    const BLOCKY = /^[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|>|[-*+][ \t]|\d{1,9}[.)][ \t]|(?:[-*_][ \t]*){3,}$|=+[ \t]*$|-+[ \t]*$|`{3,}|~{3,}|\|)/;
    return BLOCKY.test(after) && !BLOCKY.test(before);
}

/**
 * Is the span [start, end) of line `i` inside an inline code span? A code span may cross line breaks within a
 * paragraph, so the paragraph (the run of non-blank lines around the line) is scanned as one text.
 */
function inInlineCode(lines: readonly string[], mask: readonly boolean[], i: number, start: number, end: number): boolean {
    // The paragraph stops at a blank line, at frontmatter or fenced code, and at a line that starts a new block
    // (a heading, a list item, a rule): inline code never crosses those.
    const edge = (k: number): boolean => lines[k].trim() === '' || mask[k];
    let from = i;
    while (from > 0 && !edge(from - 1) && !startsBlock(lines[from]) && !HEADING.test(lines[from - 1])) from--;
    let to = i;
    while (to < lines.length - 1 && !edge(to + 1) && !startsBlock(lines[to + 1]) && !HEADING.test(lines[to])) to++;
    const clean = (l: string): string => l.replace(/\r$/, '');
    let offset = 0;
    for (let k = from; k < i; k++) offset += clean(lines[k]).length + 1;
    const paragraph = lines.slice(from, to + 1).map(clean).join('\n');
    return inlineCodeRanges(paragraph).some(([a, b]) => offset + start >= a && offset + end <= b);
}

/** Plan the removal of every reference to `filePath` in one note. Pure. */
export function planLinkRemoval(text: string, filePath: string, notePath: string, resolve: Resolve): PlanResult {
    const lines = text.split('\n');
    const mask = nonBodyLines(lines);
    const next: Array<string | null> = lines.map((l) => l);
    const changes: LineChange[] = [];
    const frontmatter = frontmatterLineCount(lines);
    let outside: TextBlock | undefined;

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const cr = raw.endsWith('\r') ? '\r' : '';
        const line = cr ? raw.slice(0, -1) : raw;
        const hits = extractReferenceSpansFromLine(line, i + 1).filter((ref) => {
            if (isExternalUrl(ref.path)) return false;
            // The scan's own choice of spelling (`referenceLinktext`): the decoded one first, the one as written only
            // when the decoded one names nothing, so a link that resolves to another file is never taken for this one.
            const text = referenceLinktext(ref);
            if (!text) return false;
            const hit = resolve(text.linktext, notePath) ?? (text.rawLinktext ? resolve(text.rawLinktext, notePath) : null);
            return hit === filePath;
        });
        if (hits.length === 0) continue;
        if (mask[i]) { outside ??= i < frontmatter ? 'properties' : 'code'; continue; }
        // A reference written inside inline code is literal text, not a link: leave it alone.
        const live = hits.filter((h) => !inInlineCode(lines, mask, i, h.start, h.end));
        if (live.length < hits.length) outside ??= 'code';
        if (live.length === 0) continue;
        // Rewrite by position (last first), so identical text elsewhere on the line is never touched.
        let edited = line;
        for (const hit of [...live].sort((a, b) => b.start - a.start)) {
            edited = edited.slice(0, hit.start) + replacementFor(hit) + edited.slice(hit.end);
        }
        // A line the removal emptied (or left as a bare list marker) goes, unless that would orphan the
        // list item's own continuation or children.
        if (createsBlockSyntax(line, edited)) return { status: 'not-removable', reason: 'unsafe' };
        let after: string | null = edited;
        if (edited.trim() === '') {
            after = null;
        } else if (LIST_MARKER_ONLY.test(edited)) {
            const follower = lines.slice(i + 1).find((l) => unquoted(l).trim() !== '');
            const hasChildren = follower !== undefined && indentOf(follower) > indentOf(edited);
            after = hasChildren ? edited : null;
        }
        changes.push({ line: i + 1, before: line, after: after === null ? null : after });
        next[i] = after === null ? null : after + cr;
    }

    if (changes.length === 0) return outside ? { status: 'not-removable', reason: outside } : { status: 'nothing' };

    // Dropping a line must not leave two blank lines in a row. The extra blank line that goes with it is a
    // change like any other: it is listed, so the preview shows it and the approved plan covers it.
    const out: string[] = [];
    for (let i = 0; i < next.length; i++) {
        const cur = next[i];
        if (cur === null) {
            const prevBlank = out.length > 0 && out[out.length - 1].trim() === '';
            const following = next[i + 1];
            if (prevBlank && typeof following === 'string' && following.trim() === '') {
                changes.push({ line: i + 2, before: lines[i + 1].replace(/\r$/, ''), after: null });
                i++;
            }
            continue;
        }
        out.push(cur);
    }
    changes.sort((x, y) => x.line - y.line);
    const nextText = out.join('\n');
    const plan = { notePath, baseline: text, changes, nextText };
    return outside ? { status: 'ok', plan, leftover: outside } : { status: 'ok', plan };
}

function sameChanges(a: readonly LineChange[], b: readonly LineChange[]): boolean {
    return a.length === b.length && a.every((c, i) => c.line === b[i].line && c.before === b[i].before && c.after === b[i].after);
}

export interface RemoveLinksOptions {
    /** Polled between notes; false stops before the next note (a note write itself is never interrupted). */
    shouldContinue?: () => boolean;
}

/**
 * Apply the approved plans, one note at a time. Never throws. `err('link-removal-off')` when the
 * capability is off (nothing is written). Otherwise a `BatchResult`: `items` are the notes written,
 * `errors` the others (`source` = note path, `error` = the `UnlinkStatus`), `isPartial` when some were
 * written and some not. Stops at the first note that was not written.
 */
export async function removeLinks(
    plugin: AIOrganiserPlugin,
    filePath: string,
    plans: readonly NotePlan[],
    opts: RemoveLinksOptions = {},
): Promise<Result<BatchResult<UnlinkOutcome>>> {
    if (!isLinkRemovalEnabled(plugin.settings)) return err('link-removal-off');
    const resolveFrom = (linktext: string, sourcePath: string): string | null =>
        plugin.app.metadataCache.getFirstLinkpathDest(linktext, sourcePath)?.path ?? null;
    const outcomes: UnlinkOutcome[] = [];
    let stopped = false;
    // A callback that throws is treated as "stop": the contract is that this function never throws.
    const mayContinue = (): boolean => {
        try { return opts.shouldContinue?.() !== false; } catch { return false; }
    };
    for (const plan of plans) {
        // The capability is checked before EVERY write: switching it off mid-job stops the next note.
        if (stopped || !mayContinue() || !isLinkRemovalEnabled(plugin.settings)) {
            stopped = true;
            outcomes.push({ notePath: plan.notePath, status: 'skipped' });
            continue;
        }
        const target: CompositeTarget = {
            kind: 'composite',
            filePath: plan.notePath,
            baseline: plan.baseline,
            recompute: (current) => {
                const replan = planLinkRemoval(current, filePath, plan.notePath, resolveFrom);
                // A reference that would stay means the file could not be freed: look again before writing.
                if (replan.status !== 'ok' || replan.leftover) return err('link-changed');
                // The approved plan, and nothing else, is what may be written.
                if (!sameChanges(replan.plan.changes, plan.changes)) return err('link-changed');
                return ok({ content: replan.plan.nextText });
            },
        };
        let status: UnlinkStatus;
        try {
            const res = await applyNoteEdit(plugin, target, { review: false });
            if (res.ok) status = 'written';
            else if (res.error === 'link-changed' || res.error === 'baseline-changed') status = 'stale';
            else if (res.error === 'protected-path') status = 'refused-protected';
            else status = 'failed';
        } catch {
            status = 'failed';
        }
        outcomes.push({ notePath: plan.notePath, status });
        if (status !== 'written') stopped = true;
    }
    const items = outcomes.filter((o) => o.status === 'written');
    const errors = outcomes.filter((o) => o.status !== 'written').map((o) => ({ source: o.notePath, error: o.status }));
    return ok({ items, errors, warnings: [], isPartial: items.length > 0 && errors.length > 0 });
}
