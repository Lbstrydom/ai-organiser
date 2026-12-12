/**
 * Friendly errors: every failure a user can see names what happened AND what to do next.
 *
 * Services return stable machine codes (`Result.err('protected-path')`). This module is the
 * one place those codes are turned into a two-part message ("what happened" + "what to do").
 * The wording lives in i18n (`t.guidance`), so the compiler forces an entry for every code
 * in `GUIDANCE_CODES`. A code with no entry would show the generic fallback, never a raw
 * code or exception text.
 */
import type { Translations } from '../i18n/types';

/**
 * Closed list of codes that carry guidance. Later features append their codes here; the
 * `Translations` type then requires an English entry for each one.
 */
export const GUIDANCE_CODES = [
    // Note-edit write seam
    'protected-path',
    'output-overlap',
    'target-missing',
    'empty-output',
    'baseline-changed',
    'range-invalid',
    'write-failed',
    'rejected',
    // Guided setup
    'invalid-state',
    'validation-failed',
    // Attachment helper (Find embeds)
    'scan-incomplete',
    'canvas-unreadable',
    'still-referenced',
    'ambiguous-reference',
    'scan-out-of-date',
    'metadata-not-ready',
    'file-changed',
    'not-linkable',
    'link-failed',
    'link-changed',
    'link-not-removable',
    'link-removal-off',
    'unlink-failed',
    'open-failed',
    'trash-failed',
    // Agent index
    'output-path-invalid',
    'output-has-foreign-files',
    'output-not-ours',
    // Cloud inventory and Apps Script
    'script-invalid-endpoint',
    'script-login-page',
    'script-auth',
    'script-not-approved',
    'script-bad-request',
    'script-drive-error',
    'script-network',
    'script-bad-response',
    'script-outdated',
    'marker-conflict',
    'drive-link-invalid',
    'no-secret',
    // Inbox sweep and Google Tasks
    'sweep-keepout-required',
    'sweep-property-invalid',
    'sweep-no-folders',
    'sweep-report-invalid',
    'sweep-report-conflict',
    'sweep-no-provider',
    'sweep-run-failed',
    'sweep-capture-loading',
    // Capture inbox
    'capture-changed',
    'capture-swept',
    'capture-marker-conflict',
    'capture-frontmatter-unreadable',
    'capture-write-failed',
    'capture-no-folders',
    'capture-keepout-required',
    'capture-destination-refused',
    'capture-busy',
    'capture-inbox-invalid',
    'capture-no-provider',
    'capture-source-excluded',
    'capture-journal-corrupt',
    'capture-tagging-failed',
    'capture-destination-invalid',
    'capture-excluded-tasks',
    'project-not-found',
    'duplicate-project-id',
    'project-id-invalid',
    'project-already-adopted',
    'project-role-conflict',
    'project-frontmatter-unreadable',
    'project-adopt-failed',
    'script-capability-missing',
    'secret-storage-failed',
    'ai-share-empty',
    'pack-over-budget',
    'handoff-note-unplaceable',
    'pack-links-unverified',
    'pack-preview-stale',
    'pack-folder-missing',
    'pack-folder-invalid',
    'pack-write-failed',
    'workspace-block-conflict',
    'workspace-chat-url-invalid',
    'operation-store-unreadable',
    'operation-store-unwritable',
    'operation-not-owner',
    'operation-not-found',
    'operation-not-loaded',
    'operation-invalid',
    'operation-takeover-too-soon',
    'operation-takeover-unconfirmed',
    'operation-not-takeover',
    'tasks-script-lists-outdated',
    'tasks-list-not-approved',
    'tasks-due-missing',
    'tasks-readback-off',
    'tasks-no-list',
    'quick-task-kept-out',
    'tasks-not-ready',
    'tasks-wizard-no-list',
    'tasks-wizard-unchecked',
    'tasks-wizard-setup',
    'tasks-wizard-wrong-list',
    'tasks-script-approves-extra',
    'tasks-lists-stale',
    'tasks-list-gone',
    'tasks-lists-not-saved',
    'tasks-auto-not-deployed',
    'tasks-list-auto-not-approved',
    'tasks-no-secret',
    'tasks-connect-bad-code',
    'tasks-connect-needs-link',
    'tasks-connect-wrong-secret',
    'tasks-connect-save-failed',
    'script-tasks-off',
    // Vault upkeep
    'upkeep-running',
    'upkeep-feature-off',
    'upkeep-no-tasks',
    'upkeep-report-invalid',
    'upkeep-report-not-ours',
    'upkeep-task-failed',
    'upkeep-task-unavailable',
    // Agent connectors
    'connector-folder-missing',
    'connector-folder-invalid',
    'connector-scope-write-failed',
    'connector-test-failed',
    'connector-feature-off',
    'connector-file-not-ours',
    'connector-needs-desktop',
    'connector-node-missing',
    'connector-vault-path-unavailable',
    'export-nothing-in-scope',
    // Agent instructions
    'instructions-path-invalid',
    'instructions-conflict',
    // Drive offload
    'mount-invalid',
    'mount-missing',
    'mount-slow',
    'mount-inside-vault',
    'mount-vault-unverified',
    'name-invalid',
    'dest-conflict',
    'copy-failed',
    'read-failed',
    'unsupported-reference',
    'referrer-changed',
    'drive-not-synced',
    'remote-ambiguous',
    'source-missing',
    'journal-not-ours',
    'invalid-transition',
    'referrer-conflict',
    'node-missing',
    'cancelled',
    'barrier-referrer-not-done',
    'barrier-remote-mismatch',
    'barrier-source-changed',
    'barrier-protected',
    'barrier-still-referenced',
    'barrier-scan-incomplete',
    'barrier-vault-changed',
    // Newsletter catch-up audio
    'catchup-nothing-pending',
    'catchup-audio-off',
    'catchup-wrong-mode',
    'catchup-no-tts',
    'catchup-script-failed',
    'catchup-script-too-long',
    'catchup-tts-failed',
    'catchup-save-failed',
    'catchup-busy',
    'catchup-changed',
    'catchup-unresolved',
    'catchup-too-much',
    'catchup-output-protected',
    'catchup-daily-only',
    'catchup-replace-unsafe',
    'catchup-replace-partial',
    // Newsletter read signal
    'read-signal-off',
    'read-not-digest',
    'read-unparsable',
    'read-no-match',
    'read-save-failed',
    // AI workspace live pack
    'live-folder-missing',
    'live-desktop-only',
    'live-name-invalid',
    'live-file-not-ours',
    'live-write-failed',
    'live-other-device',
    'live-needs-review',
    'live-project-not-shared',
    'live-not-on',
    'live-folder-in-use',
    'live-revocation-unsaved',
    // Import from Claude
    'claude-import-desktop-only',
    'claude-import-no-source',
    'claude-import-source-missing',
    'claude-import-source-invalid',
    'claude-import-source-inside-vault',
    'claude-import-destination-invalid',
    'claude-import-destination-protected',
    'claude-import-other-device',
    'claude-import-ledger-corrupt',
    'claude-import-ledger-unsaved',
    'claude-import-folder-too-big',
    'claude-import-unsupported-name',
    'claude-import-too-large',
    'claude-import-not-text',
    'claude-import-frontmatter-unreadable',
    'claude-import-reserved-property',
    'claude-import-reserved-marker',
    'claude-import-active-content',
    'claude-import-name-taken',
    'claude-import-copy-unverified',
    'claude-import-copy-failed',
    'claude-import-failed',
    // Import Plaud meetings
    'plaud-desktop-only',
    'plaud-cli-missing',
    'plaud-signed-out',
    'plaud-setup-node-missing',
    'plaud-setup-node-old',
    'plaud-setup-node-unreadable',
    'plaud-setup-npm-missing',
    'plaud-setup-cli-old',
    'plaud-setup-install-permission',
    'plaud-setup-install-failed',
    'plaud-setup-login-failed',
    'plaud-consent-unsaved',
    'plaud-cli-failed',
    'plaud-cli-timeout',
    'plaud-cli-stuck',
    'plaud-output-unreadable',
    'plaud-id-invalid',
    'plaud-transcript-empty',
    'plaud-ledger-corrupt',
    'plaud-ledger-unsaved',
    'plaud-ledger-conflict',
    'plaud-folder-invalid',
    'plaud-folder-protected',
    'plaud-note-protected',
    'plaud-note-not-in-inbox',
    'plaud-note-already-linked',
    'plaud-note-already-clarified',
    'plaud-note-unreadable',
    'plaud-note-changed',
    'plaud-note-kept-out',
    'plaud-note-swept',
    'plaud-note-handback',
    'plaud-note-too-old',
    'plaud-link-needs-capture',
    'plaud-sidecar-in-inbox',
    'plaud-sidecar-kept-out',
    'plaud-busy',
    'plaud-check-offline',
    'plaud-check-failed',
    'plaud-process-consent-needed',
    'plaud-process-consent-stale',
    'plaud-process-transcribe-failed',
    'plaud-process-generate-failed',
    'plaud-process-generate-truncated',
    'plaud-process-note-changed',
    'plaud-process-note-has-actions',
    'plaud-process-render-invalid',
    'plaud-process-audio-too-large',
    'plaud-process-kept-out',
    'plaud-process-audio-changed',
    'plaud-process-journal-corrupt',
    'plaud-process-journal-conflict',
    'plaud-process-interrupted',
    'meeting-actions-ledger-corrupt',
    'meeting-actions-ledger-conflict',
    'meeting-actions-not-committed',
    'meeting-actions-needs-tasks',
    'meeting-actions-other-device',
    'plaud-cancelled',
    'plaud-other-device',
    'plaud-import-failed',
    'plaud-audio-missing',
    'plaud-audio-url-invalid',
    'plaud-audio-download-failed',
    'plaud-audio-too-large',
    'plaud-audio-needs-capture',
    'plaud-needs-reload',
    'plaud-audio-over-capture-limit',
    'plaud-audio-over-capture-ceiling',
    'plaud-audio-folder-in-inbox',
    'plaud-audio-folder-kept-out',
    'plaud-audio-folder-unsafe',
    'capture-plaud-off',
    // Feature activation from the picker
    'features-reload-unsupported',
    'features-reload-failed',
    'activation-reload-unsupported',
    'activation-reenable-failed',
    // Critic model routing
    'critic-model-unavailable',
    // Model or deployment names
    'model-not-found',
    'model-replace-unsaved',
    // Related notes
    'note-open-failed',
    // Chat attachments
    'attachment-read-failed',
    'attachment-empty',
    // Presentation
    'polish-failed',
    'polish-unavailable',
    // Translation
    'translation-truncated',
    // Visual search
    'azure-foundry-key-missing',
    // Azure transcription
    'azure-transcription-deployment-missing',
    'azure-transcription-not-set-up',
] as const;

