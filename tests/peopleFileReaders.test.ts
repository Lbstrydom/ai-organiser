/**
 * The people files (who was in which meeting) and the decision files (what was decided about its actions) must reach no model, index, export or list of notes to choose from. This file holds the
 * complete list of code that lists vault files: each either leaves people files out (`guarded`) or says why it never meets one. A new reader
 * that is not on the list fails here. Then the ways out are tried, also with indexes an older version filled.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { isPeopleFile } from '../src/core/peopleFiles';
import { isInIndexScope } from '../src/services/agentIndex/agentIndexService';
import { CONNECTOR_SERVER_SOURCE } from '../src/services/agentConnectors/connectorServerSource';
import { SimpleVectorStore } from '../src/services/vector/simpleVectorStore';
import { VectorStoreService } from '../src/services/vector/vectorStoreService';
import { createTFile } from './mocks/obsidian';
import { PresentationSourceService } from '../src/services/chat/presentationSourceService';
import { createVaultPort } from '../src/services/captureInbox/captureVaultPort';
import { SelectionService } from '../src/services/notebooklm/selectionService';
import { getScopedFiles } from '../src/ui/utils/vaultFileScope';

const MD_FOLDERS = 'lists folders only';
const AUDIO = 'lists audio, documents or other non-note files only';
const BY_PROPERTY = 'picks notes by a property or a tag in the metadata cache, and a people file has neither';
const ROOT = 'reads only notes inside its own output folder that carry its own marker';

/** `other`: one of the readers needs no guard, and why */
type Reader = { count: number } & ({ guarded: true; other?: string } | { why: string });
const READERS: Record<string, Reader> = {
    'src/commands/agentIndexCommands.ts': { count: 1, guarded: true },
    'src/commands/canvasCommands.ts': { count: 1, why: BY_PROPERTY },
    'src/commands/captureInboxCommands.ts': { count: 2, why: MD_FOLDERS },
    'src/commands/inboxSweepCommands.ts': { count: 1, guarded: true },
    'src/commands/semanticSearchCommands.ts': { count: 1, guarded: true },
    'src/core/peopleFiles.ts': { count: 1, why: 'the rule itself (a comment)' },
    'src/main.ts': { count: 2, why: 'asks only whether the vault has any note, and looks at file endings and web addresses in properties; reads no text' },
    'src/services/agentIndex/agentIndexService.ts': { count: 2, guarded: true },
    'src/services/aiStatusMove.ts': { count: 2, why: BY_PROPERTY },
    'src/services/attachmentEligibility.ts': { count: 2, why: 'compares file names to find ambiguous links; reads no text' },
    'src/services/attachmentHomeService.ts': { count: 1, why: 'reads links from the metadata cache, and a people file has none' },
    'src/services/audioTranscriptionService.ts': { count: 2, why: AUDIO },
    'src/services/captureInbox/captureDepsFactory.ts': { count: 1, why: MD_FOLDERS },
    'src/services/captureInbox/captureVaultPort.ts': { count: 1, guarded: true },
    'src/services/captureInbox/captureWriter.ts': { count: 1, why: BY_PROPERTY },
    'src/services/chat/chatSearchService.ts': { count: 1, why: ROOT },
    'src/services/chat/conversationPersistenceService.ts': { count: 2, why: ROOT },
    'src/services/embedScanService.ts': { count: 2, guarded: true, other: 'compares file names only' },
    'src/services/filing/filingContext.ts': { count: 1, guarded: true },
    'src/services/rhythm/earlierMeetings.ts': { count: 1, why: 'picks meeting notes by `aio-meeting-id` in the metadata cache, and a people file has none' },
    'src/services/rhythm/meetingSeries.ts': { count: 1, guarded: true },
    'src/services/rhythm/personMeetings.ts': { count: 1, why: 'picks meeting notes by `aio-meeting-id` in the metadata cache, and a people file has none' },
    'src/services/rhythm/personNotes.ts': { count: 1, guarded: true },
    'src/services/rhythm/raiseTopic.ts': { count: 1, why: 'compares note paths to find a name taken in other capitals; reads no text, and a people file is not in the people folder' },
    'src/services/filing/noteLinkHandler.ts': { count: 1, why: BY_PROPERTY },
    'src/services/inboxSweep/sweepCommit.ts': { count: 1, why: BY_PROPERTY },
    'src/services/meetingPipeline/join/meetingHold.ts': { count: 1, why: 'leaves people files out by name before it looks at a note' },
    'src/services/meetingPipeline/join/latePages.ts': { count: 2, why: 'takes pictures by their extension, and reads the links of meeting notes from the metadata cache' },
    'src/services/scribe/scribeVault.ts': { count: 2, why: 'picks notes by a Kindle property, a Scribe marker or a link with the ASIN of a book; a people file has none of these' },
    'src/services/sketch/pageWatch.ts': { count: 1, why: 'looks for conflict copies of pictures by name' },
    'src/services/meetingPipeline/join/matchNotes.ts': { count: 1, why: BY_PROPERTY },
    'src/services/meetingPipeline/callPorts.ts': { count: 2, why: 'takes transcript files by their extension and notes by a property; a people file has neither' },
    'src/services/meetingPipeline/meetingActionsService.ts': { count: 2, why: BY_PROPERTY },
    'src/services/meetingPipeline/meetingDocs/meetingDocumentsPorts.ts': { count: 2, why: 'takes only notes with a transcript marker, and documents by their extension; a people file is neither' },
    'src/services/meetingPipeline/people/meetingNamesService.ts': { count: 1, why: 'it takes only transcript files and notes with a meeting id; a people file has neither marker' },
    'src/services/meetingPipeline/people/meetingPeopleStore.ts': { count: 1, why: 'reads the people files or the decision files themselves, by their exact kind' },
    'src/services/meetingPipeline/processingRuntime.ts': { count: 4, why: 'picks notes by a property (the added transcript and the notes the person kept about a meeting, each by its own; one of the places only looks whether the note of a meeting exists), and the meeting inbox takes recordings and transcript files; a people file is neither (it has no transcript marker and no timed lines)' },
    'src/services/migrationService.ts': { count: 1, guarded: true },
    'src/services/notebooklm/selectionService.ts': { count: 3, guarded: true },
    'src/services/pdfService.ts': { count: 2, why: AUDIO },
    'src/services/plaudImport/plaudWriter.ts': { count: 1, why: BY_PROPERTY },
    'src/services/process/waitingSources.ts': { count: 4, why: BY_PROPERTY },
    'src/services/projects/projectService.ts': { count: 1, why: BY_PROPERTY },
    'src/services/referrerSet.ts': { count: 2, why: 'looks for links to one file, and a people file has none' },
    'src/services/textMarks.ts': { count: 1, guarded: true },
    'src/services/upkeep/upkeepRuntime.ts': { count: 3, guarded: true, other: 'lists canvas files only' },
    'src/services/vector/vectorStoreService.ts': { count: 3, guarded: true },
    'src/services/visualEmbedding/visualIndexService.ts': { count: 2, guarded: true },
    'src/services/visualEmbedding/visualStart.ts': { count: 1, guarded: true },
    'src/services/filing/addToNote.ts': { count: 1, guarded: true },
    'src/ui/coordinators/AudioAttachCoordinator.ts': { count: 1, why: AUDIO },
    'src/ui/modals/CommandPickerModal.ts': { count: 1, why: 'asks only whether the vault has any note' },
    'src/ui/modals/ExportModal.ts': { count: 1, guarded: true },
    'src/ui/modals/FlashcardExportModal.ts': { count: 2, guarded: true, other: 'lists documents and images only' },
    'src/ui/modals/GuidedJobModal.ts': { count: 1, why: AUDIO },
    'src/ui/modals/KeepTargetPicker.ts': { count: 1, guarded: true },
    'src/ui/modals/KindleSyncModal.ts': { count: 1, why: AUDIO },
    'src/ui/modals/MeetingTranscriptChooserModal.ts': { count: 1, why: 'lists transcript exports by extension, and .md is not one' },
    'src/ui/modals/MermaidChatModal.ts': { count: 1, why: AUDIO },
    'src/ui/modals/MinutesCreationModal.ts': { count: 3, guarded: true, other: 'lists audio, documents or other non-note files only' },
    'src/ui/modals/PlaudLinkChooserModal.ts': { count: 2, guarded: true, other: 'takes only notes the guarded reader gave' },
    'src/ui/modals/SlideTemplateReviewModal.ts': { count: 1, why: AUDIO },
    'src/ui/modals/SourcePickerModal.ts': { count: 1, guarded: true },
    'src/ui/modals/pickerRequirements.ts': { count: 1, why: 'a comment' },
    'src/ui/settings/AgentIndexSettingsSection.ts': { count: 1, why: MD_FOLDERS },
    'src/ui/settings/CaptureInboxSettingsSection.ts': { count: 1, why: MD_FOLDERS },
    'src/ui/settings/CloudInventorySettingsSection.ts': { count: 1, why: MD_FOLDERS },
    'src/ui/settings/InboxSweepSettingsSection.ts': { count: 1, why: MD_FOLDERS },
    'src/ui/settings/ProjectsSettingsSection.ts': { count: 1, why: MD_FOLDERS },
    'src/ui/settings/ProtectedFoldersSettingsSection.ts': { count: 1, why: MD_FOLDERS },
    'src/ui/settings/VaultUpkeepSettingsSection.ts': { count: 1, why: MD_FOLDERS },
    'src/ui/settings/weeklyRhythmSetting.ts': { count: 1, why: 'counts notes by the return-date property in the metadata cache, and a people file has none (the counter leaves them out as well)' },
    'src/ui/settings/components/FolderSuggest.ts': { count: 1, why: MD_FOLDERS },
    'src/ui/setup/FolderListEditor.ts': { count: 1, why: 'counts notes per folder; shows no file' },
    'src/ui/utils/filePickers.ts': { count: 2, guarded: true },
    'src/ui/utils/vaultFileScope.ts': { count: 1, guarded: true },
    'src/utils/folderContextUtils.ts': { count: 1, guarded: true },
    'src/utils/frontmatterUtils.ts': { count: 1, why: BY_PROPERTY },
    'src/utils/tagNetworkUtils.ts': { count: 1, why: BY_PROPERTY },
    'src/utils/tagUtils.ts': { count: 2, guarded: true },
    'src/utils/vaultPathFetcher.ts': { count: 1, guarded: true },
};
/** Code that walks a folder and takes the notes in it. */
const WALKERS: Record<string, { guarded: true } | { why: string }> = {
    'src/services/chat/creationSourceController.ts': { guarded: true },
    'src/services/chat/presentationSourceService.ts': { guarded: true },
    'src/services/embedScanService.ts': { guarded: true },
    'src/services/migrationService.ts': { guarded: true },
    'src/services/taxonomySuggestionService.ts': { guarded: true },
    'src/ui/modals/TagScopeModal.ts': { guarded: true },
    'src/utils/folderContextUtils.ts': { guarded: true },
    'src/utils/tagUtils.ts': { guarded: true },
    'src/services/chat/projectService.ts': { why: 'the chat projects folder: conversations and _project.md, by their own marker' },
    'src/services/dictionaryService.ts': { why: 'the dictionaries folder: files with a dictionary table' },
    'src/services/participantListService.ts': { why: 'the participant lists folder, which is not where people files are made' },
};

