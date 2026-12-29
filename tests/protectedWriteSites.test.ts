/**
 * Protected folders: every write-API call site in `src/` must be classified.
 *
 * The plugin promises it never modifies, renames, trashes or creates anything inside a
 * protected folder. That promise holds only while every place that can write is either
 * guarded or confined to a plugin output location that is validated disjoint from the
 * protected list. This test is the same discipline as the ESLint note-write seam: it scans
 * the source for Obsidian write APIs and fails when
 *   - a file has a write site that is not in the manifest below (a new, unclassified site),
 *   - a file's count changed (a new site slipped into an already-classified file),
 *   - a manifest entry no longer matches the source (stale), or
 *   - a file classified `guarded` no longer calls a guard.
 *
 * Classes:
 *   guarded      the file calls assertWritable / assertWritableActive / guardActiveNote, or goes
 *                through the note-write seam (applyNoteEdit / writeNote). Any remaining site in
 *                the file writes only to a plugin output root (see `reason`).
 *   output-root  creates or overwrites only under a configured plugin output folder.
 *   plugin-data  writes only to the plugin's own data / config folder.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

type SiteClass = 'guarded' | 'output-root' | 'plugin-data';
interface Entry {
	count: number;
	cls: SiteClass;
	reason: string;
	/**
	 * For a `guarded` file: how many of its write sites have NO guard call in the lines just above
	 * them, because they only touch a plugin output root or sit behind an entry-point guard. Every
	 * other site must have a guard within `GUARD_WINDOW` lines above it. Default 0.
	 */
	exempt?: number;
}

