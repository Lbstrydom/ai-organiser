/**
 * The overflow policy's type scale (plan §5.2). Under `overflowPolicy: 'reflow'` text never
 * shrinks below its role's floor: core text 14 pt, nothing below 12 pt, each raised to the
 * brand's minimum when that is higher. Pure module; 'legacy' callers never read it.
 */
import scale from './data/type-scale.json';
import type { ExportTheme, ExportMinFont } from '../export/exportTheme';

export type TypeRole = 'core' | 'dense' | 'secondary' | 'title';

const ROLES = scale.roles as Record<TypeRole, number[]>;

/** The steps a role may use, largest first. */
export function roleSteps(role: TypeRole): readonly number[] {
    return ROLES[role];
}

/** The smallest size a role may render at under reflow, raised to the brand minimum. */
export function reflowFloorPt(role: TypeRole, theme: ExportTheme, brandRole?: keyof ExportMinFont): number {
    const base = role === 'core' ? scale.floors.core : scale.floors.any;
    const brand = brandRole ? theme.minFont?.[brandRole] : undefined;
    return Math.max(base, brand ?? 0);
}
