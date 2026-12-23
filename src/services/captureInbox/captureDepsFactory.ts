/**
 * Wires the capture runtime to the real plugin: the existing transcription service, the existing
 * digitisation pipeline, the existing tagging prompt and provider, the sweep's policy and ledger. This is
 * the only file of the feature that knows the plugin object; everything else takes injected deps.
 */
import { TFolder } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { ok, err, type Result } from '../../core/result';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { getAudioTranscriptionApiKey } from '../apiKeyHelpers';
import { transcribeAudioFromData } from '../audioTranscriptionService';
import { sha256Hex } from '../attachmentDuplicateService';
import { isFeatureEnabled } from '../featureService';
import { sweepPolicy } from '../inboxSweep/sweepCommit';
import type { SweepPolicy } from '../inboxSweep/sweepGuard';
import { isSwept } from '../inboxSweep/sweepLedger';
import { VisionService } from '../visionService';
import { plaudImportActive, plaudTranscriptRoots } from '../plaudImport/plaudGate';
import { TagUtils } from '../../utils/tagUtils';
import { captureBlocker, captureOutputRoots, readCaptureConfig } from './captureConfig';
import { captureLinkEligibility, captureLinkEligibilitySync, type EligibilityDeps } from './captureEligibility';
import type { CaptureJournalStore } from './captureJournalStore';
import { getCaptureController } from './captureController';
import { scanInbox, type ScanDeps } from './captureScanner';
import { countCaptureRun } from './runSelection';
import { emptyJournal, type CaptureConfig } from './captureTypes';
import { pathExclusion } from './capturePolicy';
import type { RuntimeDeps } from './captureRuntime';
import { createVaultPort } from './captureVaultPort';
import { heldForMeeting } from '../meetingPipeline/join/meetingHold';
import { createWriterPort, type WriterDeps } from './captureWriter';

const sweptCheck = (plugin: AIOrganiserPlugin) => async (path: string, text: string): Promise<boolean> =>
    isSwept(plugin.settings.sweepLedger, path, await sha256Hex(new TextEncoder().encode(text).buffer));

/** The hand-back review exists only with both features on; otherwise a hand-back is read like any capture, as before. */
const skipsHandbacks = (plugin: AIOrganiserPlugin): boolean =>
    isFeatureEnabled(plugin.settings, 'ai-workspaces') && isFeatureEnabled(plugin.settings, 'capture-inbox');

/**
 * The setup preview: what the first run would find under the drafted settings. It is the run's own scan and count, so it
 * matches the run confirmation. Reads local files only; no provider is contacted and nothing is saved.
 */
export async function previewCaptureInbox(plugin: AIOrganiserPlugin, config: CaptureConfig, policy: SweepPolicy): Promise<Result<{ ready: number; older: number; keptOut: number }>> {
    const vault = createVaultPort(plugin.app);
    const journal = getCaptureController(plugin)?.store.get() ?? emptyJournal();
    const scan: ScanDeps = { config, policy, journal, isSwept: sweptCheck(plugin), skipHandbacks: () => skipsHandbacks(plugin), transcriptRoots: () => plaudTranscriptRoots(plugin.settings), forMeeting: (path) => heldForMeeting(plugin).has(path) };
    const next = await scanInbox(vault, scan);
    if (!next.ok) return err(next.error);
    // The rules are shown at work on the older notes too. Only the kept-out paths are used, so no attachment is read.
    const all = await scanInbox({ ...vault, digestOf: () => Promise.resolve(ok('preview')) }, { ...scan, includeExisting: true });
    if (!all.ok) return err(all.error);
    const counts = countCaptureRun(next.value, journal, config, isFeatureEnabled(plugin.settings, 'digitisation'));
    return ok({ ready: counts.captures + counts.later, older: counts.older, keptOut: all.value.skipped.filter((s) => s.reason === 'excluded').length });
}