const MANIFEST: Record<string, Entry> = {
	'src/services/scribe/scribeVault.ts': { count: 2, cls: 'guarded', reason: 'a new note and its pictures are made only after assertWritable on their path; a note that is there goes through applyNoteEdit' },
	// ── The seam and the guarded user-note writers ──────────────────────────────────────────
	'src/services/noteEdit/noteWritePort.ts': { count: 3, cls: 'guarded', exempt: 2, reason: 'the seam; asserts writability before any editor or vault write (the editor retry, setValue, is one more write after that same check)' },
	'src/utils/tagUtils.ts': { count: 3, cls: 'guarded', exempt: 0, reason: 'the tag writers go through writeNote (guarded at entry and again at the write); saveAllTags guards its target; the rest is the tags output file' },
	'src/utils/frontmatterUtils.ts': { count: 1, cls: 'guarded', reason: 'updateAIOMetadata guards before processFrontMatter' },
	'src/services/projects/projectStatusWrite.ts': { count: 2, cls: 'guarded', reason: 'the project status pick calls assertWritableActive before vault.process and the processFrontMatter fallback' },
	'src/services/aiStatusMove.ts': { count: 1, cls: 'guarded', reason: 'the reviewed move of AI marks calls assertWritableActive before vault.process; protected folders are never scanned' },
	'src/services/guide/guideNote.ts': { count: 2, cls: 'guarded', reason: 'the guide note is made only after assertWritable on its path; a note that is there goes through applyNoteEdit' },
	'src/utils/editorUtils.ts': { count: 2, cls: 'guarded', reason: 'editor helpers call guardActiveNote' },
	'src/commands/generateCommands.ts': { count: 1, cls: 'guarded', reason: 'editor write calls guardActiveNote' },
	'src/commands/highlightCommands.ts': { count: 1, cls: 'guarded', reason: 'selection edits call guardActiveNote' },
	'src/commands/smartNoteCommands.ts': { count: 1, cls: 'guarded', reason: 'new-note create is guarded; editor inserts go through editorUtils' },
	'src/services/resultNote.ts': { count: 1, cls: 'guarded', reason: 'a new note for a result, made at a click; the path is checked just before' },
	'src/commands/summarizeCommands.ts': { count: 1, cls: 'guarded', exempt: 1, reason: 'note edits go through applyNoteEdit; the create is the transcript output file' },
	'src/ui/modals/MermaidChatModal.ts': { count: 2, cls: 'guarded', reason: 'editor writes call guardActiveNote' },
	'src/ui/modals/UnifiedChatModal.ts': { count: 1, cls: 'output-root', reason: 'the chat export under the chat output root; editor inserts go through editorUtils' },
	'src/ui/chat/ResearchModeHandler.ts': { count: 2, cls: 'output-root', reason: 'vault.create/modify target the research output note; note edits go through writeResult (applyNoteEdit)' },
	'src/main.ts': { count: 2, cls: 'guarded', reason: 'the suggestion apply port: createFolder and renameFile each re-check assertWritable at their own seam (suggestionApply.ts decides and preflights)' },
	'src/commands/notebookLMCommands.ts': { count: 2, cls: 'guarded', reason: 'selection-tag writes call assertWritable' },
	'src/services/notebooklm/selectionService.ts': { count: 3, cls: 'guarded', reason: 'selection-tag writes call assertWritableActive' },
	'src/services/audioNarration/narrationEmbedManager.ts': { count: 3, cls: 'guarded', reason: 'embed block sync calls assertWritableActive' },
	'src/services/imageProcessorService.ts': { count: 2, cls: 'guarded', reason: 'replaceOriginal calls assertWritableActive' },
	'src/services/audioCompressionService.ts': { count: 2, cls: 'guarded', reason: 'replaceAudioFile calls assertWritableActive' },
	'src/services/audioCleanupService.ts': { count: 1, cls: 'guarded', reason: 'deleteAudioFile calls assertWritable' },
	'src/services/oneDriveEmbedService.ts': { count: 2, cls: 'guarded', reason: 'refresh calls assertWritableActive; the copy-in create writes the OneDrive embed folder' },
	'src/commands/semanticSearchCommands.ts': { count: 1, cls: 'guarded', reason: 'export-to-note create calls assertWritableActive; the append goes through applyNoteEdit' },
	'src/utils/companionUtils.ts': { count: 1, cls: 'guarded', reason: 'companion create beside the source calls assertWritableActive' },

	'src/services/agentIndex/agentIndexService.ts': { count: 10, cls: 'guarded', exempt: 7, reason: 'every adapter write goes through an OutputPlan that only planOutput can build, and planOutput asserts writability of the index path and both sidecar names' },
	'src/services/cloudInventory/cloudInventoryService.ts': { count: 2, cls: 'guarded', reason: 'hub note creation asserts writability first; updates go through applyNoteEdit' },
	'src/services/inboxSweep/sweepCommit.ts': { count: 2, cls: 'guarded', reason: 'the report note is created after assertWritable and validateReportPath; updates go through applyNoteEdit' },
	'src/services/projects/projectService.ts': { count: 2, cls: 'guarded', reason: 'a new project folder and note are made only after assertWritable(create) on the note path, and the text passes the keep-out rules; adoption goes through applyNoteEdit' },
	'src/services/rhythm/raiseTopic.ts': { count: 1, cls: 'guarded', reason: 'the person note is made only after assertWritable(create) on its path and the people folder, which is validated disjoint from the protected list; every topic added to an existing note goes through applyNoteEdit after assertWritable(modify)' },
	'src/services/filing/fileNote.ts': { count: 1, cls: 'guarded', reason: 'Undo of a trashed note: createBinary only to write that same file back where nothing is, after assertWritable(create)' },
	'src/services/filing/moveCore.ts': { count: 2, cls: 'guarded', reason: 'the one filing core: trash and move each call assertWritable (a move with its destination and protected referrers) first; the sweep and the filing window both use it' },
	'src/services/plaudImport/plaudWriter.ts': { count: 5, cls: 'guarded', reason: 'Import Plaud meetings: createFolder, create of a NEW note or transcript file, createBinary of a NEW audio file, trashFile of a transcript or audio file this run created or of the (added) file of a meeting once the person removed all of it, and renameFile of a meeting note to its generated title, each after assertWritable; the one edit of an existing note goes through applyNoteEdit' },
	'src/services/meetingPipeline/processingRuntime.ts': { count: 5, cls: 'plugin-data', reason: 'the generated-content sidecar, the stored briefs of brief notes (written by keepBriefIn in execBriefFinish.ts through the adapter handed to it, one turn per store file) and the kept long-recording parts (mkdir, write, remove) live under the plugin data folder, never in the vault; every note write goes through applyNoteEdit or the Plaud vault port' },
	'src/services/meetingPipeline/recordingCleanup/ports.ts': { count: 2, cls: 'guarded', reason: 'bin a meeting recording: trashFile only after assertWritable(delete) and the keep-out rules, createBinary only to write that same file back where nothing is, after assertWritable(create); the one note edit goes through applyNoteEdit' },
	'src/services/meetingPipeline/meetingRecord.ts': { count: 4, cls: 'plugin-data', reason: 'the record of a whole reading and the written action lines (mkdir, write, rename, remove) live under the plugin data folder, never in the vault' },
	'src/services/meetingPipeline/people/meetingNamesService.ts': { count: 3, cls: 'plugin-data', reason: 'the receipt of the names a note was written with (mkdir, write, remove) lives under the plugin data folder, never in the vault' },
	'src/services/meetingPipeline/people/meetingPeopleStore.ts': { count: 3, cls: 'guarded', reason: 'this computer\'s own people file: createFolder and create after assertWritable(create), process after assertWritable(modify); it never writes another computer\'s file' },
	'src/services/meetingPipeline/meetingActionsLedgerStore.ts': { count: 2, cls: 'plugin-data', reason: 'the decisions log (mkdir and append) lives under the plugin data folder, outside the vault' },
	'src/services/meetingPipeline/meetingActionsService.ts': { count: 3, cls: 'plugin-data', reason: 'the log adapter wiring only hands the plugin data folder to the ledger store; every note edit goes through applyNoteEdit' },
	'src/services/claudeImport/importWriter.ts': { count: 2, cls: 'guarded', reason: 'Import from Claude: createFolder and createBinary of a NEW note in the chosen vault folder, each after assertWritable; never overwrites, modifies or deletes' },
	'src/services/captureInbox/captureWriter.ts': { count: 1, cls: 'guarded', reason: 'the only create (an organised note or a bare-media companion) asserts writability and refuses an existing path first; edits to the capture note go through applyNoteEdit' },
	'src/services/agentIndex/agentInstructionsWriter.ts': { count: 2, cls: 'guarded', reason: 'the file is created only after validateInstructionsPath and a writability check; updates go through applyNoteEdit' },
	'src/services/agentConnectors/connectorFiles.ts': { count: 10, cls: 'guarded', reason: 'plugin-owned output in the user-chosen visible folder: assertWritable before and again right before the swap, replaced only when the file carries the plugin marker' },
	'src/services/agentConnectors/connectorScope.ts': { count: 9, cls: 'guarded', reason: 'the plugin-owned scope file under the hidden output root: assertWritable before the write, temp then rename, never replaces a file that is not its own' },
	'src/services/agentConnectors/connectorRuntime.ts': { count: 2, cls: 'guarded', reason: 'the export is written only into the chosen visible folder after connectorFolderPath and a writability check, creates its folder, replaces only files that carry its marker, and trashes only superseded parts of its own' },
	'src/services/upkeep/upkeepReport.ts': { count: 2, cls: 'guarded', reason: 'the report is created only after reportPathFor and a writability check, and replaced only over its own signed file through applyNoteEdit' },
	'src/services/canvas/canvasWritePort.ts': { count: 1, cls: 'guarded', reason: 'the only code that edits an existing canvas; asserts writability of the canvas path before vault.process' },
	'src/services/offload/offloadRuntime.ts': { count: 1, cls: 'guarded', reason: 'the final trash asserts writability of the source file first; note edits go through applyNoteEdit and canvas edits through the canvas write port' },
	'src/services/aiWorkspaces/packStore.ts': { count: 5, cls: 'guarded', reason: 'plugin-owned pack output in the chosen visible folder: packFolderPath and assertWritable before every create, only the store\'s own pack-*.md names are ever trashed' },
	'src/utils/ensureFolderTree.ts': { count: 1, cls: 'guarded', reason: 'createFolder for each missing level of a folder each after assertWritable; its callers are the connector export and the AI workspace pack store' },
	'src/services/settingsCopy.ts': { count: 1, cls: 'plugin-data', reason: 'the copy of the settings that is made before old ones are taken out, in the plugin folder' },
	'src/services/operations/operationIndex.ts': { count: 3, cls: 'plugin-data', reason: 'operation summaries and their folder live in the plugin folder; nothing is written to a note' },
	'src/services/offload/offloadJournal.ts': { count: 9, cls: 'plugin-data', reason: 'the offload journal and its temp files live in the plugin folder' },

	'src/services/filing/newFolderFiling.ts': { count: 2, cls: 'guarded', reason: 'File into a new folder: createFolder only for a missing level inside a PARA root, after assertWritable(create) and the pure rules (not protected, inbox, Later or Feeds); trashFile only of a folder this action created and only while it is empty, after assertWritable(delete)' },
	'src/ui/chat/PresentationModeHandler.ts': { count: 2, cls: 'guarded', reason: 'storyline notes: the folder create and the note create each assert writability first (the saved-note update goes through applyNoteEdit)' },
	'src/ui/chat/presentation/presentationExporter.ts': { count: 2, cls: 'guarded', reason: 'deck HTML export: writability is asserted before the folder create and again for the final path' },
	// ── Plugin output roots (validated disjoint from protected folders) ─────────────────────
	'src/ui/utils/saveWordFile.ts': { count: 1, cls: 'guarded', reason: 'Word export (minutes and meetings): a new file only, after assertWritableActive; never replaces one' },
	'src/services/audio/audioImportService.ts': { count: 3, cls: 'output-root', reason: 'audio import into the configured recordings folder' },
	'src/services/audioNarration/audioNarrationService.ts': { count: 1, cls: 'output-root', reason: 'narration audio under the narration output folder' },
	'src/services/canvas/canvasUtils.ts': { count: 2, cls: 'output-root', reason: 'new boards under the canvas output folder' },
	'src/services/chat/conversationPersistenceService.ts': { count: 7, cls: 'output-root', reason: 'chat conversations under the chat root' },
	'src/services/chat/globalMemoryService.ts': { count: 2, cls: 'output-root', reason: 'chat memory under the chat root' },
	'src/services/chat/projectService.ts': { count: 9, cls: 'output-root', reason: 'chat projects under the chat root' },
	'src/services/dashboardService.ts': { count: 3, cls: 'output-root', reason: 'dashboards under the dashboards output folder' },
	'src/services/export/exportService.ts': { count: 1, cls: 'output-root', reason: 'document export under the export output folder' },
	'src/services/kindle/kindleSyncService.ts': { count: 2, cls: 'output-root', reason: 'highlight notes under the Kindle output folder' },
	'src/services/mermaidExportService.ts': { count: 6, cls: 'output-root', reason: 'diagram exports under the export output folder' },
	'src/services/mermaidTemplateService.ts': { count: 3, cls: 'output-root', reason: 'diagram templates under the plugin folder' },
	'src/services/minutesService.ts': { count: 3, cls: 'guarded', exempt: 1, reason: 'both generators call assertWritable on the meeting folder the person picked before anything is written; the exempt create is further below that same check' },
	'src/services/newsletter/catchUp/catchUpEpisode.ts': { count: 2, cls: 'output-root', reason: 'catch-up episode notes and owned audio under the newsletter output folder; each create and trash asserts containment in that root first' },
	'src/services/newsletter/newsletterAudioService.ts': { count: 3, cls: 'output-root', reason: 'brief audio under the newsletter output folder' },
	'src/services/newsletter/newsletterService.ts': { count: 7, cls: 'output-root', reason: 'newsletter notes under the newsletter output folder' },
	'src/services/notebooklm/sourcePackService.ts': { count: 9, cls: 'output-root', reason: 'source packs under the NotebookLM export folder' },
	'src/services/notebooklm/writer.ts': { count: 3, cls: 'output-root', reason: 'source pack files under the NotebookLM export folder' },
	'src/services/pdfService.ts': { count: 2, cls: 'output-root', reason: 'PDF exports under the export output folder' },
	'src/services/research/researchOrchestrator.ts': { count: 5, cls: 'output-root', reason: 'research notes under the research output folder' },
	'src/services/research/researchUsageService.ts': { count: 3, cls: 'output-root', reason: 'usage log under the plugin folder' },
	'src/services/sketch/sketchExport.ts': { count: 2, cls: 'guarded', reason: 'a page asks assertWritable for its picture right before it is created or written again' },
	'src/services/webReaderService.ts': { count: 1, cls: 'output-root', reason: 'article lists under the web reader output folder' },
	'src/ui/modals/AudioRecorderModal.ts': { count: 3, cls: 'output-root', reason: 'recordings under the recordings folder' },
	'src/ui/modals/DashboardCreationModal.ts': { count: 1, cls: 'output-root', reason: 'dashboard folder under the output root' },
	'src/ui/modals/MinutesCreationModal.ts': { count: 1, cls: 'guarded', reason: 'the transcript note calls assertWritable on the meeting folder the person picked' },
	'src/ui/modals/TranscribeOnlyModal.ts': { count: 1, cls: 'output-root', reason: 'transcript note under the transcript output folder' },
	'src/utils/minutesUtils.ts': { count: 1, cls: 'output-root', reason: 'ensureFolderExists creates the output folder it was asked for' },

	// ── Plugin data and configuration ───────────────────────────────────────────────────────
	'src/services/configurationService.ts': { count: 4, cls: 'plugin-data', reason: 'config files under the plugin config folder' },
	'src/services/dictionaryService.ts': { count: 4, cls: 'plugin-data', reason: 'dictionaries under the plugin config folder' },
	'src/services/participantListService.ts': { count: 2, cls: 'plugin-data', reason: 'participant lists under the plugin folder or the minutes folder; its folder is made by ensureFolderExists' },
	'src/services/notebooklm/registry.ts': { count: 3, cls: 'plugin-data', reason: 'registry file in the plugin data folder' },
	'src/services/vector/indexFiles.ts': { count: 6, cls: 'plugin-data', reason: 'index files in the plugin data folder' },
	'src/services/visualEmbedding/visualIndexRepository.ts': { count: 5, cls: 'plugin-data', reason: 'visual index in the plugin data folder' },
	'src/ui/settings/ConfigurationSettingsSection.ts': { count: 1, cls: 'plugin-data', reason: 'config file maintenance under the plugin config folder' },

	// ── Attachment helper (guarded in this plan's Phase 2) ──────────────────────────────────
	'src/ui/modals/EmbedScanResultsModal.ts': { count: 1, cls: 'guarded', reason: 'trash goes through attachmentEligibility and assertWritable' },
};

