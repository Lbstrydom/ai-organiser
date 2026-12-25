/**
 * Research Search Service
 *
 * Provider orchestrator: executes multi-query searches, deduplicates results,
 * applies site scope and exclusion filters.
 */

import { chosenAzureClaudeIds } from '../../core/modelCatalog';
import type AIOrganiserPlugin from '../../main';
import { PLUGIN_SECRET_IDS } from '../../core/secretIds';
import { waysFor } from '../aiJobs';
import { getClaudeWebSearchKey } from '../apiKeyHelpers';
import { isAzureMode } from '../azure/endpointResolver';
import { capabilityChoice } from '../azure/resolveAzureCapability';
import { logger } from '../../utils/logger';
import type { SearchProvider, SearchProviderType, SearchResult, SearchOptions, SearchConstraintReport } from './researchTypes';
import { mergeConstraintReports } from './dateRangeFilter';
import { TavilyAdapter } from './adapters/tavilyAdapter';
import { BrightDataSerpAdapter } from './adapters/brightdataSerpAdapter';
import { ClaudeWebSearchAdapter } from './adapters/claudeWebSearchAdapter';
import { normalizeUrl, extractDomain } from '../../utils/urlUtils';
import { enrichWithAcademicMetadata, buildAcademicQueries, ACADEMIC_DOMAINS } from './academicUtils';
import { azureCapabilityModel } from '../azure/azureModelSync';

export class ResearchSearchService {
    private providers: Map<SearchProviderType, SearchProvider>;
    private lastFallbackUsed: SearchProviderType | null = null;

    constructor(private plugin: AIOrganiserPlugin) {
        const secrets = plugin.secretStorageService;
        // Web search uses the Azure Claude surface only when the per-capability
        // choice is 'azure' (H2). Otherwise the Claude adapter must not receive
        // the azure base (BYO tavily/brightdata, or off).
        const wsAzure = isAzureMode(plugin.settings) && capabilityChoice(plugin, 'websearch').mode === 'azure';

        this.providers = new Map<SearchProviderType, SearchProvider>([
            ['tavily', new TavilyAdapter(
                () => secrets.getSecret(PLUGIN_SECRET_IDS.RESEARCH_TAVILY_API_KEY),
            )],
            ['brightdata-serp', new BrightDataSerpAdapter(
                () => secrets.getSecret(PLUGIN_SECRET_IDS.BRIGHT_DATA_SERP_KEY),
            )],
            ['claude-web-search', new ClaudeWebSearchAdapter(
                () => this.resolveClaudeWebSearchKey(),
                {
                    // When the user's main provider is Claude (direct or Azure),
                    // reuse their cloudModel (which itself defaults to `latest-sonnet`).
                    // Otherwise resolve a dedicated Sonnet for web search via the same
                    // sentinel — never pin a concrete version here.
                    // Claude deployment for the web-search surface: azure-claude main
                    // reuses cloudModel; azure-openai main uses the websearch capability
                    // deployment (flexible Azure routing); non-azure resolves a Sonnet.
                    model: (plugin.settings.cloudServiceType === 'claude' || plugin.settings.cloudServiceType === 'azure-claude')
                        ? plugin.settings.cloudModel
                        : (wsAzure
                            ? (plugin.settings.azureCapabilities?.websearch?.deployment || 'latest-sonnet')
                            : 'latest-sonnet'),
                    // Describes a custom Azure Claude deployment name; never sent.
                    capabilityModel: wsAzure
                        ? azureCapabilityModel(plugin.settings, 'azure-claude', plugin.settings.cloudModel)
                        : undefined,
                    maxSearches: plugin.settings.researchClaudeMaxSearches ?? 5,
                    useDynamicFiltering: plugin.settings.researchClaudeUseDynamicFiltering ?? true,
                    // Azure web search routes through the Foundry passthrough only when
                    // the websearch capability is in AZURE mode (H2 — don't hand the
                    // azure base to the Claude adapter when the user chose BYO/off).
                    // Gateway mode (azureClaudeViaOpenAIGateway) reuses the OpenAI
                    // endpoint + api-key header, same as the main Claude surface.
                    azureEndpointBase: wsAzure
                        ? ((plugin.settings.azureClaudeViaOpenAIGateway
                            ? plugin.settings.azureOpenAIEndpoint
                            : plugin.settings.azureAIEndpoint)?.trim().replace(/\/+$/, '') || undefined)
                        : undefined,
                    azureChosenModels: chosenAzureClaudeIds(plugin.settings),
                    azureAuthHeader: plugin.settings.azureClaudeViaOpenAIGateway ? 'api-key' : 'bearer',
                },
            )],
        ]);
    }

