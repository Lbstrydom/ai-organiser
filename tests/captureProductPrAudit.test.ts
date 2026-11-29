/**
 * Regressions found by the code audit of the capture product change: unsaved journal writes, task dedup and region
 * parsing, short captions, a missing original, non-media attachments and an unreadable pending-task check.
 */
import { describe, it, expect } from 'vitest';
import { planSources, userText, type TextFirstInput } from '../src/services/captureInbox/textFirst';
import { spokenTasks, taskTexts } from '../src/services/captureInbox/spokenTasks';
import { applyAccept, computeFingerprint, type BlockContent } from '../src/services/captureInbox/enrichmentBlock';
import { createOrganisedNote, acceptCapture, type JournalAccess, type WriterDeps, type WriterPort } from '../src/services/captureInbox/captureWriter';
import { archiveOriginals, unsweptTaskCount, type ArchiveDeps, type ArchivePort } from '../src/services/captureInbox/captureArchive';
import { getEntry, isPlainCapture, upsertEntry } from '../src/services/captureInbox/captureJournal';
import { ok, err } from '../src/core/result';
import { emptyJournal, type CaptureConfig, type CaptureEntry, type CaptureJournal } from '../src/services/captureInbox/captureTypes';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';

const config: CaptureConfig = {
  inboxFolders: ['Inbox'], destinationRoot: 'Areas', since: 0, onOpen: false, onOpenMaxPerRun: 3, maxPerRun: 10,
  maxAttachmentBytes: 10 * 1024 * 1024, minWords: 3, digitiseImages: false, maxImagesPerCapture: 3, maxTextChars: 12000,
  stabilityMs: 8000, requireMarker: false,
};
const policy: SweepPolicy = { excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: ['acme'], protectedFolders: [], maxNoteChars: 20000 };

function setup() {
  const files = new Map<string, string>();
  const state = { saveFails: (_call: number) => false, calls: 0, moves: [] as string[] };
  let journal: CaptureJournal = emptyJournal();
  // Like the real store: the in-memory journal stands, a failed save is an error only for a durable write.
  const access: JournalAccess = {
    get: () => journal,
    mutate: async (fn, opts) => { journal = fn(journal); const failed = state.saveFails(++state.calls); return failed && opts?.durable ? err('capture-journal-unsaved') : ok(journal); },
  };
  const port: WriterPort & ArchivePort = {
    readNote: async (p) => files.get(p) ?? null,
    editNote: async (p, _b, recompute) => { const r = recompute(files.get(p) ?? ''); if (!r.ok) return err(r.error); files.set(p, r.value.content); return ok(undefined); },
    createNote: async (p, c) => { files.set(p, c); return ok(p); },
    pathExists: (p) => files.has(p), exists: (p) => files.has(p), folderExists: () => true,
    fileSize: async (p) => files.get(p)?.length ?? null, fileDigest: async () => 'd',
    findNoteByFrontmatter: (k, v) => [...files].find(([, t]) => t.includes(`${k}: ${JSON.stringify(v)}`))?.[0] ?? null,
    findOrganisedNote: () => null,
    digestOf: async (p) => (files.has(p) ? `d:${files.get(p)}` : null),
    ensureFolder: async () => ok(undefined),
    move: async (from, to) => { files.set(to, files.get(from)!); files.delete(from); state.moves.push(from); return ok(undefined); },
    referrersOf: async () => [], blocked: () => false, waitUntilIndexed: async () => true,
  };
  const writer: WriterDeps = { port, journal: access, config: () => config, policy: () => policy, isSwept: async () => false, protectedFolders: () => [], outputRoots: () => [], now: () => 1 };
  const archive: ArchiveDeps = { port, journal: access, config: () => config, archiveFolder: () => 'Out/Archive', protectedFolders: () => [], now: () => 2 };
  return { files, state, writer, archive, get journal() { return journal; }, set(j: CaptureJournal) { journal = j; } };
}

