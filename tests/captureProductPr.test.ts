/**
 * Capture inbox product changes: attached audio is always transcribed (the caption stays), a plain note needs no
 * Accept before Create note (and is not written to), and the originals can be moved to the archive afterwards.
 */
import { describe, it, expect } from 'vitest';
import { planSources, type TextFirstInput } from '../src/services/captureInbox/textFirst';
import { createOrganisedNote, setCaptureProcessed, type JournalAccess, type WriterDeps, type WriterPort } from '../src/services/captureInbox/captureWriter';
import { archiveOriginals, type ArchiveDeps, type ArchivePort } from '../src/services/captureInbox/captureArchive';
import { getEntry, isPlainCapture, pruneFinished, rekey, upsertEntry, KEEP_FINISHED, KEEP_UNMARKED } from '../src/services/captureInbox/captureJournal';
import { buildQueue } from '../src/services/captureInbox/captureQueueModel';
import { computeFingerprint } from '../src/services/captureInbox/enrichmentBlock';
import { ok, err, type Result } from '../src/core/result';
import { DEFAULT_SETTINGS, getCaptureArchiveFullPath, getPluginManagedFolders, migrateOldSettings, OUTPUT_ROOT_SETTING_KEYS } from '../src/core/settings';
import { emptyJournal, type CaptureConfig, type CaptureEntry, type CaptureJournal } from '../src/services/captureInbox/captureTypes';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';

const config: CaptureConfig = {
  inboxFolders: ['Inbox'], destinationRoot: 'Areas', since: 0, onOpen: false, onOpenMaxPerRun: 3, maxPerRun: 10,
  maxAttachmentBytes: 10 * 1024 * 1024, minWords: 3, digitiseImages: false, maxImagesPerCapture: 3, maxTextChars: 12000,
  stabilityMs: 8000, requireMarker: false,
};
const policy: SweepPolicy = { excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: ['acme'], protectedFolders: ['Protected'], maxNoteChars: 20000 };

describe('attached audio is always transcribed', () => {
  const base: TextFirstInput = { body: '', fileName: 'Voice.md', audioCount: 1, imageCount: 0, unsupportedCount: 0, minWords: 3, digitiseImagesWithText: false, digitisationEnabled: true, maxImages: 3 };

  it('a caption does not stop the transcription, and stays as the note text', () => {
    const p = planSources({ ...base, body: 'Voice note from the train. Needs transcribing.\n![[a.m4a]]' });
    expect(p).toMatchObject({ source: 'mixed', transcribeAudio: true, useNoteText: true });
  });

  it('images keep the text-first rule: not read when the note has words and the setting is off', () => {
    const p = planSources({ ...base, body: 'Words of my own here', imageCount: 1 });
    expect(p).toMatchObject({ transcribeAudio: true, digitiseImages: 0 });
  });
});

// ── Plain notes ───────────────────────────────────────────────────────────────

class Vault implements WriterPort, ArchivePort {
  files = new Map<string, string>();
  folders = new Set<string>(['Areas', 'Areas/Home', 'Inbox']);
  links = new Map<string, string[]>();
  writes: string[] = [];
  moves: Array<[string, string]> = [];
  failMoveOf: string | null = null;
  indexed = true;
  blockedPaths = new Set<string>();
  async readNote(p: string) { return this.files.get(p) ?? null; }
  async editNote(p: string, _b: string, recompute: (c: string) => Result<{ content: string }>) {
    const r = recompute(this.files.get(p) ?? '');
    if (!r.ok) return err<void>(r.error);
    this.files.set(p, r.value.content);
    this.writes.push(p);
    return ok(undefined);
  }
  async createNote(p: string, content: string) {
    if (this.files.has(p)) return err<string>('capture-write-failed');
    this.files.set(p, content);
    this.writes.push(p);
    return ok(p);
  }
  pathExists(p: string) { return this.files.has(p) || this.folders.has(p); }
  exists(p: string) { return this.pathExists(p); }
  folderExists(p: string) { return this.folders.has(p); }
  async fileSize(p: string) { return this.files.get(p)?.length ?? null; }
  async fileDigest(p: string) { return this.files.has(p) ? `d:${this.files.get(p)}` : null; }
  findNoteByFrontmatter(key: string, value: string) {
    for (const [path, text] of this.files) if (text.includes(`${key}: ${JSON.stringify(value)}`)) return path;
    return null;
  }
  async digestOf(p: string) { return this.files.has(p) ? `d:${this.files.get(p)}` : null; }
  findOrganisedNote(uid: string) { return this.findNoteByFrontmatter('capture-from', uid); }
  async ensureFolder(p: string) { this.folders.add(p); return ok(undefined); }
  async move(from: string, to: string) {
    if (this.failMoveOf === from) return err<void>('boom');
    const text = this.files.get(from);
    if (text === undefined || this.files.has(to)) return err<void>('bad-move');
    this.files.delete(from);
    this.files.set(to, text);
    // Obsidian updates the links: the index then names the new path, both as a target and as a referrer.
    this.links = new Map([...this.links].map(([k, v]) => [k === from ? to : k, v.map((p) => (p === from ? to : p))]));
    this.moves.push([from, to]);
    return ok(undefined);
  }
  async referrersOf(p: string) { return this.links.get(p) ?? []; }
  blocked(p: string) { return this.blockedPaths.has(p); }
  async waitUntilIndexed() { return this.indexed; }
}

