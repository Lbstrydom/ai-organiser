/**
 * Section tracker (plan §7.2 R14): computed by code from the deck's `section` slides, never
 * written by the model. Each content slide after the first section gets the list of section
 * names with its own section highlighted. Pure module; renderers draw it in a reserved band.
 */
import type { SlideDeckIr } from './slideIr';

export type TrackerMode = 'off' | 'on' | 'auto';

export interface TrackerStrip {
    readonly sections: readonly string[];
    /** Index into `sections` of the slide's own section. */
    readonly current: number;
}

/** `auto` (O3): at least this many section slides and this many slides in all. */
export const TRACKER_AUTO_MIN_SECTIONS = 2;
export const TRACKER_AUTO_MIN_SLIDES = 8;
/** More sections than this cannot share one strip legibly; the tracker is then left out. */
export const TRACKER_MAX_SECTIONS = 7;

/**
 * The effective mode: the setting (policy member) wins when it is not off; otherwise the
 * brand pack's `Tracker:` key; otherwise off.
 */
export function trackerMode(policyTracker: TrackerMode, brandTracker: TrackerMode | undefined): TrackerMode {
    return policyTracker !== 'off' ? policyTracker : (brandTracker ?? 'off');
}

/** The strip for each content slide (by slide index); empty when the tracker does not apply. */
export function trackerStrips(deck: SlideDeckIr, mode: TrackerMode): Map<number, TrackerStrip> {
    const out = new Map<number, TrackerStrip>();
    if (mode === 'off' || !Array.isArray(deck.slides)) return out;
    const sections = deck.slides.filter((s) => s.type === 'section').map((s) => (s.title ?? '').trim()).map((t, i) => t || `Part ${i + 1}`);
    if (sections.length === 0 || sections.length > TRACKER_MAX_SECTIONS) return out;
    if (mode === 'auto' && (sections.length < TRACKER_AUTO_MIN_SECTIONS || deck.slides.length < TRACKER_AUTO_MIN_SLIDES)) return out;
    let current = -1;
    deck.slides.forEach((s, i) => {
        if (s.type === 'section') { current++; return; }
        if (s.type === 'content' && current >= 0) out.set(i, { sections, current });
    });
    return out;
}
