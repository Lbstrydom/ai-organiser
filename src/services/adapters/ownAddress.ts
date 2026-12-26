/**
 * The address a person set for their main AI (a proxy, a company gateway), for the calls that do not go through an
 * adapter: recordings, speech, search, model lists. A text or a key must not go past it to the company's own address.
 */
import { PROVIDER_ENDPOINT, reconcileCloudEndpoint } from './providerRegistry';

export type OwnAddressCompany = 'openai' | 'openrouter' | 'claude' | 'gemini';

export interface OwnAddressSettings {
    cloudServiceType: string;
    cloudEndpoint?: string;
}

/** What the chat address ends in, taken off before another call's path is added. */
const CHAT_PATH: Record<OwnAddressCompany, RegExp> = {
    openai: /(\/(chat\/completions|completions|responses|embeddings))?\/*$/,
    openrouter: /(\/(chat\/completions|completions|responses|embeddings))?\/*$/,
    claude: /(\/v1(\/messages)?)?\/*$/,
    gemini: /((\/openai)?\/chat\/completions|\/openai)?\/*$/,
};

let current: () => OwnAddressSettings | undefined = () => undefined;

/** The plugin says once where the settings are. */
export function useOwnAddresses(get: () => OwnAddressSettings | undefined): void {
    current = get;
}

/**
 * `path` beside the address set for `company`, or undefined when none but the usual one is set. An address counts only
 * while that company is the main AI: the one address field belongs to the main AI.
 */
export function ownAddress(company: OwnAddressCompany, path: string, settings = current()): string | undefined {
    if (!settings || settings.cloudServiceType !== company) return undefined;
    const set = reconcileCloudEndpoint(company, settings.cloudEndpoint?.trim() ?? '');
    if (set === PROVIDER_ENDPOINT[company]) return undefined;
    const beside = (at: string): string => `${at.replace(CHAT_PATH[company], '')}${path}`;
    try {
        // Only the path changes: a query that a gateway needs stays.
        const url = new URL(set);
        url.pathname = beside(url.pathname);
        url.hash = '';
        return url.toString();
    } catch {
        return beside(set); // not a whole address: the call fails as it is, and reaches nobody else
    }
}

/** `url` with more in its query, whether or not it has one already. */
export function withQuery(url: string, query: string): string {
    return `${url}${url.includes('?') ? '&' : '?'}${query}`;
}
