/** True when a title already begins with the day it was recorded, so that day need not be shown again beside it. */
export function startsWithDate(title: string, recorded: string): boolean {
    const day = recorded.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && title.trimStart().startsWith(day);
}

/**
 * The title without the day it already begins with, when that day is the day shown beside it ("2026-12-18 Budget" on 18 December is "Budget").
 * A title that is only the day, or one that begins with another day, stays whole, so nothing is ever left empty.
 */
export function titleWithoutDay(title: string, day: string | null | undefined): string {
    if (!day || !startsWithDate(title, day)) return title;
    const rest = title.trimStart().slice(10).replace(/^[\s:\-–—·,.]+/, '');
    return rest === '' ? title : rest;
}