const PLAIN = 'Inbox/Idea.md';
const NEW = '---\ncapture-from: "u"\n---\n';
async function seed(s: ReturnType<typeof setup>, over: Partial<CaptureEntry> = {}, text = 'An idea of mine\n') {
  s.files.set(PLAIN, text);
  s.set(upsertEntry(s.journal, {
    id: PLAIN, uid: 'u', state: 'awaiting_review', fingerprint: await computeFingerprint(text, []), processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1,
    hasNote: true, source: 'note-text', text: '', attachments: [], proposal: { title: 'Idea', tags: [], folder: 'Areas' }, ...over,
  }));
}

describe('a journal that cannot be saved is never reported as success', () => {
  it('Create note: after the create, when adopting an existing note, and on the retry', async () => {
    const s = setup();
    await seed(s);
    s.state.saveFails = (n) => n >= 2;
    expect((await createOrganisedNote(s.writer, PLAIN)).ok).toBe(false);
    expect((await createOrganisedNote(s.writer, PLAIN)).ok).toBe(false);
    s.state.saveFails = () => false;
    expect(await createOrganisedNote(s.writer, PLAIN)).toEqual(ok('Areas/Idea.md'));

    const t = setup();
    await seed(t);
    t.files.set('Areas/Idea.md', '---\ncapture-from: "u"\n---\n');
    t.state.saveFails = () => true;
    expect((await createOrganisedNote(t.writer, PLAIN)).ok).toBe(false);
  });

  it('Create note: nothing is created when the intent cannot be saved', async () => {
    const s = setup();
    await seed(s);
    s.state.saveFails = () => true;
    expect((await createOrganisedNote(s.writer, PLAIN)).ok).toBe(false);
    expect([...s.files.keys()]).toEqual([PLAIN]);
  });

  it.each([2, 3, 4, 5, 6])('archive: save number %i failing stops it, and a later run finishes', async (failing) => {
    const s = setup();
    await seed(s, { state: 'organised', organise: { targetPath: 'Areas/Idea.md', createdPath: 'Areas/Idea.md' }, attachments: [{ path: 'Inbox/a.m4a', size: 1, kind: 'audio' }] });
    s.files.set('Areas/Idea.md', NEW);
    s.files.set('Inbox/a.m4a', 'a');
    s.state.saveFails = (n) => n === failing;
    expect((await archiveOriginals(s.archive, PLAIN)).ok).toBe(false);
    s.state.saveFails = () => false;
    expect((await archiveOriginals(s.archive, getEntry(s.journal, PLAIN) ? PLAIN : 'Out/Archive/Idea.md')).ok).toBe(true);
    expect([...s.files.keys()].filter((p) => p.startsWith('Inbox/'))).toEqual([]);
    expect(s.state.moves).toEqual(['Inbox/a.m4a', PLAIN]);
  });
});

describe('the archive judges what it moves', () => {
  const organised = { state: 'organised' as const, organise: { targetPath: 'Areas/Idea.md', createdPath: 'Areas/Idea.md' } };

  it('moves nothing when the original is gone', async () => {
    const s = setup();
    await seed(s, { ...organised, attachments: [{ path: 'Inbox/a.m4a', size: 1, kind: 'audio' }] });
    s.files.set('Areas/Idea.md', NEW);
    s.files.set('Inbox/a.m4a', 'a');
    s.files.delete(PLAIN);
    expect(await archiveOriginals(s.archive, PLAIN)).toEqual(err('capture-changed'));
    expect(s.state.moves).toEqual([]);
    expect(getEntry(s.journal, PLAIN)!.archivedAt).toBeUndefined();
  });

  it('leaves anything that is not audio or an image', async () => {
    const s = setup();
    await seed(s, { ...organised, attachments: [{ path: 'Inbox/brief.pdf', size: 1, kind: 'other' as never }] });
    s.files.set('Areas/Idea.md', NEW);
    s.files.set('Inbox/brief.pdf', 'p');
    await archiveOriginals(s.archive, PLAIN);
    expect(s.state.moves).toEqual([PLAIN]);
  });

  it('never takes somebody else\'s file at the planned destination for the moved one', async () => {
    const s = setup();
    await seed(s, { ...organised, archive: { moves: [{ from: PLAIN, to: 'Out/Archive/Idea.md', digest: 'd:An idea of mine\n' }] } });
    s.files.set('Areas/Idea.md', NEW);
    s.files.delete(PLAIN);
    s.files.set('Out/Archive/Idea.md', 'unrelated');
    expect(await archiveOriginals(s.archive, PLAIN)).toEqual(err('capture-changed'));
    expect(getEntry(s.journal, PLAIN)!.archivedAt).toBeUndefined();
  });

  it('keeps media that gains another link between the plan and the move', async () => {
    const s = setup();
    await seed(s, { ...organised, attachments: [{ path: 'Inbox/a.m4a', size: 1, kind: 'audio' }] });
    s.files.set('Areas/Idea.md', NEW);
    s.files.set('Inbox/a.m4a', 'a');
    let asked = 0;
    s.archive.port.referrersOf = async (p) => (p === 'Inbox/a.m4a' && ++asked > 1 ? ['Areas/Other.md'] : []);
    expect(await archiveOriginals(s.archive, PLAIN)).toMatchObject(ok({ kept: ['Inbox/a.m4a'] }));
    expect(s.state.moves).toEqual([PLAIN]);
  });

  it('a note that cannot be checked for tasks is unknown, not zero', async () => {
    const s = setup();
    await seed(s, organised);
    const base = { sweepOn: () => true, isSwept: async () => false };
    expect((await unsweptTaskCount({ ...base, readNote: async () => null }, s.journal, PLAIN)).ok).toBe(false);
    expect((await unsweptTaskCount({ ...base, readNote: async () => { throw new Error('x'); } }, s.journal, PLAIN)).ok).toBe(false);
  });
});