const ROOT_DIR = path.resolve(__dirname, '..');
const sources = (): Map<string, string> => {
    const out = new Map<string, string>();
    const walk = (dir: string): void => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p); else if (p.endsWith('.ts')) out.set(path.relative(ROOT_DIR, p).replace(/\\/g, '/'), fs.readFileSync(p, 'utf8'));
        }
    };
    walk(path.join(ROOT_DIR, 'src'));
    return out;
};
const GUARD = /notPeopleFile|isPeopleFile|isInIndexScope/;

describe('every reader of vault files is known', () => {
    const all = sources();

    it('lists them all, with the number of places', () => {
        const found: Record<string, number> = {};
        for (const [file, text] of all) {
            const n = (text.match(/getMarkdownFiles\(|getAllLoadedFiles\(|vault\s*\.getFiles\(/g) ?? []).length;
            if (n > 0) found[file] = n;
        }
        expect(found).toEqual(Object.fromEntries(Object.entries(READERS).map(([f, r]) => [f, r.count])));
    });

    it('each one leaves people files out, or says why it never meets one', () => {
        for (const [file, r] of [...Object.entries(READERS), ...Object.entries(WALKERS)]) {
            if ('guarded' in r) {
                // One guard for each reader at least, without the import
                const uses: number = (all.get(file) ?? '').split('\n').filter((l) => !/^\s*(import|export|\*|\/\/)/.test(l)).join('\n').match(new RegExp(GUARD.source, 'g'))?.length ?? 0;
                expect(uses, `${file}: guards`).toBeGreaterThanOrEqual('count' in r ? (r as { count: number }).count - ('other' in r ? 1 : 0) : 1);
            }
            else expect(r.why.length, file).toBeGreaterThan(8);
        }
    });

    it('knows every folder walk that takes notes', () => {
        const found = [...all].filter(([, t]) => /\.children\b/.test(t) && /instanceof TFile && \w+\.extension === 'md'|\.extension === 'md';\s*\}/.test(t) && /for \(const child of|\.children\s*\.filter/.test(t)).map(([f]) => f).sort();
        expect(found.filter((f) => !(f in WALKERS))).toEqual([]);
    });
});

const NAMES = ['aio-people-0123456789ab.md', 'aio-people-0123456789ab 2.md', 'AIO-People-0123456789AB (Conflicted copy x 202612151200).md', 'aio-people-0123456789ab.sync-conflict-20261215-120000-ABCDEFG.md',
    'aio-decisions-0123456789ab-2026.md', 'aio-decisions-0123456789ab-2026-2.md', 'aio-decisions-0123456789ab-2026 (Conflicted copy x 202612151200).md'];
/** One of each kind: the people, and the decisions about their actions */
const KINDS = [NAMES[0], NAMES[4]];
const NOT = ['aio-people-0123456789abc.md', 'aio-decisions-0123456789abc.md', 'aio-decisions.md', 'People.md', 'aio-people-0123456789ab.txt', 'my aio-people-0123456789ab.md'];
const OPEN = { includeFolders: [], excludeFolders: [], protectedFolders: [], includeAliases: false, includeHeadings: false, frontmatterKeys: [], exportUnresolvedLinks: false };

describe('the index scope and the connector', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-people-parity-'));
    const file = path.join(dir, 'server.cjs');
    fs.writeFileSync(file, CONNECTOR_SERVER_SOURCE);
    const server = createRequire(path.join(process.cwd(), 'package.json'))(file) as { scopeAllows(p: string, scope: Record<string, unknown>): boolean };
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('agree that a people file is never in scope, in any folder, also when that folder is shared', () => {
        for (const folder of ['', 'Work/', 'AI-Organiser/Config/People/']) {
            for (const n of NAMES) {
                expect(isInIndexScope(folder + n, OPEN), n).toBe(false);
                expect(server.scopeAllows(folder + n, OPEN), n).toBe(false);
                expect(server.scopeAllows(folder + n, { ...OPEN, requireOptIn: true, shareFolders: ['Work', 'AI-Organiser'] }), n).toBe(false);
            }
            for (const n of NOT.filter((x) => x.endsWith('.md'))) expect(server.scopeAllows(folder + n, OPEN), n).toBe(isInIndexScope(folder + n, OPEN));
        }
    });
});

describe.each(KINDS)('semantic search: %s', (KIND) => {
    const doc = (filePath: string, i = 0): never => ({ id: `${filePath}-${i}`, filePath, chunkIndex: i, content: 'text', embedding: [1, 0], metadata: { title: 'x', createdTime: 0, modifiedTime: 0, contentHash: 'h', wordCount: 1, tokens: 1 } }) as never;
    const OLD = `Moved/${KIND}`;

    it('never returns one that an older version indexed', async () => {
        const store = new SimpleVectorStore();
        await store.upsert([doc(OLD), doc(`Moved/${NAMES[2]}`), doc('Note.md')]);
        expect((await store.search([1, 0], 10)).map((r) => r.document.filePath)).toEqual(['Note.md']);
    });

    const service = (store: SimpleVectorStore, paths: string[]): VectorStoreService => {
        const app = { vault: { getMarkdownFiles: () => paths.map((p) => createTFile(p)), getFileByPath: () => null, read: vi.fn(async () => 'text') } };
        const s = new VectorStoreService(app as never, { ...DEFAULT_SETTINGS }, { generateEmbedding: async () => ({ success: true, embedding: [1, 0] }), batchGenerateEmbeddings: async (t: string[]) => ({ success: true, embeddings: t.map(() => [1, 0]) }) } as never);
        (s as unknown as { vectorStore: unknown; loadPromise: unknown }).vectorStore = store;
        return s;
    };

    it('takes it out of the index the first time the index is used; when that fails, results still leave it out and the next use tries again', async () => {
        const store = new SimpleVectorStore();
        await store.upsert([doc(OLD), doc('Note.md')]);
        const s = service(store, [OLD, 'Note.md']);
        const remove = vi.spyOn(store, 'removeFile').mockRejectedValueOnce(new Error('busy'));
        expect((await s.search('q')).map((r) => r.document.filePath)).toEqual(['Note.md']);
        expect(await store.getDocumentsByFile(OLD)).toHaveLength(1);
        await s.search('again');
        expect(await store.getDocumentsByFile(OLD)).toHaveLength(0);
        expect(remove).toHaveBeenCalledTimes(2);
    });

    it('never indexes one, whoever asks, and reads it for nothing', async () => {
        const store = new SimpleVectorStore();
        const s = service(store, [OLD]);
        expect(await s.indexNote(createTFile(OLD))).toBe(true);
        expect(await s.indexVault()).toEqual({ indexed: 0, failed: 0 });
        expect(await store.getDocumentsByFile(OLD)).toHaveLength(0);
        expect((s as unknown as { app: { vault: { read: { mock: { calls: unknown[] } } } } }).app.vault.read.mock.calls).toHaveLength(0);
    });

    it('a note that gets such a name leaves the index', async () => {
        const store = new SimpleVectorStore();
        await store.upsert([doc('Note.md')]);
        const s = service(store, [OLD]);
        await s.renameNote('Note.md', OLD);
        expect(await store.getDocumentsByFile('Note.md')).toHaveLength(0);
        expect(await store.getDocumentsByFile(OLD)).toHaveLength(0);
    });
});

describe.each(KINDS)('picked or linked by hand: %s', (KIND) => {
    const PEOPLE = createTFile(`Moved/${KIND}`);
    const NOTE = createTFile('Note.md');
    const read = vi.fn(async () => 'text');
    const byPath = (p: string): unknown => [PEOPLE, NOTE].find((f) => f.path === p) ?? null;
    const app = (active: unknown = PEOPLE): never => ({
        workspace: { getActiveFile: () => active },
        vault: { getAbstractFileByPath: byPath, read, getFiles: () => [PEOPLE, NOTE], getMarkdownFiles: () => [PEOPLE, NOTE] },
        metadataCache: {
            getFileCache: () => ({ links: [{ link: PEOPLE.path }, { link: NOTE.path }] }), getCache: () => ({ links: [{ link: PEOPLE.path }, { link: NOTE.path }] }), getFirstLinkpathDest: byPath,
        },
    }) as never;

    it('is not a source for slides: not the open note, not a chosen one, and it is not read', async () => {
        const slides = new PresentationSourceService(app(), {} as never);
        expect(slides.detectActiveNote()).toBeNull();
        expect(new PresentationSourceService(app(NOTE), {} as never).detectActiveNote()?.ref).toBe(NOTE.path);
        const got = await slides.resolve([{ kind: 'note', ref: PEOPLE.path }] as never, {} as never);
        expect(got.usable).toEqual([]);
        expect(got.failures.map((f) => f.code)).toEqual(['note-not-found']);
        expect(read).not.toHaveBeenCalled();
    });

    it('is not offered as a file of this note, and is no attachment of a capture', () => {
        expect(getScopedFiles(app(), NOTE as never, 'active-note', () => true).files.map((f) => f.path)).toEqual([NOTE.path]);
        expect(createVaultPort(app()).resolveAttachments(NOTE.path).resolved).toEqual([NOTE.path]);
    });

    it('is left out of a NotebookLM selection made by hand', async () => {
        expect((await new SelectionService(app(), 'x').selectManual([PEOPLE.path, NOTE.path])).files.map((f) => f.path)).toEqual([NOTE.path]);
    });
});

it('the name test used here is the one the plugin uses', () => {
    for (const n of NAMES) expect(isPeopleFile(`a/${n}`)).toBe(true);
    for (const n of NOT) expect(isPeopleFile(`a/${n}`)).toBe(false);
});