export function buildRuntimeDeps(plugin: AIOrganiserPlugin, store: CaptureJournalStore): RuntimeDeps {
    const { app } = plugin;
    const vault = createVaultPort(app);
    const config = () => readCaptureConfig(plugin.settings);
    const policy = () => sweepPolicy(plugin);
    const now = () => Date.now();
    const sweptAlready = sweptCheck(plugin);
    const outputRoots = () => captureOutputRoots(plugin.settings);

    const writer: WriterDeps = {
        port: createWriterPort(plugin),
        journal: store,
        config,
        policy,
        isSwept: sweptAlready,
        protectedFolders: () => plugin.settings.protectedFolders,
        outputRoots,
        plaudActive: () => plaudImportActive(plugin.settings),
        now,
    };

    return {
        journal: store,
        config,
        policy,
        port: vault,
        vault,
        isSwept: sweptAlready,
        skipHandbacks: () => skipsHandbacks(plugin),
        transcriptRoots: () => plaudTranscriptRoots(plugin.settings),
        forMeeting: (path) => heldForMeeting(plugin).has(path),
        plaudActive: () => plaudImportActive(plugin.settings),
        isEnabled: () => isFeatureEnabled(plugin.settings, 'capture-inbox'),
        now,
        digitisationEnabled: () => isFeatureEnabled(plugin.settings, 'digitisation'),
        transcribe: async (bytes, fileName, extension) => {
            const resolved = await getAudioTranscriptionApiKey(plugin);
            if (!resolved) return err('The transcription provider is not configured.');
            const result = await transcribeAudioFromData(bytes, fileName, {
                provider: resolved.provider,
                apiKey: resolved.key,
                azureEndpoint: resolved.azureEndpoint,
                extension,
            });
            return result.success && typeof result.transcript === 'string' ? ok(result.transcript) : err(result.error ?? 'Transcription failed');
        },
        digitise: async (bytes, _fileName, extension) => {
            try {
                const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
                const result = await new VisionService(plugin).digitiseBytes(buffer, extension);
                return ok(result.extractedText);
            } catch (e) {
                return err(e instanceof Error ? e.message : 'Image reading failed');
            }
        },
        // The shared tagging prompt through the public provider route. The Azure triage route and the taxonomy
        // guardrail are deliberately not used: the proposal is reviewed by the user before anything is written.
        classify: async (parts) => {
            const res = await plugin.llmService.generateTags(parts.prompt, { stablePrefix: parts.stablePrefix, label: 'capture-inbox' });
            return res.success ? ok({ tags: res.tags, suggestedTitle: res.suggestedTitle, suggestedFolder: res.suggestedFolder }) : err(res.error ?? 'Tagging failed');
        },
        taxonomyPrompt: () => plugin.configService.getTaxonomyForPrompt(),
        language: () => plugin.settings.language,
        maxTags: () => plugin.settings.maxTags,
        formatTags: (tags) => TagUtils.formatTags(tags),
        listFolders: () =>
            app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder && f.path !== '/').map((f) => f.path),
        folderAllowed: (path) =>
            pathExclusion(path, policy()) === null && !outputRoots().some((root) => isInsideOrEqual(normalisePath(path), root)),
        writer,
        isVisible: () => activeDocument.visibilityState === 'visible',
        blocker: () => captureBlocker(plugin.settings, !!plugin.llmService),
        autoRunAllowed: () => plugin.settings.captureConfirmedAt !== '',
    };
}

/** The two judgements of a note as a Plaud link target, built from the same pieces the capture scan uses. */
export function captureEligibilityFor(plugin: AIOrganiserPlugin): {
    full(path: string, text: string): Promise<Result<void>>;
    sync(path: string, text: string): Result<void>;
} {
    const deps = (): EligibilityDeps => ({
        config: readCaptureConfig(plugin.settings),
        policy: sweepPolicy(plugin),
        journal: getCaptureController(plugin)?.store.get() ?? emptyJournal(),
        skipHandbacks: () => skipsHandbacks(plugin),
        ctime: (path) => plugin.app.vault.getFileByPath(path)?.stat.ctime ?? 0,
    });
    const swept = sweptCheck(plugin);
    return {
        full: (path, text) => captureLinkEligibility(path, text, { ...deps(), isSwept: swept }),
        sync: (path, text) => captureLinkEligibilitySync(path, text, deps()),
    };
}