function setup(protectedFolders: string[] = []) {
  const vault = new Vault();
  let journal: CaptureJournal = emptyJournal();
  const access: JournalAccess = { get: () => journal, mutate: async (fn) => ok((journal = fn(journal))) };
  const writer: WriterDeps = {
    port: vault, journal: access, config: () => config, policy: () => policy, isSwept: async () => false,
    protectedFolders: () => protectedFolders, outputRoots: () => ['AI-Organiser'], now: () => 1234,
  };
  const archive: ArchiveDeps = { port: vault, journal: access, config: () => config, archiveFolder: () => 'AI-Organiser/Capture Archive', protectedFolders: () => protectedFolders, now: () => 5678 };
  return { vault, writer, archive, access, get journal() { return journal; }, set(j: CaptureJournal) { journal = j; } };
}
type Setup = ReturnType<typeof setup>;

const PLAIN = 'Inbox/Idea.md';
const PLAIN_TEXT = '- keep this exactly\r\n  as typed\r\n';

async function seedPlain(s: Setup, over: Partial<CaptureEntry> = {}) {
  s.vault.files.set(PLAIN, PLAIN_TEXT);
  const entry: CaptureEntry = {
    id: PLAIN, uid: 'uid-plain', state: 'awaiting_review', fingerprint: await computeFingerprint(PLAIN_TEXT, []), processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1,
    hasNote: true, source: 'note-text', text: '', noteText: PLAIN_TEXT, attachments: [], proposal: { title: 'Idea one', tags: ['home'], folder: 'Areas/Home' }, ...over,
  };
  s.set(upsertEntry(s.journal, entry));
  return entry;
}

