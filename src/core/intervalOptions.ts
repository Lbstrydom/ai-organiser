/**
 * The check intervals offered for every "look for new things on a timer" setting (newsletters, Plaud recordings), in minutes.
 * One list, so a new interval is added once and every settings dropdown follows.
 */
export const AUTO_FETCH_INTERVAL_MINS = [30, 60, 120, 360, 720, 1440] as const;
export type AutoFetchIntervalMins = (typeof AUTO_FETCH_INTERVAL_MINS)[number];
export const AUTO_FETCH_DEFAULT_MINS: AutoFetchIntervalMins = 60;

/** The interval for a stored value: anything that is not one of the offered values becomes the default. */
export function normaliseAutoFetchMins(value: unknown): AutoFetchIntervalMins {
    return typeof value === 'number' && (AUTO_FETCH_INTERVAL_MINS as readonly number[]).includes(value) ? (value as AutoFetchIntervalMins) : AUTO_FETCH_DEFAULT_MINS;
}
