/**
 * One row for one job: which actions of the registry stand together in the full window, and in which of the eight places.
 *
 * An entry has forms: the ways its job can be done, the main one first. With one form that can be used the row runs it; with more it opens a
 * page to choose. `within` names forms that the window of the main one offers as well, so they get a row of their own only while the main one
 * cannot be used. That is a claim about a window: each one is held by a test on that window (tests/actionEntries.test.ts).
 *
 * Pure data. Every action stands in exactly one entry, except those of `WITHOUT_ENTRY`.
 */
import type { PlaceId } from './settingsPlaces';

export interface ActionEntry {
    /** Stable; the id of its action when it has one form. */
    readonly id: string;
    readonly place: PlaceId;
    readonly part: 'daily' | 'setup';
    /** Action ids; the first is the main one. */
    readonly forms: readonly string[];
    readonly within?: readonly string[];
}

const one = (id: string): Pick<ActionEntry, 'id' | 'forms'> => ({ id, forms: [id] });
const many = (id: string, ...forms: string[]): Pick<ActionEntry, 'id' | 'forms'> => ({ id, forms });
const holds = (id: string, ...within: string[]): Pick<ActionEntry, 'id' | 'forms' | 'within'> => ({ id, forms: [id], within });
const place = (id: PlaceId, daily: readonly Omit<ActionEntry, 'place' | 'part'>[], setup: readonly Omit<ActionEntry, 'place' | 'part'>[] = []): ActionEntry[] => [
    ...daily.map((e): ActionEntry => ({ ...e, place: id, part: 'daily' })),
    ...setup.map((e): ActionEntry => ({ ...e, place: id, part: 'setup' })),
];

export const ENTRIES: readonly ActionEntry[] = Object.freeze([
    ...place('notes', [
        one('smart-summarize'), one('enhance-note'), one('smart-translate'),
        many('tags', 'smart-tag', 'clear-tags'),
        many('keep-for-later', 'quick-add-text-pending', 'quick-add-url-pending', 'drop-selection-pending', 'add-to-pending-integration', 'ensure-note-structure'),
        many('use-what-i-kept', 'integrate-pending-content', 'resolve-pending-embeds'),
        one('digitise-image'), one('new-sketch'), one('quick-peek'), one('export-flashcards'),
        many('note-properties', 'upgrade-metadata', 'upgrade-folder-metadata'),
        one('create-bases-dashboard'),
    ], [one('move-ai-status-marks')]),
    ...place('meetings', [
        one('new-meeting-note'), one('record-audio'),
        many('make-meeting-note', 'create-meeting-minutes', 'import-meeting-transcript'),
        many('plaud', 'import-plaud-meetings', 'check-plaud-recordings'),
        one('transcribe-audio'), one('name-meeting-speakers'), one('review-meeting-actions'),
        holds('update-meeting-note', 'regenerate-meeting-summary'),
        holds('add-to-meeting', 'add-meeting-documents', 'add-call-transcript'),
        one('note-for-meeting'),
        { ...many('share-meeting', 'share-meeting', 'copy-meeting-actions', 'export-minutes-docx'), within: ['export-meeting-docx'] },
        one('same-meeting-as'), one('link-earlier-meetings'),
    ], [one('open-plaud-import-settings')]),
    ...place('tasks', [
        one('open-process'),
        holds('process-inbox', 'sweep-inbox', 'process-capture-inbox', 'review-captures'),
        one('make-google-task'),
        many('send-tasks', 'send-tasks-to-google', 'refresh-task-status'),
        one('bring-back-on'), one('file-note'), one('weekly-review'), one('open-project'), one('adopt-project'),
    ], [one('setup-inbox-sweep'), one('setup-capture-inbox'), many('google-tasks-setup', 'setup-google-tasks', 'copy-combined-google-script')]),
    ...place('files', [
        many('onedrive', 'insert-onedrive-link', 'refresh-onedrive-embed'),
        many('drive-lists', 'refresh-cloud-inventories', 'check-cloud-inventories'),
        one('resume-offload'), one('find-embeds'),
        many('tidy-up', 'run-vault-upkeep', 'open-upkeep-review'),
        one('import-from-claude'),
    ], [one('setup-cloud-inventory'), one('setup-vault-upkeep'), one('open-claude-import-settings')]),
    ...place('ask', [
        one('chat-with-ai'), one('ask-all-notes'), one('semantic-search'),
        many('related-notes', 'find-related', 'insert-related-notes'),
        many('tag-links', 'show-tag-network', 'collect-all-tags'),
    ], [one('manage-index')]),
    ...place('reading', [
        one('research-web'), one('web-reader'), one('newsletter-fetch'),
        many('listen-newsletters', 'newsletter-audio', 'newsletter-regenerate-audio'),
        many('newsletters-read', 'newsletter-mark-brief-read', 'newsletter-mark-catchup-listened', 'newsletter-mark-caught-up'),
        one('kindle-sync'), one('narrate-note'), one('play-narration'),
    ]),
    ...place('making', [
        many('slides', 'presentation-chat', 'build-presentation-from-storyline'),
        one('export-note'), one('edit-mermaid-diagram'),
        many('boards', 'build-investigation-canvas', 'build-context-canvas', 'build-cluster-canvas'),
    ]),
    ...place('ai-apps', [
        many('ai-pack', 'create-ai-context-pack', 'copy-ai-instructions', 'refresh-ai-live-pack'),
        one('edit-ai-workspace'), one('review-ai-handback'),
        many('notebooklm', 'notebooklm-export', 'notebooklm-toggle-selection', 'notebooklm-clear-selection', 'notebooklm-open-export-folder'),
    ], [
        one('open-ai-workspaces-settings'),
        many('agent-index', 'setup-agent-index', 'build-agent-index', 'check-agent-index', 'copy-agent-instructions', 'copy-claude-permissions', 'write-agent-instructions'),
        many('connect-ai-app', 'open-agent-connectors', 'export-vault-map'),
    ]),
]);