describe('tasks and plugin regions are read as Markdown', () => {
  const content: BlockContent = { machineText: 'Task: call the plumber.', proposal: { title: 't', tags: [], folder: null }, source: 'mixed', tasks: ['Call the plumber'] };

  it('a task shown inside a code fence does not stop the real one', () => {
    const r = applyAccept('```\n- [ ] call the plumber\n```\n', 'u', content);
    expect(r.ok && r.value.text).toContain('capture-tasks -->\n- [ ] Call the plumber\n');
  });

  it('a ticked checkbox is never heard as an open task', () => {
    expect(spokenTasks('- [x] Task: send invoice\n1. [X] remind me to pay\n- [/] to do: half')).toEqual([]);
    expect(spokenTasks('- [ ] Task: send invoice')).toEqual(['Send invoice']);
  });

  it('never cuts a task short or drops one', () => {
    const long = `Task: ${'word '.repeat(100)}before Friday.`;
    expect(spokenTasks(long)[0].endsWith('before Friday')).toBe(true);
    expect(spokenTasks(Array.from({ length: 30 }, (_, i) => `- [ ] item ${i}`).join('\n'))).toHaveLength(30);
  });

  it('marker text that is not a block stays the user\'s text', () => {
    const fenced = '```\n<!-- aio:capture-tasks -->\nexample\n<!-- /aio:capture-tasks -->\n```';
    const inline = 'I write <!-- aio:capture --> and then <!-- /aio:capture --> in a sentence';
    expect(userText(fenced, 'n.md')).toBe(fenced);
    expect(userText(inline, 'n.md')).toBe(inline);
  });

  it('a damaged task region refuses Create note instead of dropping the tasks', async () => {
    const s = setup();
    const text = 'From the train\n![[a.m4a]]\n';
    s.files.set('Inbox/a.m4a', 'a');
    const attachments = [{ path: 'Inbox/a.m4a', size: 1, kind: 'audio' as const }];
    await seed(s, { source: 'mixed', text: 'Task: call Dana.', attachments, fingerprint: await computeFingerprint(text, [{ ...attachments[0] }]) }, text);
    expect((await acceptCapture(s.writer, PLAIN)).ok).toBe(true);
    s.files.set(PLAIN, s.files.get(PLAIN)!.replace('<!-- /aio:capture-tasks -->', ''));
    expect(await createOrganisedNote(s.writer, PLAIN)).toEqual(err('capture-marker-conflict'));
    expect(s.files.has('Areas/Idea.md')).toBe(false);
  });

  it('a long transcript is judged on its own size, not with its tasks added on top', async () => {
    const s = setup();
    const text = '![[a.m4a]]\n';
    s.files.set('Inbox/a.m4a', 'a');
    const attachments = [{ path: 'Inbox/a.m4a', size: 1, kind: 'audio' as const }];
    const long = `Task: call Dana.\n${'x'.repeat(59_970)}`;
    await seed(s, { source: 'transcript', text: long, attachments, fingerprint: await computeFingerprint(text, attachments) }, text);
    expect((await acceptCapture(s.writer, PLAIN)).ok).toBe(true);
  });
});

