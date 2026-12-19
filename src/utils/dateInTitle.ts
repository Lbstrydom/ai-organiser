/** True when a title already begins with the day it was recorded, so that day need not be shown again beside it. */
export function startsWithDate(title: string, recorded: string): boolean {
    const day = recorded.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && title.trimStart().startsWith(day);
}