/** The note about everything there is: it stands first under "More you can do", in none of the places. */
export const GUIDE_ACTION = 'open-feature-guide';

/** The guide, and two for "Your AI", which is no place: those are found by searching and in the settings. */
export const WITHOUT_ENTRY: readonly string[] = Object.freeze([GUIDE_ACTION, 'open-welcome', 'replace-model-name']);

export const allFormsOf = (entry: ActionEntry): readonly string[] => [...entry.forms, ...(entry.within ?? [])];

const BY_ACTION: ReadonlyMap<string, ActionEntry> = new Map(ENTRIES.flatMap((e) => allFormsOf(e).map((id) => [id, e] as const)));
const BY_ID: ReadonlyMap<string, ActionEntry> = new Map(ENTRIES.map((e) => [e.id, e]));

export const entriesOf = (id: PlaceId): readonly ActionEntry[] => ENTRIES.filter((e) => e.place === id);
export const entryById = (id: string): ActionEntry | undefined => BY_ID.get(id);
export const entryOfAction = (actionId: string): ActionEntry | undefined => BY_ACTION.get(actionId);

/** The forms to offer now. Those `within` only while the main one cannot be used. */
export function formsNow(entry: ActionEntry, usable: (actionId: string) => boolean): readonly string[] {
    const forms = usable(entry.forms[0]) ? entry.forms : allFormsOf(entry);
    return forms.filter(usable);
}

/** The action whose window holds this one, while that window can be used; else null. */
export function heldBy(actionId: string, usable: (actionId: string) => boolean): string | null {
    const entry = BY_ACTION.get(actionId);
    if (!entry?.within?.includes(actionId)) return null;
    return usable(entry.forms[0]) ? entry.forms[0] : null;
}
