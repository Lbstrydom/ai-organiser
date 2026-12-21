/**
 * Settings Migration Tests
 * Tests for the migrateOldSettings() pure function
 */

import { migrateOldSettings, DEFAULT_SETTINGS } from '../src/core/settings';

describe('migrateOldSettings', () => {
    it('should return null for null input', () => {
        expect(migrateOldSettings(null)).toBeNull();
    });

    it('should migrate ollama serviceType to local', () => {
        const old = {
            serviceType: 'ollama',
            ollamaEndpoint: 'http://localhost:11434',
            ollamaModel: 'llama3'
        };
        const result = migrateOldSettings(old)!;
        expect(result.serviceType).toBe('local');
        expect(result.localEndpoint).toBe('http://localhost:11434');
        expect(result.localModel).toBe('llama3');
        expect(result.ollamaEndpoint).toBeUndefined();
        expect(result.ollamaModel).toBeUndefined();
    });

    it('should migrate old tag range settings to maxTags', () => {
        const old = { tagRangeGenerateMax: 8 } as any;
        const result = migrateOldSettings(old)!;
        expect(result.maxTags).toBe(8);
    });

    it('should use default maxTags when no range settings exist', () => {
        const old = {} as any;
        const result = migrateOldSettings(old)!;
        expect(result.maxTags).toBe(DEFAULT_SETTINGS.maxTags);
    });

    it('should not overwrite existing maxTags', () => {
        const old = { maxTags: 10, tagRangeGenerateMax: 8 } as any;
        const result = migrateOldSettings(old)!;
        expect(result.maxTags).toBe(10);
    });

    it('should migrate old student summary persona to brief', () => {
        const old = { defaultSummaryPersona: 'student' } as any;
        const result = migrateOldSettings(old)!;
        expect(result.defaultSummaryPersona).toBe('brief');
    });

    it('should not change already-migrated summary persona', () => {
        const old = { defaultSummaryPersona: 'brief' } as any;
        const result = migrateOldSettings(old)!;
        expect(result.defaultSummaryPersona).toBe('brief');
    });

    describe('summary length migration', () => {
        it('should migrate comprehensive to detailed', () => {
            const old = { summaryLength: 'comprehensive' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.summaryLength).toBe('detailed');
        });

        it('should preserve detailed, a current value (migration runs on every load)', () => {
            const old = { summaryLength: 'detailed' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.summaryLength).toBe('detailed');
        });

        it('should not change brief', () => {
            const old = { summaryLength: 'brief' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.summaryLength).toBe('brief');
        });

        it('should not change already-migrated standard', () => {
            const old = { summaryLength: 'standard' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.summaryLength).toBe('standard');
        });

        it('should not double-migrate comprehensive (comprehensive→detailed, not →standard)', () => {
            const old = { summaryLength: 'comprehensive' } as any;
            const result = migrateOldSettings(old)!;
            // comprehensive should become detailed, NOT standard
            expect(result.summaryLength).toBe('detailed');
        });
    });

    describe('brand folder migration (Plan B)', () => {
        it('should seed brandFolderPath from the parent folder of presentationBrandGuidelinesPath', () => {
            const old = { presentationBrandGuidelinesPath: 'AI-Organiser/Config/brand-guidelines.md' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.brandFolderPath).toBe('AI-Organiser/Config');
        });

        it('should handle a nested brand path', () => {
            const old = { presentationBrandGuidelinesPath: 'a/b/c/brand.md' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.brandFolderPath).toBe('a/b/c');
        });

        it('should leave the deprecated field intact (non-destructive)', () => {
            const old = { presentationBrandGuidelinesPath: 'Brand/guidelines.md' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.presentationBrandGuidelinesPath).toBe('Brand/guidelines.md');
        });

        it('should NOT overwrite an already-customised brandFolderPath', () => {
            const old = {
                presentationBrandGuidelinesPath: 'Old/Path/brand.md',
                brandFolderPath: 'My_Brand',
            } as any;
            const result = migrateOldSettings(old)!;
            expect(result.brandFolderPath).toBe('My_Brand');
        });

        it('should seed over the default value when migration source is present', () => {
            const old = {
                presentationBrandGuidelinesPath: 'Corp/Brand/brand-guidelines.md',
                brandFolderPath: '999_Brand', // default — treated as unset
            } as any;
            const result = migrateOldSettings(old)!;
            expect(result.brandFolderPath).toBe('Corp/Brand');
        });

        it('should not seed when the deprecated path is empty', () => {
            const old = { presentationBrandGuidelinesPath: '' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.brandFolderPath).toBeUndefined();
        });

        it('should not seed when the deprecated path is a bare filename (no parent folder)', () => {
            const old = { presentationBrandGuidelinesPath: 'brand-guidelines.md' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.brandFolderPath).toBeUndefined();
        });

        it('should leave brandFolderPath untouched when no migration source exists', () => {
            const old = { maxTags: 5 } as any;
            const result = migrateOldSettings(old)!;
            expect(result.brandFolderPath).toBeUndefined();
        });
    });

    describe('sketch output folder migration', () => {
        it('should migrate legacy full path to subfolder', () => {
            const old = { sketchOutputFolder: 'AI-Organiser/Sketches' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.sketchOutputFolder).toBe('Sketches');
        });

        it('should not change already-migrated sketch folder', () => {
            const old = { sketchOutputFolder: 'Sketches' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.sketchOutputFolder).toBe('Sketches');
        });

        it('should not change custom sketch folder', () => {
            const old = { sketchOutputFolder: 'My Sketches' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.sketchOutputFolder).toBe('My Sketches');
        });
    });

    describe('minutes persona/detailLevel → minutesStyle migration', () => {
        it('should migrate governance persona to detailed style', () => {
            const old = { minutesDefaultPersona: 'governance', minutesDetailLevel: 'standard' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.minutesStyle).toBe('detailed');
            expect(result.minutesDefaultPersona).toBeUndefined();
            expect(result.minutesDetailLevel).toBeUndefined();
        });

        it('should migrate concise detail to smart-brevity style', () => {
            const old = { minutesDefaultPersona: 'standard', minutesDetailLevel: 'concise' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.minutesStyle).toBe('smart-brevity');
        });

        it('should migrate template detail to guided style', () => {
            const old = { minutesDetailLevel: 'template' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.minutesStyle).toBe('guided');
        });

        it('should migrate standard persona + standard detail to standard style', () => {
            const old = { minutesDefaultPersona: 'standard', minutesDetailLevel: 'standard' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.minutesStyle).toBe('standard');
        });

        it('should migrate custom persona to standard style', () => {
            const old = { minutesDefaultPersona: 'my-custom-persona', minutesDetailLevel: 'standard' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.minutesStyle).toBe('standard');
        });

        it('should not migrate if minutesStyle already set', () => {
            const old = { minutesStyle: 'detailed', minutesDefaultPersona: 'standard' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.minutesStyle).toBe('detailed');
            // Old key preserved because migration block was skipped
            expect(result.minutesDefaultPersona).toBe('standard');
        });

        it('should handle missing persona with detail only', () => {
            const old = { minutesDetailLevel: 'detailed' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.minutesStyle).toBe('detailed');
        });

        it('should handle missing detail with persona only', () => {
            const old = { minutesDefaultPersona: 'governance' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.minutesStyle).toBe('detailed');
        });
    });

    describe('audit settings defaults', () => {
        it('should have enableLLMAudit default to false', () => {
            expect(DEFAULT_SETTINGS.enableLLMAudit).toBe(false);
        });

        it('should have auditProvider default to main', () => {
            expect(DEFAULT_SETTINGS.auditProvider).toBe('main');
        });

        it('should have auditModel default to empty string', () => {
            expect(DEFAULT_SETTINGS.auditModel).toBe('');
        });

        it('should preserve existing audit settings during migration', () => {
            const old = {
                enableLLMAudit: true,
                auditProvider: 'claude',
                auditModel: 'claude-opus-4-6'
            } as any;
            const result = migrateOldSettings(old)!;
            expect(result.enableLLMAudit).toBe(true);
            expect(result.auditProvider).toBe('claude');
            expect(result.auditModel).toBe('claude-opus-4-6');
        });

        it('should not add audit settings if not present (handled by DEFAULT_SETTINGS merge)', () => {
            const old = {} as any;
            const result = migrateOldSettings(old)!;
            // migrateOldSettings doesn't add missing keys — that's done by {...DEFAULT_SETTINGS, ...loaded}
            expect(result.enableLLMAudit).toBeUndefined();
        });
    });

    describe('Gemini deprecated-id → latest-* sentinel migration', () => {
        it('migrates gemini-3-pro-preview → latest-pro (discontinued March 2026)', () => {
            const old = { youtubeGeminiModel: 'gemini-3-pro-preview', pdfModel: 'gemini-3-pro-preview' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.youtubeGeminiModel).toBe('latest-pro');
            expect(result.pdfModel).toBe('latest-pro');
        });

        it('migrates gemini-3-flash → latest-flash (never existed on Google API)', () => {
            const old = { youtubeGeminiModel: 'gemini-3-flash', pdfModel: 'gemini-3-flash' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.youtubeGeminiModel).toBe('latest-flash');
            expect(result.pdfModel).toBe('latest-flash');
        });

        it('migrates gemini-3.1-pro → latest-pro (never existed on Google API)', () => {
            const old = { youtubeGeminiModel: 'gemini-3.1-pro', pdfModel: 'gemini-3.1-pro' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.youtubeGeminiModel).toBe('latest-pro');
            expect(result.pdfModel).toBe('latest-pro');
        });

        it('migrates gemini-2.0-flash → latest-flash (deprecated)', () => {
            const old = { youtubeGeminiModel: 'gemini-2.0-flash' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.youtubeGeminiModel).toBe('latest-flash');
        });

        it('migrates gemini-2.0-flash-lite → latest-flash (deprecated)', () => {
            const old = { pdfModel: 'gemini-2.0-flash-lite' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.pdfModel).toBe('latest-flash');
        });

        it('leaves gemini-3.1-pro-preview unchanged (valid Google preview ID)', () => {
            const old = { youtubeGeminiModel: 'gemini-3.1-pro-preview', pdfModel: 'gemini-3.1-pro-preview' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.youtubeGeminiModel).toBe('gemini-3.1-pro-preview');
            expect(result.pdfModel).toBe('gemini-3.1-pro-preview');
        });

        it('leaves gemini-3-flash-preview unchanged (valid Google preview ID)', () => {
            const old = { youtubeGeminiModel: 'gemini-3-flash-preview', pdfModel: 'gemini-3-flash-preview' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.youtubeGeminiModel).toBe('gemini-3-flash-preview');
            expect(result.pdfModel).toBe('gemini-3-flash-preview');
        });

        it('leaves already-sentinel values unchanged', () => {
            const old = { youtubeGeminiModel: 'latest-flash', pdfModel: 'latest-pro' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.youtubeGeminiModel).toBe('latest-flash');
            expect(result.pdfModel).toBe('latest-pro');
        });

        it('should not change empty pdfModel', () => {
            const old = { pdfModel: '' } as any;
            const result = migrateOldSettings(old)!;
            expect(result.pdfModel).toBe('');
        });
    });

    describe('picker taxonomy migration (unified-feature-taxonomy Cluster B)', () => {
        it('copies pickerEssentialsCommandIds → pickerPinnedCommandIds and drops the old key', () => {
            const old = { pickerEssentialsCommandIds: ['chat-with-ai', 'smart-tag'] } as any;
            const result = migrateOldSettings(old)!;
            expect(result.pickerPinnedCommandIds).toEqual(['chat-with-ai', 'smart-tag']);
            expect('pickerEssentialsCommandIds' in result).toBe(false);
        });

        it('new key wins when both old and new are present (idempotent re-run)', () => {
            const old = {
                pickerEssentialsCommandIds: ['old'],
                pickerPinnedCommandIds: ['new'],
            } as any;
            const result = migrateOldSettings(old)!;
            expect(result.pickerPinnedCommandIds).toEqual(['new']);
            expect('pickerEssentialsCommandIds' in result).toBe(false);
        });

        it('remaps expanded category ids (essentials→pinned, every stage and manage→all) preserving order', () => {
            const old = { pickerExpandedCategoryIds: ['essentials', 'create', 'manage'] } as any;
            const result = migrateOldSettings(old)!;
            expect(result.pickerExpandedCategoryIds).toEqual(['pinned', 'all']);
        });

        it('is idempotent on the new section ids', () => {
            const old = { pickerExpandedCategoryIds: ['pinned', 'all', 'setup'] } as any;
            const once = migrateOldSettings(old)!;
            expect(migrateOldSettings({ ...once } as any)!.pickerExpandedCategoryIds).toEqual(['pinned', 'all', 'setup']);
        });

        it('de-duplicates when a remap collapses two ids onto one', () => {
            const old = { pickerExpandedCategoryIds: ['essentials', 'pinned', 'find', 'refine'] } as any;
            const result = migrateOldSettings(old)!;
            expect(result.pickerExpandedCategoryIds).toEqual(['pinned', 'all']);
        });

        it('leaves unrecognised expanded ids untouched (harmless — expand nothing)', () => {
            const old = { pickerExpandedCategoryIds: ['all', 'totally-unknown'] } as any;
            const result = migrateOldSettings(old)!;
            expect(result.pickerExpandedCategoryIds).toEqual(['all', 'totally-unknown']);
        });

        it('keeps a valid pending resume and drops one this version cannot read', () => {
            const good = { v: 1, kind: 'action', commandId: 'sweep-inbox', createdAt: 1 };
            expect(migrateOldSettings({ pendingResume: good } as any)!.pendingResume).toEqual(good);
            expect('pendingResume' in migrateOldSettings({ pendingResume: { v: 2, kind: 'action', commandId: 'x', createdAt: 1 } } as any)!).toBe(false);
            expect('pendingResume' in migrateOldSettings({ pendingResume: { v: 1, kind: 'action', commandId: 'x', createdAt: 1, target: { kind: 'selection', path: 'a.md' } } } as any)!).toBe(false);
        });

        it('is a no-op when neither picker key is present', () => {
            const old = { serviceType: 'local' } as any;
            const result = migrateOldSettings(old)!;
            expect('pickerPinnedCommandIds' in result).toBe(false);
        });
    });

    describe('azureCapabilities seeding (flexible Azure config)', () => {
        const caps = (old: any): any => (migrateOldSettings(old)! as any).azureCapabilities;

        it('non-azure user: azureCapabilities stays empty (never consulted off-azure)', () => {
            expect(caps({ cloudServiceType: 'claude' })).toEqual({});
        });

        it('strict-tenant azure-claude: transcription+embeddings+websearch → azure (preserved)', () => {
            const c = caps({
                cloudServiceType: 'azure-claude',
                azureWhisperDeployment: 'whisper',
                embeddingProvider: 'openai',
                azureDeployments: { embeddings: 'text-embedding-3-large' },
                researchProvider: 'claude-web-search',
            });
            expect(c.transcription).toEqual({ mode: 'azure', deployment: 'whisper' });
            expect(c.embeddings).toEqual({ mode: 'azure', deployment: 'text-embedding-3-large' });
            expect(c.websearch).toEqual({ mode: 'azure' });
            // azure-audio shipped Azure voice paths → tts now seeds/flips to azure.
            expect(c.tts).toEqual({ mode: 'azure' });
            expect(c.youtube).toEqual({ mode: 'byo' });
        });

        it('flips a historically auto-seeded tts byo → azure ONCE (azureTtsSeedV2 guard)', () => {
            const r = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureCapabilities: { tts: { mode: 'byo' } },
            })! as any;
            expect(r.azureCapabilities.tts).toEqual({ mode: 'azure', deployment: undefined });
            expect(r.azureTtsSeedV2).toBe(true);
        });

        it('preserves a deliberate byo chosen AFTER the guard was consumed', () => {
            const r = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureTtsSeedV2: true,
                azureCapabilities: { tts: { mode: 'byo' } },
            })! as any;
            expect(r.azureCapabilities.tts).toEqual({ mode: 'byo' });
        });

        it('non-azure users are untouched by the tts flip (guard stays false)', () => {
            const r = migrateOldSettings({ cloudServiceType: 'claude' })! as any;
            expect(r.azureCapabilities).toEqual({});
            expect(r.azureTtsSeedV2).toBe(false);
        });

        it('additively seeds speech-* RPM buckets into a populated map ONCE (azureSpeechRpmSeedV1)', () => {
            const r = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureDeploymentRpmSeededV1: true,
                azurePerDeploymentRpm: { whisper: 3, 'gpt-5.5': 100 },
            })! as any;
            expect(r.azurePerDeploymentRpm['speech-tts']).toBe(600);
            expect(r.azurePerDeploymentRpm['speech-fast-transcription']).toBe(120);
            expect(r.azurePerDeploymentRpm.whisper).toBe(3); // untouched
            expect(r.azureSpeechRpmSeedV1).toBe(true);
        });

        it('never clobbers a user-tuned speech row and respects a post-guard delete', () => {
            const tuned = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureDeploymentRpmSeededV1: true,
                azurePerDeploymentRpm: { 'speech-tts': 30 },
            })! as any;
            expect(tuned.azurePerDeploymentRpm['speech-tts']).toBe(30);

            const deleted = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureSpeechRpmSeedV1: true,
                azurePerDeploymentRpm: { whisper: 3 },
            })! as any;
            expect(deleted.azurePerDeploymentRpm['speech-tts']).toBeUndefined();
        });

        it('additively seeds the 5.5-generation RPM rows ONCE without clobbering tuned rows (azureDeploymentRpmSeedV2)', () => {
            const r = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureDeploymentRpmSeededV1: true,
                azureSpeechRpmSeedV1: true,
                azurePerDeploymentRpm: { whisper: 3, 'claude-opus-5-5': 40 },
            })! as any;
            expect(r.azurePerDeploymentRpm['claude-sonnet-5-5']).toBe(250);
            expect(r.azurePerDeploymentRpm['gpt-6.1-sol']).toBe(250);
            expect(r.azurePerDeploymentRpm['claude-opus-5-5']).toBe(40); // tuned row kept
            expect(r.azureDeploymentRpmSeedV2).toBe(true);

            const deleted = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureDeploymentRpmSeededV1: true,
                azureSpeechRpmSeedV1: true,
                azureDeploymentRpmSeedV2: true,
                azurePerDeploymentRpm: { whisper: 3 },
            })! as any;
            expect(deleted.azurePerDeploymentRpm['claude-sonnet-5-5']).toBeUndefined();
        });

        it('seeds the gpt-6.2-sol RPM row ONCE, additively (azureDeploymentRpmSeedV3)', () => {
            const base = {
                cloudServiceType: 'azure-openai',
                azureDeploymentRpmSeededV1: true,
                azureSpeechRpmSeedV1: true,
                azureDeploymentRpmSeedV2: true,
            };
            const r = migrateOldSettings({ ...base, azurePerDeploymentRpm: { whisper: 3 } })! as any;
            expect(r.azurePerDeploymentRpm['gpt-6.2-sol']).toBe(250);
            expect(r.azureDeploymentRpmSeedV3).toBe(true);
            // a tuned value is never overwritten
            const tuned = migrateOldSettings({ ...base, azurePerDeploymentRpm: { 'gpt-6.2-sol': 40 } })! as any;
            expect(tuned.azurePerDeploymentRpm['gpt-6.2-sol']).toBe(40);
            // a whitespace-padded user key counts as present and keeps its value after normalisation
            const padded = migrateOldSettings({ ...base, azurePerDeploymentRpm: { ' gpt-6.2-sol ': 75 } })! as any;
            expect(padded.azurePerDeploymentRpm['gpt-6.2-sol']).toBe(75);
            // once marked, a deliberately deleted row stays deleted
            const deleted = migrateOldSettings({ ...base, azureDeploymentRpmSeedV3: true, azurePerDeploymentRpm: { whisper: 3 } })! as any;
            expect(deleted.azurePerDeploymentRpm['gpt-6.2-sol']).toBeUndefined();
        });

        it('does not migrate a saved azureGPTModel; an unset one takes the default', () => {
            for (const saved of ['gpt-5.5', 'gpt-6.1-terra', 'my-deployment']) {
                const r = migrateOldSettings({ cloudServiceType: 'azure-openai', azureGPTModel: saved })! as any;
                expect(r.azureGPTModel).toBe(saved);
            }
            const unset = migrateOldSettings({ cloudServiceType: 'azure-openai' })! as any;
            // never stored by migration: it is the live default (DEFAULT_SETTINGS), so it follows any future change
            expect(unset.azureGPTModel).toBe(DEFAULT_SETTINGS.azureGPTModel);
            expect(DEFAULT_SETTINGS.azureGPTModel).toBe('gpt-6.2-sol');
        });

        it('azure-openai user on Tavily + Gemini embeddings: BYO preserved, not force-azure (G2)', () => {
            const c = caps({ cloudServiceType: 'azure-openai', embeddingProvider: 'gemini', researchProvider: 'tavily' });
            expect(c.embeddings).toEqual({ mode: 'byo' });
            expect(c.websearch).toEqual({ mode: 'byo' });
        });

        it('is idempotent — never clobbers an existing user choice', () => {
            const c = caps({ cloudServiceType: 'azure-claude', azureCapabilities: { transcription: { mode: 'off' } } });
            expect(c.transcription).toEqual({ mode: 'off' });
        });

        it('azureFirstMode (provider not yet azure) still seeds (treated as azure user)', () => {
            const c = caps({ azureFirstMode: true, cloudServiceType: 'claude', embeddingProvider: 'openai' });
            expect(c.transcription?.mode).toBe('azure');
        });
    });

    describe('Azure AI Speech defaults (azure-audio-adapters plan)', () => {
        it('seeds public-safe empty defaults — no behaviour change when unset (#18)', () => {
            const r = migrateOldSettings({ cloudServiceType: 'claude' })! as any;
            expect(r.azureSpeechRegion).toBe('');
            expect(r.azureSpeechEndpoint).toBe('');
            expect(r.azureSpeechVoice).toBe('');
            expect(r.azureSpeechMaxSpeakers).toBe(4);
            expect(r.azureSpeechRequired).toBe(false);
        });

        it('preserves configured values', () => {
            const r = migrateOldSettings({
                azureSpeechRegion: 'swedencentral',
                azureSpeechEndpoint: 'https://res.cognitiveservices.azure.com',
                azureSpeechVoice: 'en-US-AvaNeural',
                azureSpeechMaxSpeakers: 6,
                azureSpeechRequired: true,
            })! as any;
            expect(r.azureSpeechRegion).toBe('swedencentral');
            expect(r.azureSpeechVoice).toBe('en-US-AvaNeural');
            expect(r.azureSpeechMaxSpeakers).toBe(6);
            expect(r.azureSpeechRequired).toBe(true);
        });

        it('clamps maxSpeakers to the Azure range 2–35 and coerces garbage to the default', () => {
            expect((migrateOldSettings({ azureSpeechMaxSpeakers: 99 })! as any).azureSpeechMaxSpeakers).toBe(35);
            expect((migrateOldSettings({ azureSpeechMaxSpeakers: 20 })! as any).azureSpeechMaxSpeakers).toBe(20);
            expect((migrateOldSettings({ azureSpeechMaxSpeakers: 1 })! as any).azureSpeechMaxSpeakers).toBe(2);
            expect((migrateOldSettings({ azureSpeechMaxSpeakers: 0 })! as any).azureSpeechMaxSpeakers).toBe(2);
            expect((migrateOldSettings({ azureSpeechMaxSpeakers: 'lots' })! as any).azureSpeechMaxSpeakers).toBe(4);
        });

        it('coerces malformed types to safe defaults', () => {
            const r = migrateOldSettings({
                azureSpeechRegion: 42, azureSpeechEndpoint: null, azureSpeechVoice: {}, azureSpeechRequired: 'yes',
            })! as any;
            expect(r.azureSpeechRegion).toBe('');
            expect(r.azureSpeechEndpoint).toBe('');
            expect(r.azureSpeechVoice).toBe('');
            expect(r.azureSpeechRequired).toBe(false);
        });

        it('coerces unknown widened audio-provider enum values to safe defaults (fail closed)', () => {
            const r = migrateOldSettings({
                audioDiarisationProvider: 'rogue-provider',
                audioTranscriptionProvider: 'rogue-stt',
                audioNarrationProvider: 'rogue-tts',
            })! as any;
            expect(r.audioDiarisationProvider).toBe('none');
            expect(r.audioTranscriptionProvider).toBe('openai');
            expect(r.audioNarrationProvider).toBe('gemini');
        });

        it('keeps valid widened enum values (azure-speech / openai-gpt-audio)', () => {
            const r = migrateOldSettings({
                audioDiarisationProvider: 'azure-speech',
                audioTranscriptionProvider: 'openai-gpt-audio',
                audioNarrationProvider: 'openai-gpt-audio',
            })! as any;
            expect(r.audioDiarisationProvider).toBe('azure-speech');
            expect(r.audioTranscriptionProvider).toBe('openai-gpt-audio');
            expect(r.audioNarrationProvider).toBe('openai-gpt-audio');
        });
    });

    describe('Azure throttle defaults bump (v2)', () => {
        it('bumps the old defaults (2/10) once when V2 flag absent', () => {
            const r = migrateOldSettings({ azureMaxConcurrentRequests: 2, azureMaxRpm: 10 })!;
            expect(r.azureMaxConcurrentRequests).toBe(4);
            expect(r.azureMaxRpm).toBe(60);
            expect(r.azureThrottleDefaultsV2).toBe(true);
        });
        it('preserves a customised value (does not clobber)', () => {
            const r = migrateOldSettings({ azureMaxConcurrentRequests: 6, azureMaxRpm: 30 })!;
            expect(r.azureMaxConcurrentRequests).toBe(6);
            expect(r.azureMaxRpm).toBe(30);
            expect(r.azureThrottleDefaultsV2).toBe(true);
        });
        it('does not re-bump once V2 flag is set', () => {
            const r = migrateOldSettings({ azureMaxConcurrentRequests: 2, azureMaxRpm: 10, azureThrottleDefaultsV2: true })!;
            expect(r.azureMaxConcurrentRequests).toBe(2);
            expect(r.azureMaxRpm).toBe(10);
        });
    });

    describe('Azure model defaults V3 migration (azure-gated)', () => {
        it('bumps stale azureGPTModel gpt-5.3-chat → gpt-5.5 once', () => {
            const r = migrateOldSettings({ cloudServiceType: 'azure-openai', azureGPTModel: 'gpt-5.3-chat' })!;
            expect(r.azureGPTModel).toBe('gpt-5.5');
            expect(r.azureModelDefaultsV3).toBe(true);
        });
        it('bumps the tasks whose shipped default was claude-opus-4-6 → claude-opus-4-7', () => {
            const r = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                taskModels: { audit: 'claude-opus-4-6', research: 'claude-opus-4-6', tagging: 'claude-sonnet-4-6' },
            })!;
            const tm = r.taskModels as Record<string, string>;
            expect(tm.audit).toBe('claude-opus-4-7');
            expect(tm.research).toBe('claude-opus-4-7');
            // current model untouched
            expect(tm.tagging).toBe('claude-sonnet-4-6');
        });
        it('bumps an azure-openai cloudModel still on its old default', () => {
            const r = migrateOldSettings({ cloudServiceType: 'azure-openai', cloudModel: 'gpt-5.3-chat' })!;
            expect(r.cloudModel).toBe('gpt-5.5');
        });
        it('keeps an old model the user chose for a field that never defaulted to it', () => {
            const chosen = {
                cloudServiceType: 'azure-claude',
                cloudModel: 'claude-opus-4-6',
                taskModels: { chat: 'claude-opus-4-6', tagging: 'claude-opus-4-6', audit: 'gpt-5.3-chat' },
            };
            const once = migrateOldSettings(structuredClone(chosen))!;
            const twice = migrateOldSettings(structuredClone(once))!;
            for (const r of [once, twice]) {
                expect(r.cloudModel).toBe('claude-opus-4-6');
                expect(r.taskModels).toMatchObject(chosen.taskModels);
            }
        });
        it('self-heals an instance left stuck by the old default-true V2 guard', () => {
            // V2 stuck true on disk, model never bumped — V3 (absent) must re-fire.
            const r = migrateOldSettings({ cloudServiceType: 'azure-openai', azureGPTModel: 'gpt-5.3-chat', azureModelDefaultsV2: true })!;
            expect(r.azureGPTModel).toBe('gpt-5.5');
            expect(r.azureModelDefaultsV3).toBe(true);
        });
        it('exact-match only — never touches a custom deployment name', () => {
            const r = migrateOldSettings({ cloudServiceType: 'azure-openai', azureGPTModel: 'my-custom-gpt' })!;
            expect(r.azureGPTModel).toBe('my-custom-gpt');
        });
        it('does not re-bump once the V3 flag is set', () => {
            const r = migrateOldSettings({ cloudServiceType: 'azure-openai', azureGPTModel: 'gpt-5.3-chat', azureModelDefaultsV3: true })!;
            expect(r.azureGPTModel).toBe('gpt-5.3-chat');
        });
        it('does NOT touch a non-Azure user (cloudModel untouched, migration did not fire)', () => {
            const r = migrateOldSettings({ cloudServiceType: 'claude', cloudModel: 'claude-opus-4-6' })!;
            expect(r.cloudModel).toBe('claude-opus-4-6');
            // migration skipped → never set the guard (DEFAULT false is applied later in loadSettings)
            expect(r.azureModelDefaultsV3).toBeUndefined();
        });
        it('seeds the standard per-deployment RPM map when empty (azure)', () => {
            const r = migrateOldSettings({ cloudServiceType: 'azure-claude', azurePerDeploymentRpm: {} })!;
            const rpm = r.azurePerDeploymentRpm as Record<string, number>;
            expect(rpm.whisper).toBe(3);
            expect(rpm['gpt-5.5']).toBe(100);
            expect(rpm['claude-sonnet-4-6']).toBe(200);
            expect(r.azureDeploymentRpmSeededV1).toBe(true);
        });
        it('seed map is trimmed to pacer-governed deployments only (no embeddings/transcribe/visual)', () => {
            const r = migrateOldSettings({ cloudServiceType: 'azure-claude', azurePerDeploymentRpm: {} })!;
            const rpm = r.azurePerDeploymentRpm as Record<string, number>;
            expect(rpm['text-embedding-3-large']).toBeUndefined(); // embeddings bypass the pacer
            expect(rpm['gpt-4o-transcribe']).toBeUndefined();      // not wired
            expect(rpm['embed-v-4-0']).toBeUndefined();            // visual lane not implemented
            expect(rpm['gpt-5.3-chat']).toBeUndefined();           // superseded
        });
        it('self-heals a vault that consumed V3 before the seed existed (separate guard)', () => {
            // azureModelDefaultsV3 already true (V3 consumed, map left empty), but the
            // fresh azureDeploymentRpmSeededV1 guard is absent → seed must still fire.
            const r = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureModelDefaultsV3: true,
                azurePerDeploymentRpm: {},
            })!;
            const rpm = r.azurePerDeploymentRpm as Record<string, number>;
            expect(rpm.whisper).toBe(3);
            expect(r.azureDeploymentRpmSeededV1).toBe(true);
        });
        it('does NOT clobber an existing non-empty per-deployment map', () => {
            const r = migrateOldSettings({ cloudServiceType: 'azure-claude', azurePerDeploymentRpm: { whisper: 99 } })!;
            const rpm = r.azurePerDeploymentRpm as Record<string, number>;
            expect(rpm.whisper).toBe(99);
            expect(rpm['gpt-5.5']).toBeUndefined();
        });
        it('does NOT re-seed once the seed guard is set (respects a deliberate clear)', () => {
            const r = migrateOldSettings({
                cloudServiceType: 'azure-claude',
                azureDeploymentRpmSeededV1: true,
                azurePerDeploymentRpm: {},
            })!;
            expect(Object.keys(r.azurePerDeploymentRpm as Record<string, number>).length).toBe(0);
        });
        it('does NOT seed for a non-Azure user', () => {
            const r = migrateOldSettings({ cloudServiceType: 'claude', azurePerDeploymentRpm: {} })!;
            expect(Object.keys(r.azurePerDeploymentRpm as Record<string, number>).length).toBe(0);
            expect(r.azureDeploymentRpmSeededV1).toBeUndefined();
        });
        it('default settings ship the trimmed per-deployment RPM map', () => {
            expect(DEFAULT_SETTINGS.azurePerDeploymentRpm.whisper).toBe(3);
            expect(DEFAULT_SETTINGS.azurePerDeploymentRpm['claude-sonnet-4-6']).toBe(200);
            expect(DEFAULT_SETTINGS.azurePerDeploymentRpm['text-embedding-3-large']).toBeUndefined();
        });
    });

    describe('remembered Plan choice (Outline first vs Straight to slides)', () => {
        it('new installs start Straight to slides', () => {
            expect(DEFAULT_SETTINGS.presentationPlanMode).toBe('direct');
            expect('presentationConsultantMode' in DEFAULT_SETTINGS).toBe(false);
            expect('presentationStorylineGate' in DEFAULT_SETTINGS).toBe(false);
        });
        it('seeds the remembered choice from the retired Consultant-quality toggle, then drops it and the review gate', () => {
            const on = migrateOldSettings({ presentationConsultantMode: true, presentationStorylineGate: 'auto-build' })!;
            expect(on.presentationPlanMode).toBe('storyline');
            expect('presentationConsultantMode' in on).toBe(false);
            expect('presentationStorylineGate' in on).toBe(false);
            expect(migrateOldSettings({ presentationConsultantMode: false })!.presentationPlanMode).toBe('direct');
            expect(migrateOldSettings({})!.presentationPlanMode).toBe('direct');
        });
        it('is idempotent and keeps a choice the person already made', () => {
            const once = migrateOldSettings({ presentationConsultantMode: true })!;
            const twice = migrateOldSettings({ ...once })!;
            expect(twice).toEqual(once);
            // A leftover toggle never overrides a remembered choice.
            expect(migrateOldSettings({ presentationPlanMode: 'direct', presentationConsultantMode: true })!.presentationPlanMode).toBe('direct');
            expect(migrateOldSettings({ presentationPlanMode: 'storyline' })!.presentationPlanMode).toBe('storyline');
        });
        it('coerces an unknown stored choice from the toggle, or to Straight to slides', () => {
            expect(migrateOldSettings({ presentationPlanMode: 'bogus' })!.presentationPlanMode).toBe('direct');
        });
    });

    describe('thinking default OFF migration (presentation-depth-controls D3)', () => {
        it('new-install default is "standard" (thinking opt-in)', () => {
            expect(DEFAULT_SETTINGS.claudeThinkingMode).toBe('standard');
            expect(DEFAULT_SETTINGS.thinkingDefaultOffV1).toBe(false);
        });

        it('flips a persisted "adaptive" → "standard" once and sets the guard', () => {
            const r = migrateOldSettings({ claudeThinkingMode: 'adaptive' })!;
            expect(r.claudeThinkingMode).toBe('standard');
            expect(r.thinkingDefaultOffV1).toBe(true);
        });

        it('preserves a deliberate "adaptive" set AFTER the guard is already true (no re-flip)', () => {
            const r = migrateOldSettings({ claudeThinkingMode: 'adaptive', thinkingDefaultOffV1: true })!;
            expect(r.claudeThinkingMode).toBe('adaptive');
            expect(r.thinkingDefaultOffV1).toBe(true);
        });

        it('leaves a persisted "standard" untouched and sets the guard', () => {
            const r = migrateOldSettings({ claudeThinkingMode: 'standard' })!;
            expect(r.claudeThinkingMode).toBe('standard');
            expect(r.thinkingDefaultOffV1).toBe(true);
        });

        it('does not introduce claudeThinkingMode when absent; still sets the guard', () => {
            const r = migrateOldSettings({})!;
            expect(r.claudeThinkingMode).toBeUndefined();
            expect(r.thinkingDefaultOffV1).toBe(true);
        });

        it('is idempotent — a second pass does not re-flip a now-"standard" value', () => {
            const once = migrateOldSettings({ claudeThinkingMode: 'adaptive' })!;
            const twice = migrateOldSettings({ ...once })!;
            expect(twice.claudeThinkingMode).toBe('standard');
            expect(twice.thinkingDefaultOffV1).toBe(true);
        });
    });

    // npm-audit-remediation plan, Cluster 4 (audit M2 round 1) — grandfather
    // existing local-onnx users into the new consent flag; never overwrite
    // an explicitly-persisted value; idempotent by construction (keyed on
    // the field being `undefined`).
    describe('local-onnx consent grandfathering', () => {
        it('raw legacy local-onnx input (key absent) migrates to enableLocalOnnxEmbeddings: true', () => {
            const r = migrateOldSettings({ embeddingProvider: 'local-onnx' })!;
            expect(r.enableLocalOnnxEmbeddings).toBe(true);
        });

        it('raw legacy non-local-onnx input (key absent) leaves the key absent (defaults apply downstream)', () => {
            const r = migrateOldSettings({ embeddingProvider: 'openai' })!;
            expect(r.enableLocalOnnxEmbeddings).toBeUndefined();
        });

        it('explicit persisted true is left unchanged', () => {
            const r = migrateOldSettings({ embeddingProvider: 'local-onnx', enableLocalOnnxEmbeddings: true })!;
            expect(r.enableLocalOnnxEmbeddings).toBe(true);
        });

        it('explicit persisted false is NEVER overwritten back to true (the critical non-regression case — a user who revoked consent must stay revoked)', () => {
            const r = migrateOldSettings({ embeddingProvider: 'local-onnx', enableLocalOnnxEmbeddings: false })!;
            expect(r.enableLocalOnnxEmbeddings).toBe(false);
        });

        it('is idempotent — two consecutive migration passes on the same object produce identical output', () => {
            const once = migrateOldSettings({ embeddingProvider: 'local-onnx' })!;
            const twice = migrateOldSettings({ ...once })!;
            expect(twice.enableLocalOnnxEmbeddings).toBe(true);
            expect(twice).toEqual(once);
        });

        it('a fresh install (null oldSettings) does not throw — the existing top-of-function null guard covers it', () => {
            expect(() => migrateOldSettings(null)).not.toThrow();
            expect(migrateOldSettings(null)).toBeNull();
        });

        it('DEFAULT_SETTINGS.enableLocalOnnxEmbeddings is false (new/unaffected users default to declined)', () => {
            expect(DEFAULT_SETTINGS.enableLocalOnnxEmbeddings).toBe(false);
        });
    });

});