export type GuidanceCode = (typeof GUIDANCE_CODES)[number];

/** The two sentences shown for a code. */
export interface GuidanceEntry {
    /** What happened, in plain words. */
    message: string;
    /** What the user can do about it. */
    nextStep: string;
}

const KNOWN: ReadonlySet<string> = new Set(GUIDANCE_CODES);

/** True when the code has dedicated guidance. */
export function isGuidanceCode(code: string): code is GuidanceCode {
    return KNOWN.has(code);
}

/** Resolve a code (known or not) to its guidance. Unknown codes get the generic fallback. */
export function describeError(t: Translations, code: string): GuidanceEntry {
    return isGuidanceCode(code) ? t.guidance[code] : t.guidance.unknown;
}

/**
 * The same guidance for a message shown inside a guided setup window. Some next steps end with "If you are not in the setup,
 * choose Set up ...": true on a Notice, absurd inside the setup, so that sentence is dropped there.
 */
export function formatGuidanceInSetup(entry: GuidanceEntry): string {
    return `${entry.message} ${entry.nextStep.replace(/\s*If you are not in the setup, [^.]*\./, '')}`.trim();
}

/** The single string a Notice shows: what happened, then what to do. */
export function formatGuidance(entry: GuidanceEntry): string {
    return `${entry.message} ${entry.nextStep}`.trim();
}