describe('a plain note needs no Accept', () => {
  it('Create note works from review and writes nothing into the original', async () => {
    const s = setup();
    await seedPlain(s);
    const r = await createOrganisedNote(s.writer, PLAIN);
    expect(r).toEqual(ok('Areas/Home/Idea one.md'));
    expect(s.vault.files.get(PLAIN)).toBe(PLAIN_TEXT);
    expect(s.vault.writes).toEqual(['Areas/Home/Idea one.md']);
    expect(s.vault.files.get('Areas/Home/Idea one.md')).toContain('- keep this exactly\r\n  as typed');
    expect(getEntry(s.journal, PLAIN)).toMatchObject({ state: 'organised', unwritten: true });
    expect(s.journal.counters.acceptedUnchanged).toBe(1);
  });

  it('refuses when the note changed since it was read', async () => {
    const s = setup();
    await seedPlain(s);
    s.vault.files.set(PLAIN, `${PLAIN_TEXT}more\r\n`);
    expect(await createOrganisedNote(s.writer, PLAIN)).toEqual(err('capture-changed'));
    expect(s.vault.writes).toEqual([]);
  });

  it('a capture with audio or machine text still needs Accept', async () => {
    const s = setup();
    const audio = await seedPlain(s, { attachments: [{ path: 'Inbox/a.m4a', size: 3, kind: 'audio' }], source: 'mixed', text: 'spoken' });
    expect(isPlainCapture(audio)).toBe(false);
    expect(await createOrganisedNote(s.writer, PLAIN)).toEqual(err('capture-changed'));
    expect(isPlainCapture({ ...audio, attachments: [{ path: 'Inbox/a.png', size: 3, kind: 'image' }], source: 'note-text', text: '' })).toBe(false);
    expect(isPlainCapture({ ...audio, attachments: [], source: 'note-text', text: '', hasNote: false })).toBe(false);
  });

  it('two clicks create one note', async () => {
    const s = setup();
    await seedPlain(s);
    const results = await Promise.all([createOrganisedNote(s.writer, PLAIN), createOrganisedNote(s.writer, PLAIN)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(s.vault.writes).toHaveLength(1);
  });

  it('clearing it from the queue writes nothing', async () => {
    const s = setup();
    await seedPlain(s);
    await createOrganisedNote(s.writer, PLAIN);
    expect(buildQueue(s.journal, 2000).map((r) => r.id)).toEqual([PLAIN]);
    expect((await setCaptureProcessed(s.writer, PLAIN, true)).ok).toBe(true);
    expect(s.vault.files.get(PLAIN)).toBe(PLAIN_TEXT);
    expect(buildQueue(s.journal, 2000)).toEqual([]);
    expect((await setCaptureProcessed(s.writer, PLAIN, false)).ok).toBe(true);
    expect(buildQueue(s.journal, 2000)).toHaveLength(1);
  });
});

// ── Archive ───────────────────────────────────────────────────────────────────

const AUDIO = 'Inbox/Memo.m4a';
const COMPANION = 'Inbox/Memo (capture).md';
const NEW_NOTE = 'Areas/Home/Call plumber.md';
const ARCHIVE = 'AI-Organiser/Capture Archive';

/** A bare voice memo after Accept and Create note. */
async function seedOrganised(s: Setup, over: Partial<CaptureEntry> = {}) {
  s.vault.files.set(AUDIO, 'audio');
  s.vault.files.set(COMPANION, '![[Inbox/Memo.m4a]]');
  s.vault.files.set(NEW_NOTE, '---\ncapture-from: "uid-memo"\n---\nSource: [[Inbox/Memo (capture).md]]');
  s.vault.links.set(AUDIO, [COMPANION]);
  s.vault.links.set(COMPANION, [NEW_NOTE]);
  const entry: CaptureEntry = {
    id: COMPANION, uid: 'uid-memo', companionPath: COMPANION, state: 'organised', fingerprint: 'f', processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1,
    hasNote: false, source: 'transcript', text: 'call the plumber', attachments: [{ path: AUDIO, size: 5, kind: 'audio' }],
    organise: { targetPath: NEW_NOTE, createdPath: NEW_NOTE }, ...over,
  };
  s.set(upsertEntry(s.journal, entry));
  return entry;
}

describe('move originals to the archive', () => {
  it('moves the audio, then the companion, and nothing is left in the inbox', async () => {
    const s = setup();
    await seedOrganised(s);
    const r = await archiveOriginals(s.archive, COMPANION);
    expect(r).toEqual(ok({ id: `${ARCHIVE}/Memo (capture).md`, moved: [`${ARCHIVE}/Memo.m4a`, `${ARCHIVE}/Memo (capture).md`], kept: [] }));
    expect([...s.vault.files.keys()].filter((p) => p.startsWith('Inbox/'))).toEqual([]);
    expect(s.vault.moves.map((m) => m[0])).toEqual([AUDIO, COMPANION]);
    expect(s.vault.writes).toEqual([]);
    const entry = getEntry(s.journal, `${ARCHIVE}/Memo (capture).md`)!;
    expect(entry).toMatchObject({ state: 'organised', archivedAt: 5678, companionPath: `${ARCHIVE}/Memo (capture).md` });
    expect(entry.attachments![0].path).toBe(`${ARCHIVE}/Memo.m4a`);
    expect(buildQueue(s.journal, 9000, { includeProcessed: true })).toEqual([]);
  });

  it('moves a plain original, never overwriting a file already in the archive', async () => {
    const s = setup();
    await seedPlain(s);
    const created = await createOrganisedNote(s.writer, PLAIN);
    expect(created.ok).toBe(true);
    s.vault.files.set(`${ARCHIVE}/Idea.md`, 'older');
    const r = await archiveOriginals(s.archive, PLAIN);
    expect(r).toMatchObject(ok({ moved: [`${ARCHIVE}/Idea_2.md`] }));
    expect(s.vault.files.get(`${ARCHIVE}/Idea.md`)).toBe('older');
    expect(s.vault.files.get(`${ARCHIVE}/Idea_2.md`)).toBe(PLAIN_TEXT);
  });

  it('finds the new note again after the user renamed it', async () => {
    const s = setup();
    await seedOrganised(s);
    s.vault.files.delete(NEW_NOTE);
    s.vault.files.set('Areas/Home/Renamed.md', '---\ncapture-from: "uid-memo"\n---\n');
    s.vault.links.set(COMPANION, ['Areas/Home/Renamed.md']);
    s.vault.links.set(AUDIO, [COMPANION]);
    expect((await archiveOriginals(s.archive, COMPANION)).ok).toBe(true);
  });

  it('running it twice moves once', async () => {
    const s = setup();
    await seedOrganised(s);
    const first = await archiveOriginals(s.archive, COMPANION);
    const again = await archiveOriginals(s.archive, first.ok ? first.value.id : '');
    expect(again.ok).toBe(true);
    expect(s.vault.moves).toHaveLength(2);
  });

  it('resumes after a failed move', async () => {
    const s = setup();
    await seedOrganised(s);
    s.vault.failMoveOf = COMPANION;
    expect(await archiveOriginals(s.archive, COMPANION)).toEqual(err('capture-archive-failed'));
    expect(getEntry(s.journal, COMPANION)!.archivedAt).toBeUndefined();
    expect(buildQueue(s.journal, 9000)).toHaveLength(1);
    s.vault.failMoveOf = null;
    expect((await archiveOriginals(s.archive, COMPANION)).ok).toBe(true);
    expect(s.vault.moves.map((m) => m[0])).toEqual([AUDIO, COMPANION]);
    expect([...s.vault.files.keys()].filter((p) => p.startsWith(`${ARCHIVE}/`))).toHaveLength(2);
  });

  it('finishes a move that landed before the journal heard of it (a crash)', async () => {
    const s = setup();
    await seedOrganised(s);
    const to = `${ARCHIVE}/Memo (capture).md`;
    s.set(upsertEntry(s.journal, { ...getEntry(s.journal, COMPANION)!, archive: { moves: [{ from: COMPANION, to, digest: (await s.vault.digestOf(COMPANION))! }] } }));
    await s.vault.move(COMPANION, to);
    s.vault.moves = [];
    const r = await archiveOriginals(s.archive, COMPANION);
    expect(r).toMatchObject(ok({ id: to }));
    expect(getEntry(s.journal, to)!.archivedAt).toBe(5678);
    expect(getEntry(s.journal, COMPANION)).toBeUndefined();
    expect(s.vault.moves).toEqual([[AUDIO, `${ARCHIVE}/Memo.m4a`]]);
  });

  it('works when the rename listener re-keyed the entry first', async () => {
    const s = setup();
    await seedOrganised(s);
    const base = s.vault.move.bind(s.vault);
    s.vault.move = async (from: string, to: string) => {
      const r = await base(from, to);
      s.set(rekey(s.journal, from, to));
      return r;
    };
    expect((await archiveOriginals(s.archive, COMPANION)).ok).toBe(true);
    expect(getEntry(s.journal, `${ARCHIVE}/Memo (capture).md`)!.archivedAt).toBe(5678);
  });

  it('keeps audio that another note also links, and audio that is not in the inbox', async () => {
    const s = setup();
    await seedOrganised(s);
    s.vault.links.set(AUDIO, [COMPANION, 'Areas/Other.md']);
    const r = await archiveOriginals(s.archive, COMPANION);
    expect(r).toMatchObject(ok({ moved: [`${ARCHIVE}/Memo (capture).md`], kept: [AUDIO] }));
    expect(s.vault.files.has(AUDIO)).toBe(true);

    const t = setup();
    await seedOrganised(t, { attachments: [{ path: 'Files/Memo.m4a', size: 5, kind: 'audio' }] });
    t.vault.files.set('Files/Memo.m4a', 'audio');
    await archiveOriginals(t.archive, COMPANION);
    expect(t.vault.files.has('Files/Memo.m4a')).toBe(true);
  });

  it('moves nothing when the note or a note that links it is protected', async () => {
    const s = setup(['Locked']);
    await seedOrganised(s);
    s.vault.links.set(COMPANION, [NEW_NOTE, 'Locked/index.md']);
    expect(await archiveOriginals(s.archive, COMPANION)).toEqual(err('capture-archive-refused'));
    expect(s.vault.moves).toEqual([]);

    const t = setup(['AI-Organiser/Capture Archive']);
    await seedOrganised(t);
    expect(await archiveOriginals(t.archive, COMPANION)).toEqual(err('capture-archive-refused'));
    expect(t.vault.moves).toEqual([]);
  });

  it('refuses an archive folder inside the inbox, a missing new note, an unread link index, and a capture not yet organised', async () => {
    const s = setup();
    await seedOrganised(s);
    expect(await archiveOriginals({ ...s.archive, archiveFolder: () => 'Inbox/Done' }, COMPANION)).toEqual(err('capture-archive-refused'));
    s.vault.indexed = false;
    expect(await archiveOriginals(s.archive, COMPANION)).toEqual(err('capture-archive-not-ready'));
    s.vault.indexed = true;
    s.vault.files.delete(NEW_NOTE);
    expect(await archiveOriginals(s.archive, COMPANION)).toEqual(err('capture-changed'));
    const t = setup();
    await seedOrganised(t, { state: 'accepted', organise: undefined });
    expect(await archiveOriginals(t.archive, COMPANION)).toEqual(err('capture-changed'));
    expect([...s.vault.moves, ...t.vault.moves]).toEqual([]);
  });

  it('Create note without archiving leaves the inbox exactly as before', async () => {
    const s = setup();
    await seedOrganised(s, { state: 'accepted', organise: undefined, proposal: { title: 'Call plumber', tags: [], folder: 'Areas/Home' } });
    s.vault.files.delete(NEW_NOTE);
    s.vault.files.set(COMPANION, '![[Inbox/Memo.m4a]]');
    const before = new Map(s.vault.files);
    await createOrganisedNote(s.writer, COMPANION);
    expect(s.vault.files.get(NEW_NOTE)).toBe('---\ncapture-from: "uid-memo"\n---\n\ncall the plumber\n\nSource: [[Inbox/Memo (capture).md]]\n');
    for (const [path, text] of before) expect(s.vault.files.get(path)).toBe(text);
    expect(s.vault.moves).toEqual([]);
    expect(getEntry(s.journal, COMPANION)!.archive).toBeUndefined();
    expect(getEntry(s.journal, COMPANION)!.unwritten).toBeUndefined();
  });

  it('an archived capture does not use up the space kept for unmarked ones', () => {
    let j = emptyJournal();
    const total = KEEP_FINISHED + KEEP_UNMARKED + 5;
    for (let i = 0; i < total; i++) j = upsertEntry(j, { id: `A/${i}.md`, state: 'organised', fingerprint: 'f', processingVersion: 1, attempts: 0, createdAt: i, updatedAt: i, archivedAt: i });
    expect(Object.keys(pruneFinished(j, 1000).entries)).toHaveLength(KEEP_FINISHED);
  });
});

describe('the archive folder setting', () => {
  it('defaults to a folder under the output root', () => {
    const s = structuredClone(DEFAULT_SETTINGS);
    expect(s.captureArchiveFolder).toBe('Capture Archive');
    expect(getCaptureArchiveFullPath(s)).toBe(`${s.pluginFolder}/Capture Archive`);
    expect(getCaptureArchiveFullPath({ ...s, outputRootFolder: 'Out' })).toBe('Out/Capture Archive');
    expect(OUTPUT_ROOT_SETTING_KEYS).toContain('captureArchiveFolder');
    expect((migrateOldSettings({ captureArchiveFolder: 7 }) as unknown as Record<string, unknown>).captureArchiveFolder).toBe('Capture Archive');
  });

  it('is a plugin-managed folder only while the capture inbox is on', () => {
    const s = { ...structuredClone(DEFAULT_SETTINGS), outputRootFolder: 'Out' };
    expect(getPluginManagedFolders({ ...s, featureFlags: {} })).not.toContain('Out/Capture Archive');
    expect(getPluginManagedFolders({ ...s, featureFlags: { 'capture-inbox': true } })).toContain('Out/Capture Archive');
  });
});