describe('findings of the pre-push audit', () => {
  it('an abbreviation does not cut a task short', () => {
    expect(spokenTasks('Remind me to email Dr. Smith tomorrow. Task: ask J. Doe about e.g. the roof. Task: pay.')).toEqual([
      'Email Dr. Smith tomorrow', 'Ask J. Doe about e.g. the roof', 'Pay',
    ]);
  });

  it('tasks that differ only in symbols stay two tasks', () => {
    expect(taskTexts(['Buy the C++ book', 'Buy the C# book', 'Set offset to -5', 'Set offset to 5', 'set  offset to 5.'])).toEqual([
      'Buy the C++ book', 'Buy the C# book', 'Set offset to -5', 'Set offset to 5',
    ]);
  });

  it('a task the note already lists with a tag or a link is not added again', () => {
    const content: BlockContent = { machineText: 'x', proposal: { title: 't', tags: [], folder: null }, source: 'mixed', tasks: taskTexts(['Call #support about [[Roof]] ![[a.png]]']) };
    const r = applyAccept('- [ ] Call #support about [[Roof]] ![[a.png]]\n', 'u', content);
    expect(r.ok && r.value.text).not.toContain('capture-tasks');
  });

  it('only the note that carries this capture counts as the new note', async () => {
    const s = setup();
    await seed(s, { state: 'organised', organise: { targetPath: 'Areas/Idea.md', createdPath: 'Areas/Idea.md' } });
    s.files.set('Areas/Idea.md', 'somebody else\'s note');
    expect(await archiveOriginals(s.archive, PLAIN)).toEqual(err('capture-changed'));
    expect(s.state.moves).toEqual([]);
  });

  it('a replayed Accept refuses damaged task markers', () => {
    const content: BlockContent = { machineText: 'x', proposal: { title: 't', tags: [], folder: null }, source: 'mixed', tasks: ['Pay'] };
    const first = applyAccept('a\n', 'u', content);
    expect(first.ok).toBe(true);
    if (first.ok) expect(applyAccept(first.value.text.replace('<!-- /aio:capture-tasks -->', ''), 'u', content)).toEqual(err('capture-marker-conflict'));
  });
});

describe('a note with media in a format that is not read', () => {
  it('is not treated as plain, and Accept compares the same files the scan did', async () => {
    const s = setup();
    const text = 'My words here\n![[a.caf]]\n';
    s.files.set('Inbox/a.caf', 'a');
    const unsupported = [{ path: 'Inbox/a.caf', size: 1 }];
    await seed(s, { unsupported, fingerprint: await computeFingerprint(text, unsupported) }, text);
    expect(isPlainCapture(getEntry(s.journal, PLAIN)!)).toBe(false);
    expect((await acceptCapture(s.writer, PLAIN)).ok).toBe(true);
    expect((await createOrganisedNote(s.writer, PLAIN)).ok).toBe(true);
  });
});

describe('a short caption is kept with the transcript', () => {
  const base: TextFirstInput = { body: '', fileName: 'Memo.md', audioCount: 1, imageCount: 1, unsupportedCount: 0, minWords: 3, digitiseImagesWithText: false, digitisationEnabled: true, maxImages: 3 };

  it('holds one or two words as the note text, without changing what images do', () => {
    expect(planSources({ ...base, body: 'For Dana' })).toMatchObject({ useNoteText: true, transcribeAudio: true, source: 'mixed', digitiseImages: 1 });
    expect(planSources({ ...base, body: '![[a.m4a]]' })).toMatchObject({ useNoteText: false });
    expect(planSources({ ...base, body: 'For Dana', audioCount: 0 })).toMatchObject({ useNoteText: false });
  });
});
