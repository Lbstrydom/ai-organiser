/**
 * Which company a key belongs to. The search key can be a key of any company that offers search, so its company is stored beside it, with a
 * mark of the key itself: a key that an older version writes later does not match the mark, and counts as a key without a company again.
 */
import { createContentHash } from './vector/hashUtils';

/** Beginnings of keys that name their company. Observed, not promised: they only keep a key back from ANOTHER company, and are never needed. */
const SHAPES: ReadonlyArray<readonly [start: string, company: string]> = [
    ['sk-ant-', 'claude'],
    ['sk-or-', 'openrouter'],
    ['sk-proj-', 'openai'],
    ['AIza', 'gemini'],
    ['gsk_', 'groq'],
    ['xai-', 'grok'],
    ['pa-', 'voyage'],
];

/** Where a new key is made, for the companies a new person starts with. Brand pages, so not translated. */
export const KEY_PAGES: ReadonlyMap<string, string> = new Map([
    ['gemini', 'https://aistudio.google.com/apikey'],
    ['openai', 'https://platform.openai.com/api-keys'],
    ['claude', 'https://console.anthropic.com/settings/keys'],
]);

/** The company that the form of a key names, or null when it says nothing. */
export function companyByShape(key: string): string | null {
    return SHAPES.find(([start]) => key.trim().startsWith(start))?.[1] ?? null;
}

/** What is stored beside a key. */
export async function companyLabel(company: string, key: string): Promise<string> {
    return `${company}:${await createContentHash(key)}`;
}

/** The company stored beside this key; null when none is, or when the label is of another key. */
export async function labelledCompany(label: string | null, key: string): Promise<string | null> {
    const at = label?.lastIndexOf(':') ?? -1;
    if (!label || at < 1 || label.slice(at + 1) !== await createContentHash(key)) return null;
    return label.slice(0, at);
}

/** False when the key is known, by its label or its form, to belong to another company than `target`. */
export async function keyMayGoTo(target: string, key: string, label: string | null = null): Promise<boolean> {
    return [await labelledCompany(label, key), companyByShape(key)].every((company) => !company || company === target);
}