/**
 * Node `fs` writes, which the Obsidian-API scan above cannot see. Every file that obtains Node `fs` (desktopRequire('fs'), getFs(),
 * the offload's NodeDeps, an fs import) is scanned for write method names, wherever they are called (fs, fs.promises, a file handle,
 * a destructured alias), and for open() with a writing flag. Such writes never touch the vault's notes:
 *   outside-vault  writes only to a place outside the vault (a folder the person chose, the OS temp folder, a save dialog's path).
 *   not-executed   the matches are inside another program's source text that the file only carries as a string.
 */
type FsClass = 'outside-vault' | 'not-executed';
const FS_MANIFEST: Record<string, { count: number; cls: FsClass; reason: string }> = {
	'src/services/aiWorkspaces/liveFileWriter.ts': { count: 5, cls: 'outside-vault', reason: 'the live pack file in the person-chosen Drive for desktop folder, checked to lie outside the vault, written in place through one verified handle, only over its own marked file' },
	'src/services/offload/localMount.ts': { count: 3, cls: 'outside-vault', reason: 'the offload copy into the Drive for desktop mount (checked not to overlap the vault), exclusive create, the write through that handle, and removal of only its own partial copy while it holds what was written' },
	'src/services/audioCompressionService.ts': { count: 12, cls: 'outside-vault', reason: 'FFmpeg input and output files in the OS temp folder, removed after use' },
	'src/services/audioSplitService.ts': { count: 8, cls: 'outside-vault', reason: 'long-recording split: probe, re-encode and part files in a private OS temp folder, removed after use' },
	'src/commands/flashcardCommands.ts': { count: 2, cls: 'outside-vault', reason: 'flashcard CSV to the path the person chose in the save dialog, or the Downloads folder' },
	'src/ui/utils/saveWordFile.ts': { count: 1, cls: 'outside-vault', reason: 'Word export to the path the person chose in the save dialog; a choice inside the vault passes assertWritableActive first' },
	'src/services/agentConnectors/connectorServerSource.ts': { count: 8, cls: 'not-executed', reason: 'the connector server source carried as text and written out by the export; the plugin never runs these calls (the server it becomes writes only new files in the save folder, in its one marked region)' },
};

