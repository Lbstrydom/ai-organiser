/**
 * Brand house style at render time (plan §7.2): the status-mark colour override both renderers share.
 * (Tracker band geometry lives in `irLayout.ts` with the rest of the slide geometry.) Pure; both renderers import it.
 */
import type { ExportTheme } from '../export/exportTheme';
import type { PatternColor } from './patternLayout';
import { safeHex } from './themeSafe';
import { trackerMode, type TrackerMode } from './tracker';

export type StatusColors = NonNullable<NonNullable<ExportTheme['houseStyle']>['statusColors']>;

/**
 * The theme a render pass reads: its `houseStyle.statusColors` is exactly `statusColors` (the render
 * option). A brand pack's own colours are therefore never used unless the caller opted in, and an
 * absent option leaves the theme untouched (byte-identical).
 */
export function withStatusColors(theme: ExportTheme, statusColors: StatusColors | undefined): ExportTheme {
    if (statusColors) {
        return { ...theme, houseStyle: { tracker: 'off', ...theme.houseStyle, statusColors } };
    }
    if (theme.houseStyle?.statusColors) {
        const rest = { ...theme.houseStyle };
        delete rest.statusColors;
        return { ...theme, houseStyle: rest };
    }
    return theme;
}

const STATUS_KEY: Partial<Record<PatternColor, keyof StatusColors>> = { pos: 'green', warn: 'amber', neg: 'red', grey: 'grey' };

/** Hex (no `#`) for a status MARK, or undefined to keep the default tone. Callers pass `status` shapes only. */
export function statusMarkHex(role: PatternColor, theme: ExportTheme): string | undefined {
    const key = STATUS_KEY[role];
    const colors = theme.houseStyle?.statusColors;
    if (!key || !colors) return undefined;
    const r = safeHex(colors[key], '');
    return r.ok ? r.hex : undefined;
}

/**
 * The house-style render options for one render pass, from the resolved policy and the export theme:
 * a member that is off is left ABSENT (so the renderers' output stays byte-identical).
 */
export function houseStyleOptions(
    policy: { readonly tracker: TrackerMode; readonly statusColours: boolean },
    theme: ExportTheme,
): { tracker?: TrackerMode; statusColors?: StatusColors } {
    const tracker = trackerMode(policy.tracker, theme.houseStyle?.tracker);
    const statusColors = policy.statusColours ? theme.houseStyle?.statusColors : undefined;
    return { ...(tracker !== 'off' ? { tracker } : {}), ...(statusColors ? { statusColors } : {}) };
}