describe('per-deployment RPM seeds judge presence on trimmed names', () => {
    const azure = { cloudServiceType: 'azure-claude', azureModelDefaultsV3: true, azureDeploymentRpmSeededV1: true, azureSpeechRpmSeedV1: false, azureDeploymentRpmSeedV2: false, azureDeploymentRpmSeedV3: false };
    it('keeps a padded user row instead of overwriting it with the seeded default', () => {
        const r = migrateOldSettings({ ...azure, azurePerDeploymentRpm: { ' claude-sonnet-5-5 ': 1, ' speech-tts ': 7, ' gpt-6.2-sol ': 9 } })! as any;
        expect(r.azurePerDeploymentRpm['claude-sonnet-5-5']).toBe(1);
        expect(r.azurePerDeploymentRpm['speech-tts']).toBe(7);
        expect(r.azurePerDeploymentRpm['gpt-6.2-sol']).toBe(9);
    });
    it('keeps a deployment named like an object property', () => {
        const r = migrateOldSettings({ ...azure, azurePerDeploymentRpm: { constructor: 5, toString: 6 } })! as any;
        expect(r.azurePerDeploymentRpm.constructor).toBe(5);
        expect(r.azurePerDeploymentRpm.toString).toBe(6);
    });
    it('keeps the first spelling when two spellings name one deployment', () => {
        const r = migrateOldSettings({ ...azure, azurePerDeploymentRpm: { 'claude-opus-5-5': 3, ' claude-opus-5-5': 99 } })! as any;
        expect(r.azurePerDeploymentRpm['claude-opus-5-5']).toBe(3);
    });
});