const FS_SOURCE = /desktopRequire\s*(?:<[^>]*>)?\s*\(\s*['"](?:node:)?fs['"]|\bgetFs\(\)|\b(?:NodeDeps|LiveDeps)\b|import\(\s*['"](?:node:)?fs['"]\s*\)|from\s+['"](?:node:)?fs(?:\/promises)?['"]|require\(\s*['"](?:node:)?fs['"]\s*\)/;
const NODE_FS_WRITE = /(?<![\w$])(?:writeFile|appendFile|truncate|ftruncate|rename|unlink|copyFile|createWriteStream|mkdir|rm|rmdir|write|sync|fsync)(?:Sync)?\(|(?<![\w$])open(?:Sync)?\([^)]*['"](?:[wa]x?\+?|as\+?|r\+|rs\+)['"]/g;

/** Node fs write sites in a source string, or 0 when the file never obtains Node fs. Comment and import lines do not count. */
function countFsWrites(text: string): number {
	if (!FS_SOURCE.test(text)) return 0;
	let n = 0;
	for (const line of text.split(/\r?\n/)) {
		if (isCommentOrImportLine(line)) continue;
		n += (line.match(NODE_FS_WRITE) ?? []).length;
	}
	return n;
}

const isCommentOrImportLine = (line: string): boolean => /^\s*(\/\/|\*|\/\*|import\s)/.test(line);

const WRITE_API = new RegExp(
	[
		String.raw`\b(?:vault|Vault)\.(?:modify|create|createBinary|modifyBinary|process|append|appendBinary|rename|delete|trash|createFolder|copy)\(`,
		String.raw`\bfileManager\.(?:trashFile|renameFile|processFrontMatter)\(`,
		String.raw`\badapter\.(?:write|writeBinary|append|remove|rename|rmdir|mkdir|copy|trashLocal|trashSystem)\(`,
		String.raw`\beditor\.(?:setValue|replaceRange|replaceSelection|setLine)\(`,
	].join('|'),
	'g',
);
const GUARD = /assertWritable\w*\(|guardActiveNote\(|applyNoteEdit\(|writeNote\(|referrersProtectedActive\(/;
/** How many lines above a write site a guard call may sit and still count as guarding it. */
const GUARD_WINDOW = 40;

function walk(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) walk(full, out);
		else if (name.endsWith('.ts')) out.push(full);
	}
	return out;
}

/** Count write-API sites in a source string and whether it contains a guard (used by the negative controls). */
function analyseSource(text: string): { count: number; guarded: boolean } {
	return { count: (text.match(WRITE_API) ?? []).length, guarded: GUARD.test(text) };
}

const isCommentOrImport = (line: string): boolean => /^\s*(\/\/|\*|\/\*|import\s)/.test(line);

/**
 * Line numbers of write sites that have no guard CALL within `GUARD_WINDOW` lines above them.
 * Comments and import lines neither count as sites nor as guards, so an unused import or a comment
 * naming a guard proves nothing.
 */
export function unguardedSites(text: string): number[] {
	const lines = text.split(/\r?\n/);
	const bad: number[] = [];
	lines.forEach((line, i) => {
		if (isCommentOrImport(line) || !new RegExp(WRITE_API.source).test(line)) return;
		const from = Math.max(0, i - GUARD_WINDOW);
		const guarded = lines.slice(from, i + 1).some((l) => !isCommentOrImport(l) && GUARD.test(l));
		if (!guarded) bad.push(i + 1);
	});
	return bad;
}

function scanUnguarded(): Map<string, number[]> {
	const root = join(__dirname, '..');
	const result = new Map<string, number[]>();
	for (const file of walk(join(root, 'src'))) {
		result.set(relative(root, file).replaceAll('\\', '/'), unguardedSites(readFileSync(file, 'utf8')));
	}
	return result;
}

function scan(): Map<string, { count: number; guarded: boolean }> {
	const root = join(__dirname, '..');
	const result = new Map<string, { count: number; guarded: boolean }>();
	for (const file of walk(join(root, 'src'))) {
		const text = readFileSync(file, 'utf8');
		const count = (text.match(WRITE_API) ?? []).length;
		if (count > 0) result.set(relative(root, file).replaceAll('\\', '/'), { count, guarded: GUARD.test(text) });
	}
	return result;
}

describe('write-site scanner (negative controls)', () => {
	it('finds each family of write API and counts every site', () => {
		const text = [
			'await app.vault.modify(f, s);',
			'await this.app.fileManager.trashFile(f);',
			'await plugin.app.fileManager.processFrontMatter(f, fn);',
			'await app.vault.adapter.write(p, s);',
			'editor.replaceSelection(x);',
		].join('\n');
		expect(analyseSource(text).count).toBe(5);
	});

	it('does not count look-alikes such as Map.delete or a bare modify call', () => {
		expect(analyseSource('cache.delete(k); set.create(x); modify(file);').count).toBe(0);
	});

	it('requires a guard CALL near each site: a comment, an import or a far-away guard does not count', () => {
		const guarded = 'assertWritable(s, "modify", p);\nawait vault.modify(f, x);';
		expect(unguardedSites(guarded)).toEqual([]);
		expect(unguardedSites('import { assertWritable } from "x";\nawait vault.modify(f, x);')).toEqual([2]);
		expect(unguardedSites('// assertWritable(p)\nawait vault.modify(f, x);')).toEqual([2]);
		const far = 'assertWritable(s, "modify", p);\n' + '\n'.repeat(60) + 'await vault.modify(f, x);';
		expect(unguardedSites(far)).toEqual([62]);
		expect(unguardedSites('// await vault.modify(f, x);')).toEqual([]);
	});

	it('removing one guard while another remains in the file is caught', () => {
		const text = 'assertWritable(a);\nvault.modify(a, x);\n' + '\n'.repeat(60) + 'vault.modify(b, y);';
		expect(unguardedSites(text)).toEqual([63]);
	});

	it('recognises a guard and a missing guard', () => {
		expect(analyseSource('assertWritable(s, "modify", p); vault.modify(f, x);')).toEqual({ count: 1, guarded: true });
		expect(analyseSource('vault.modify(f, x);')).toEqual({ count: 1, guarded: false });
	});
});

describe('protected folders: write-site classification', () => {
	const found = scan();

	it('has no unclassified write site', () => {
		const missing = [...found.keys()].filter((f) => !(f in MANIFEST));
		expect(missing, `classify these files in tests/protectedWriteSites.test.ts: ${missing.join(', ')}`).toEqual([]);
	});

	it('has no stale manifest entry', () => {
		const stale = Object.keys(MANIFEST).filter((f) => !found.has(f));
		expect(stale).toEqual([]);
	});

	it('matches the recorded site count for every file (a new site in a known file must be classified)', () => {
		const drift = Object.entries(MANIFEST)
			.filter(([f, e]) => found.get(f) && found.get(f)!.count !== e.count)
			.map(([f, e]) => `${f}: manifest ${e.count}, source ${found.get(f)!.count}`);
		expect(drift).toEqual([]);
	});

	it('requires every guarded file to call a guard', () => {
		const unguarded = Object.entries(MANIFEST)
			.filter(([f, e]) => e.cls === 'guarded' && found.get(f) && !found.get(f)!.guarded)
			.map(([f]) => f);
		expect(unguarded).toEqual([]);
	});

	it('has a guard call above every write site of a guarded file, except the declared exempt ones', () => {
		const unguarded = scanUnguarded();
		const wrong: string[] = [];
		for (const [file, entry] of Object.entries(MANIFEST)) {
			if (entry.cls !== 'guarded') continue;
			const bad = unguarded.get(file) ?? [];
			if (bad.length !== (entry.exempt ?? 0)) wrong.push(`${file}: ${bad.length} unguarded site(s) at lines ${bad.join(', ')}, manifest exempts ${entry.exempt ?? 0}`);
		}
		expect(wrong).toEqual([]);
	});

	it('gives every entry a reason', () => {
		for (const [file, entry] of Object.entries(MANIFEST)) {
			expect(entry.reason.length, file).toBeGreaterThan(10);
		}
	});
});

describe('Node fs write scanner (controls)', () => {
	const withFs = (body: string) => `const fs = desktopRequire<typeof import('fs')>('fs');\n${body}`;
	it('counts writes on fs, fs.promises, a handle and a destructured alias', () => {
		expect(countFsWrites(withFs('await fs.promises.writeFile(p, s);'))).toBe(1);
		expect(countFsWrites(withFs('await handle.truncate(0);\nawait handle.write(b, 0, 1, 0);'))).toBe(2);
		expect(countFsWrites(withFs('const { writeFile } = fs.promises;\nawait writeFile(p, s);'))).toBe(1);
		expect(countFsWrites(withFs("const h = await fs.promises.open(p, 'r+');"))).toBe(1);
		expect(countFsWrites("import * as fs from 'node:fs';\nfs.unlinkSync(p);")).toBe(1);
	});
	it('counts every writing open flag and no reading one', () => {
		for (const flag of ['w', 'wx', 'w+', 'wx+', 'a', 'ax', 'a+', 'ax+', 'as', 'as+', 'r+', 'rs+']) {
			expect(countFsWrites(`import { open } from 'node:fs/promises';\nawait open(p, '${flag}');`), flag).toBe(1);
		}
		for (const flag of ['r', 'rs']) expect(countFsWrites(`import { open } from 'node:fs/promises';\nawait open(p, '${flag}');`), flag).toBe(0);
	});
	it('does not count reads, comments, or a file that never obtains fs', () => {
		expect(countFsWrites(withFs("const h = await fs.promises.open(p, 'r');\nawait fs.promises.readFile(p);"))).toBe(0);
		expect(countFsWrites(withFs('// await fs.promises.writeFile(p, s);'))).toBe(0);
		expect(countFsWrites('stream.write(x); buffer.write(y);')).toBe(0);
	});
});

describe('Node fs writes: outside-vault classification', () => {
	const root = join(__dirname, '..');
	const found = new Map<string, number>();
	for (const file of walk(join(root, 'src'))) {
		const n = countFsWrites(readFileSync(file, 'utf8'));
		if (n > 0) found.set(relative(root, file).replaceAll('\\', '/'), n);
	}

	it('has no unclassified Node fs write site, and no stale or drifted entry', () => {
		const missing = [...found.keys()].filter((f) => !(f in FS_MANIFEST));
		expect(missing, `classify these files in FS_MANIFEST: ${missing.join(', ')}`).toEqual([]);
		expect(Object.keys(FS_MANIFEST).filter((f) => !found.has(f))).toEqual([]);
		const drift = Object.entries(FS_MANIFEST).filter(([f, e]) => found.get(f) !== e.count).map(([f, e]) => `${f}: manifest ${e.count}, source ${found.get(f)}`);
		expect(drift).toEqual([]);
	});

	it('gives every entry a reason', () => {
		for (const [file, entry] of Object.entries(FS_MANIFEST)) expect(entry.reason.length, file).toBeGreaterThan(10);
	});
});