    /**
     * Execute search with multi-query support.
     * Runs queries in parallel, deduplicates by normalizeUrl(),
     * filters excluded sites, and limits to maxResults.
     */
    async search(queries: string[], options?: SearchOptions): Promise<SearchResult[]> {
        this.lastFallbackUsed = null;
        this.constraintReports = [];

        // Run the primary provider. A THROW (bad credentials, provider outage)
        // must trigger the fallback path too — not only an empty result set.
        // Never swallow silently: log the failure, then try the fallback.
        let results: SearchResult[] = [];
        let primaryError: unknown = null;
        try {
            results = await this.searchWithActiveProvider(queries, options);
        } catch (e) {
            primaryError = e;
            logger.warn('Research', `Primary search provider failed (${e instanceof Error ? e.message : String(e)}) — attempting fallback`);
        }

        // If primary returned results, use them
        if (results.length > 0) return results;

        // Try fallback provider (runs when the primary returned empty OR threw)
        const fallback = await this.getFallbackProvider();
        if (!fallback) {
            // No fallback configured. If the primary threw, re-surface the real
            // failure rather than masquerading as a clean "no results".
            // (the detailed cause is already logged above)
            if (primaryError) throw primaryError instanceof Error ? primaryError : new Error('Search provider failed');
            return results;
        }

        this.lastFallbackUsed = fallback.type;
        return this.searchWithProvider(fallback.provider, queries, options);
    }

    private constraintReports: SearchConstraintReport[] = [];

    /** Constraint reports from the last search, aggregated across providers and queries. Consumed (reset) on read. */
    takeConstraintReports(): SearchConstraintReport[] {
        const reports = this.constraintReports;
        this.constraintReports = [];
        return reports;
    }

    /** Exposed so the handler can show a notice. Consumed (reset) on read. */
    get fallbackProviderUsed(): SearchProviderType | null {
        const used = this.lastFallbackUsed;
        this.lastFallbackUsed = null;
        return used;
    }

    private async searchWithActiveProvider(queries: string[], options?: SearchOptions): Promise<SearchResult[]> {
        let provider = this.getActiveProvider();
        if (!provider) {
            // No explicit `researchProvider` setting — auto-detect the first
            // configured provider in the same preference order used by the
            // fallback chain (Claude first). For Claude users this means web
            // search just works without a separate research-provider setup:
            // `getClaudeWebSearchKey` reuses their main Claude key, so the
            // ClaudeWebSearchAdapter is configured by default.
            const found = await this.findFirstConfiguredProvider();
            provider = found?.provider ?? null;
        }
        if (!provider) throw new Error('No search provider configured');
        return this.searchWithProvider(provider, queries, options);
    }

    /** First configured provider in preference order, optionally skipping one type.
     *  Single source of truth for the "what should I use?" decision — consumed by
     *  both the auto-detect path above and the fallback chain in `getFallbackProvider`. */
    private async findFirstConfiguredProvider(skipType?: SearchProviderType): Promise<{ type: SearchProviderType; provider: SearchProvider } | null> {
        for (const type of waysFor('web-research').map((way) => way.route as SearchProviderType)) {
            if (type === skipType) continue;
            const provider = this.providers.get(type);
            if (provider && await provider.isConfigured()) return { type, provider };
        }
        return null;
    }

