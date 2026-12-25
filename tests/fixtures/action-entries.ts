/** The approved places of the full window: which actions stand together, in which place and order. Written from the plan, not from the code. */
type Row = readonly [entry: string, forms: readonly string[], within?: readonly string[]];
const one = (...ids: string[]): Row[] => ids.map((id) => [id, [id]] as const);

export const APPROVED: Readonly<Record<string, { readonly daily: readonly Row[]; readonly setup: readonly Row[] }>> = {
    notes: { daily: [
        ...one('smart-summarize', 'enhance-note', 'smart-translate'),
        ['tags', ['smart-tag', 'clear-tags']],
        ['keep-for-later', ['quick-add-text-pending', 'quick-add-url-pending', 'drop-selection-pending', 'add-to-pending-integration', 'ensure-note-structure']],
        ['use-what-i-kept', ['integrate-pending-content', 'resolve-pending-embeds']],
        ...one('digitise-image', 'new-sketch', 'quick-peek', 'export-flashcards'),
        ['note-properties', ['upgrade-metadata', 'upgrade-folder-metadata']],
        ...one('create-bases-dashboard'),
    ], setup: one('move-ai-status-marks') },
    meetings: { daily: [
        ...one('new-meeting-note', 'record-audio'),
        ['make-meeting-note', ['create-meeting-minutes', 'import-meeting-transcript']],
        ['plaud', ['import-plaud-meetings', 'check-plaud-recordings']],
        ...one('transcribe-audio', 'name-meeting-speakers', 'review-meeting-actions'),
        ['update-meeting-note', ['update-meeting-note'], ['regenerate-meeting-summary']],
        ['add-to-meeting', ['add-to-meeting'], ['add-meeting-documents', 'add-call-transcript']],
        ...one('note-for-meeting'),
        ['share-meeting', ['share-meeting', 'copy-meeting-actions', 'export-minutes-docx'], ['export-meeting-docx']],
        ...one('same-meeting-as', 'link-earlier-meetings'),
    ], setup: one('open-plaud-import-settings') },
    tasks: { daily: [
        ...one('open-process'),
        ['process-inbox', ['process-inbox'], ['sweep-inbox', 'process-capture-inbox', 'review-captures']],
        ...one('make-google-task'),
        ['send-tasks', ['send-tasks-to-google', 'refresh-task-status']],
        ...one('bring-back-on', 'file-note', 'weekly-review', 'open-project', 'adopt-project'),
    ], setup: [...one('setup-inbox-sweep', 'setup-capture-inbox'), ['google-tasks-setup', ['setup-google-tasks', 'copy-combined-google-script']]] },
    files: { daily: [
        ['onedrive', ['insert-onedrive-link', 'refresh-onedrive-embed']],
        ['drive-lists', ['refresh-cloud-inventories', 'check-cloud-inventories']],
        ...one('resume-offload', 'find-embeds'),
        ['tidy-up', ['run-vault-upkeep', 'open-upkeep-review']],
        ...one('import-from-claude'),
    ], setup: one('setup-cloud-inventory', 'setup-vault-upkeep', 'open-claude-import-settings') },
    ask: { daily: [
        ...one('chat-with-ai', 'ask-all-notes', 'semantic-search'),
        ['related-notes', ['find-related', 'insert-related-notes']],
        ['tag-links', ['show-tag-network', 'collect-all-tags']],
    ], setup: one('manage-index') },
    reading: { daily: [
        ...one('research-web', 'web-reader', 'newsletter-fetch'),
        ['listen-newsletters', ['newsletter-audio', 'newsletter-regenerate-audio']],
        ['newsletters-read', ['newsletter-mark-brief-read', 'newsletter-mark-catchup-listened', 'newsletter-mark-caught-up']],
        ...one('kindle-sync', 'narrate-note', 'play-narration'),
    ], setup: [] },
    making: { daily: [
        ['slides', ['presentation-chat', 'build-presentation-from-storyline']],
        ...one('export-note', 'edit-mermaid-diagram'),
        ['boards', ['build-investigation-canvas', 'build-context-canvas', 'build-cluster-canvas']],
    ], setup: [] },
    'ai-apps': { daily: [
        ['ai-pack', ['create-ai-context-pack', 'copy-ai-instructions', 'refresh-ai-live-pack']],
        ...one('edit-ai-workspace', 'review-ai-handback'),
        ['notebooklm', ['notebooklm-export', 'notebooklm-toggle-selection', 'notebooklm-clear-selection', 'notebooklm-open-export-folder']],
    ], setup: [
        ...one('open-ai-workspaces-settings'),
        ['agent-index', ['setup-agent-index', 'build-agent-index', 'check-agent-index', 'copy-agent-instructions', 'copy-claude-permissions', 'write-agent-instructions']],
        ['connect-ai-app', ['open-agent-connectors', 'export-vault-map']],
    ] },
};
