/**
 * Settings search (docs/plans/navigation-discoverability.md, Phase 5).
 *
 * Pure planning: which sections show and which open for a query. No cached index: the tab reads
 * the texts from the DOM on every query, so a section that re-renders is always searched as it
 * is now. The open/closed overlay (snapshot on the first keystroke, restore on clear) lives in
 * the tab, against its own expanded-section set.
 */

import type { WorkflowStage } from '../../core/workflowStages';

export interface SearchableSection {
    readonly id: string;
    /** Title first, then the section's own setting names and descriptions; a sub-section's texts include all inside it. */
    readonly texts: readonly string[];
    readonly children: readonly { readonly id: string; readonly texts: readonly string[] }[];
}

const words = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Every word of the query appears somewhere in the texts (case-insensitive). */
export function matchesQuery(texts: readonly string[], query: string): boolean {
    const w = words(query);
    if (w.length === 0) return true;
    const hay = texts.join(' \n ').toLowerCase();
    return w.every((x) => hay.includes(x));
}

/** What a search finds that is not on the page: sections of features that are off, and settings that the app decides now. */
export interface AsidePlan<O, G> { readonly off: readonly O[]; readonly gone: readonly G[] }

/**
 * `named`: a setting on the page has every word in its name. Then the person has what they typed, and only a section with these words in its title is
 * offered beside it. Without that, everything that holds the words is.
 */
export function planAside<O extends { title: string; texts: readonly string[] }, G extends { was: string }>(off: readonly O[], gone: readonly G[], query: string, named: boolean): AsidePlan<O, G> {
    // One or two letters are in nearly every text: that is not a search yet.
    if (query.trim().length < 3) return { off: [], gone: [] };
    return {
        off: off.filter((o) => matchesQuery([o.title], query) || (!named && o.texts.some((x) => matchesQuery([o.title, x], query)))),
        gone: named ? [] : gone.filter((g) => matchesQuery([g.was], query)),
    };
}

export interface SearchPlan {
    /** Top-level sections that stay visible. */
    readonly visible: ReadonlySet<string>;
    /** Sections and sub-sections opened to show a match. */
    readonly open: ReadonlySet<string>;
    /** The first sub-section, else section, whose title holds every word: the tab scrolls it into view. */
    readonly best: string | null;
    /** Sub-sections without a match in a section where another one matches. */
    readonly hidden: ReadonlySet<string>;
}

export function planSearch(sections: readonly SearchableSection[], query: string): SearchPlan {
    const found = sections.map((s) => ({
        section: s,
        own: matchesQuery(s.texts, query),
        children: s.children.filter((c) => matchesQuery(c.texts, query)),
    }));
    // Words only scattered over a section's parts count when no section holds them in one place.
    let shown = found.filter((f) => f.own || f.children.length > 0);
    if (shown.length === 0) {
        shown = found.filter((f) => matchesQuery([...f.section.texts, ...f.section.children.flatMap((c) => c.texts)], query))
            .map((f) => ({ ...f, children: f.section.children.filter((c) => words(query).some((w) => matchesQuery(c.texts, w))) }));
    }

    const visible = new Set<string>();
    const open = new Set<string>();
    const hidden = new Set<string>();
    const titled = (texts: readonly string[]): boolean => words(query).length > 0 && matchesQuery(texts.slice(0, 1), query);
    for (const { section, children } of shown) {
        visible.add(section.id);
        open.add(section.id);
        for (const c of children) open.add(c.id);
        if (children.length === 0 || titled(section.texts)) continue;
        for (const c of section.children) if (!children.includes(c)) hidden.add(c.id);
    }
    const best = shown.flatMap((f) => f.children).find((c) => titled(c.texts))
        ?? shown.map((f) => f.section).find((x) => titled(x.texts));
    return { visible, open, best: best?.id ?? null, hidden };
}

/** One settings section for the stage chips: its own workflow stage (null = none) and its sub-sections'. */
export interface StagedSection {
    readonly id: string;
    readonly stage: WorkflowStage | null;
    /** A sub-section with stage null takes its parent's stage. */
    readonly children: readonly { readonly id: string; readonly stage: WorkflowStage | null }[];
}

export interface StagePlan {
    /** Sections and sub-sections that stay visible. */
    readonly visible: ReadonlySet<string>;
    /** Umbrella sections opened so their matching sub-sections show. */
    readonly open: ReadonlySet<string>;
}

/**
 * The settings stage chips: keep only the sections and sub-sections of one workflow stage. A section
 * with no stage of its own (an umbrella such as Integrations), or of another stage, stays when any
 * sub-section matches, and opens so they show. Sections with no stage anywhere (Features, Preferences, Advanced) leave. Pure.
 */
export function planStageFilter(sections: readonly StagedSection[], stage: WorkflowStage): StagePlan {
    const visible = new Set<string>();
    const open = new Set<string>();
    for (const s of sections) {
        const matching = s.children.filter((c) => (c.stage ?? s.stage) === stage);
        if (s.stage !== stage && matching.length === 0) continue;
        visible.add(s.id);
        for (const c of matching) visible.add(c.id);
        // Shown for its sub-sections only (an umbrella, or a section of another stage): open it so they show.
        if (s.stage !== stage) open.add(s.id);
    }
    return { visible, open };
}
