/**
 * Capture inbox product changes: attached audio is always transcribed (the caption stays), a plain note needs no
 * Accept before Create note (and is not written to).
 */
import { describe, it, expect } from 'vitest';
import { planSources, type TextFirstInput } from '../src/services/captureInbox/textFirst';
import { createOrganisedNote, setCaptureProcessed, type JournalAccess, type WriterDeps, type WriterPort } from '../src/services/captureInbox/captureWriter';
import { getEntry, isPlainCapture, upsertEntry } from '../src/services/captureInbox/captureJournal';
import { buildQueue } from '../src/services/captureInbox/captureQueueModel';
import { computeFingerprint } from '../src/services/captureInbox/enrichmentBlock';
import { ok, err, type Result } from '../src/core/result';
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

class Vault implements WriterPort {
  files = new Map<string, string>();
  folders = new Set<string>(['Areas', 'Areas/Home', 'Inbox']);
  writes: string[] = [];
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
}

function setup(protectedFolders: string[] = []) {
  const vault = new Vault();
  let journal: CaptureJournal = emptyJournal();
  const access: JournalAccess = { get: () => journal, mutate: async (fn) => ok((journal = fn(journal))) };
  const writer: WriterDeps = {
    port: vault, journal: access, config: () => config, policy: () => policy, isSwept: async () => false,
    protectedFolders: () => protectedFolders, outputRoots: () => ['AI-Organiser'], now: () => 1234,
  };
  return { vault, writer, access, get journal() { return journal; }, set(j: CaptureJournal) { journal = j; } };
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
    expect(buildQueue(s.journal, 2000).map((r) => r.done)).toEqual([true]);
    expect((await setCaptureProcessed(s.writer, PLAIN, false)).ok).toBe(true);
    expect(buildQueue(s.journal, 2000)).toHaveLength(1);
  });
});