    private async searchWithProvider(
        provider: SearchProvider,
        queries: string[],
        options?: SearchOptions,
    ): Promise<SearchResult[]> {
        // Apply site scope to queries
        let scopedQueries = this.applySiteScope(queries, options);

        // Phase 3: when academic mode is on and scope isn't already academic,
        // expand first query with academic site/filetype variants
        if (options?.academicMode && options.siteScope !== 'academic' && scopedQueries.length > 0) {
            const academicExpansions = buildAcademicQueries(scopedQueries[0]);
            // Skip the first (original query already present), add the academic variants
            scopedQueries = [...scopedQueries, ...academicExpansions.slice(1)];
        }

        // Run all queries in parallel — collect errors to surface if all fail
        // P2-8: retry once on 429/5xx with 2s delay
        const errors: Error[] = [];
        const searchWithRetry = async (q: string): Promise<SearchResult[]> => {
            try {
                return await provider.search(q, options);
            } catch (e: unknown) {
                const errObj = e as { status?: number; statusCode?: number; message?: string };
                const status = errObj?.status ?? errObj?.statusCode ?? 0;
                const msg = errObj?.message ?? '';
                const isRetryable = status === 429 || (status >= 500 && status < 600)
                    || msg.includes('429') || /\b5\d{2}\b/.test(msg);
                if (isRetryable) {
                    await new Promise(r => window.setTimeout(r, 2000));
                    try { return await provider.search(q, options); }
                    catch (error_: unknown) { errors.push(error_ instanceof Error ? error_ : new Error(String(error_))); return []; }
                }
                errors.push(e instanceof Error ? e : new Error(String(e)));
                return [];
            }
        };
        const allResults = await Promise.all(scopedQueries.map(searchWithRetry));
        // llm-option-fidelity D7: constraints a provider applied (or could not apply) itself.
        this.constraintReports = mergeConstraintReports(this.constraintReports, provider.takeConstraintReports?.());

        // If every query failed, throw the first error so the user sees it
        if (allResults.every(r => r.length === 0) && errors.length > 0) {
            throw errors[0];
        }

        // Flatten and deduplicate
        const flat = allResults.flat();
        const seen = new Set<string>();
        const deduped = flat.filter(r => {
            const normalized = normalizeUrl(r.url);
            if (seen.has(normalized)) return false;
            seen.add(normalized);
            return true;
        });

        // Filter excluded sites
        const excluded = new Set(
            (options?.excludedSites || []).map(s => s.toLowerCase().trim())
        );
        const filtered = excluded.size > 0
            ? deduped.filter(r => !excluded.has(extractDomain(r.url)))
            : deduped;

        // Phase 3: enrich with academic metadata when academic mode is on
        if (options?.academicMode) {
            enrichWithAcademicMetadata(filtered);
        }

        // Sort by score descending (if available)
        filtered.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

        // Limit results
        const max = options?.maxResults ?? 10;
        return filtered.slice(0, max);
    }

    private async getFallbackProvider(): Promise<{ type: SearchProviderType; provider: SearchProvider } | null> {
        const activeType = this.plugin.settings.researchProvider as SearchProviderType;
        return this.findFirstConfiguredProvider(activeType);
    }

    getProvider(type: SearchProviderType): SearchProvider | null {
        return this.providers.get(type) || null;
    }

    getActiveProvider(): SearchProvider | null {
        const type = this.plugin.settings.researchProvider as SearchProviderType;
        return this.providers.get(type) || null;
    }

    async getAvailableProviders(): Promise<SearchProviderType[]> {
        const available: SearchProviderType[] = [];
        for (const [type, provider] of this.providers) {
            if (await provider.isConfigured()) {
                available.push(type);
            }
        }
        return available;
    }

    /**
     * Resolve Claude Web Search API key with fallback chain (AD-4).
     * Delegates to centralised resolver in apiKeyHelpers.
     */
    private async resolveClaudeWebSearchKey(): Promise<string | null> {
        return getClaudeWebSearchKey(this.plugin);
    }

    private applySiteScope(queries: string[], options?: SearchOptions): string[] {
        if (!options?.siteScope || options.siteScope === 'all') return queries;

        if (options.siteScope === 'preferred' && options.preferredSites?.length) {
            // Add at least one site-scoped query
            const sites = options.preferredSites;
            const siteQuery = sites.map(s => `site:${s}`).join(' OR ');
            return [
                ...queries,
                ...queries.slice(0, 1).map(q => `${q} ${siteQuery}`),
            ];
        }

        if (options.siteScope === 'academic') {
            const academicSites = ACADEMIC_DOMAINS.slice(0, 3)
                .map(d => `site:${d}`)
                .join(' OR ');
            return queries.map(q => `${q} ${academicSites}`);
        }

        return queries;
    }
}
