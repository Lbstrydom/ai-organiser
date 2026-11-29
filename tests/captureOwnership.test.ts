/**
 * What the plugin may call its own: a task section only when Accept wrote it, frontmatter keys only when they read
 * back, and the status line only when it is the root property and nothing else changes.
 */
import { describe, it, expect } from 'vitest';
import * as yaml from 'js-yaml';
import { applyAccept, computeFingerprint, normaliseForFingerprint, ownsTaskRegion, stripCaptureInsertions, type BlockContent } from '../src/services/captureInbox/enrichmentBlock';
import { readCaptureId, readCaptureStatus, setCaptureKeys, setCaptureStatus } from '../src/services/captureInbox/frontmatterKey';
import { acceptCapture, createOrganisedNote, type JournalAccess, type WriterDeps, type WriterPort } from '../src/services/captureInbox/captureWriter';
import { taskReach } from '../src/services/captureInbox/captureTaskReach';
import { planSources, usableText, userText } from '../src/services/captureInbox/textFirst';
import { getEntry, upsertEntry } from '../src/services/captureInbox/captureJournal';
import { ok, err } from '../src/core/result';
import { emptyJournal, type CaptureConfig, type CaptureEntry, type CaptureJournal } from '../src/services/captureInbox/captureTypes';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';

const content: BlockContent = { machineText: 'Task: pay rent.', proposal: { title: 'Memo', tags: [], folder: 'Areas/Home' }, source: 'mixed', tasks: ['Task: pay rent.'] };
const SECTION = '<!-- aio:capture-tasks -->\n- [ ] my own task\nand a line I added\n<!-- /aio:capture-tasks -->';
const HAND = `From the train\n![[Memo.m4a]]\n\n${SECTION}\n`;

describe('a task section the user left', () => {
  it('is neither duplicated, changed nor claimed by Accept', async () => {
    const r = applyAccept(HAND, 'uid', content);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.text).toContain(SECTION);
    expect(r.value.text.match(/aio:capture-tasks -->/g)).toHaveLength(2);
    expect(r.value.inserted!.tasksCreated).toBeFalsy();
    expect(normaliseForFingerprint(stripCaptureInsertions(r.value.text, r.value.inserted!))).toBe(normaliseForFingerprint(HAND));
    expect(applyAccept(r.value.text, 'uid', content)).toEqual(ok({ text: r.value.text, inserted: null }));
  });

  it('counts as the user\'s text: editing it changes the capture, and its words are words', async () => {
    const edited = HAND.replace('and a line I added', 'and another line');
    expect(await computeFingerprint(edited, [])).not.toBe(await computeFingerprint(HAND, []));
    expect(usableText(HAND, 'Memo.md')).toContain('and a line I added');
    expect(planSources({ body: SECTION, fileName: 'n.md', audioCount: 0, imageCount: 0, unsupportedCount: 0, minWords: 3, digitiseImagesWithText: false, digitisationEnabled: true, maxImages: 3 }).source).toBe('note-text');
  });

  it('stays the user\'s after a refused write left a record behind', async () => {
    const stale = { frontmatterCreated: false, tasksCreated: true };
    expect(normaliseForFingerprint(stripCaptureInsertions(HAND, stale))).toBe(normaliseForFingerprint(HAND));
  });

  it('is not taken out of the user\'s text on a record alone', () => {
    const stale = { tasksCreated: true };
    expect(userText(SECTION, 'Memo.md', stale)).toBe(SECTION);
    expect(userText(HAND, 'Memo.md', stale)).toContain(SECTION);
  });

  it('while the section Accept wrote is the plugin\'s, and strips back exactly', () => {
    const src = 'From the train\n';
    const r = applyAccept(src, 'uid', content);
    expect(r.ok && r.value.inserted!.tasksCreated).toBe(true);
    if (r.ok) expect(normaliseForFingerprint(stripCaptureInsertions(r.value.text, r.value.inserted!))).toBe(normaliseForFingerprint(src));
  });
});

const config: CaptureConfig = {
  inboxFolders: ['Inbox'], destinationRoot: 'Areas', since: 0, onOpen: false, onOpenMaxPerRun: 3, maxPerRun: 10,
  maxAttachmentBytes: 1000, minWords: 3, digitiseImages: false, maxImagesPerCapture: 3, maxTextChars: 12000, stabilityMs: 8000, requireMarker: false,
};
const policy: SweepPolicy = { excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: ['acme'], protectedFolders: [], maxNoteChars: 20000 };
const ID = 'Inbox/Memo.md';

async function seeded(text: string, over: Partial<CaptureEntry> = {}) {
  const files = new Map<string, string>([[ID, text], ['Inbox/Memo.m4a', 'a']]);
  let journal: CaptureJournal = emptyJournal();
  const access: JournalAccess = { get: () => journal, mutate: async (fn) => ok((journal = fn(journal))) };
  const port: WriterPort = {
    readNote: async (p) => files.get(p) ?? null,
    editNote: async (p, _b, recompute) => { const r = recompute(files.get(p) ?? ''); if (!r.ok) return err(r.error); files.set(p, r.value.content); return ok(undefined); },
    createNote: async (p, c) => { files.set(p, c); return ok(p); },
    pathExists: (p) => files.has(p), folderExists: () => true, fileSize: async (p) => files.get(p)?.length ?? null, fileDigest: async () => 'd', findNoteByFrontmatter: () => null,
  };
  const deps: WriterDeps = { port, journal: access, config: () => config, policy: () => policy, isSwept: async () => false, protectedFolders: () => [], outputRoots: () => [], now: () => 1 };
  const attachments = over.attachments ?? [{ path: 'Inbox/Memo.m4a', size: 1, kind: 'audio' as const }];
  journal = upsertEntry(journal, {
    id: ID, uid: 'uid', state: 'awaiting_review', fingerprint: await computeFingerprint(text, attachments), processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1,
    hasNote: true, source: 'mixed', text: 'Task: pay rent.', attachments, proposal: { title: 'Memo', tags: [], folder: 'Areas/Home' }, ...over,
  });
  return { files, deps, entry: () => getEntry(journal, ID)! };
}

describe('through Accept and Create note with a section already there', () => {
  it('writes the block only, and the new note carries the section as the user wrote it', async () => {
    const s = await seeded(HAND);
    expect((await acceptCapture(s.deps, ID)).ok).toBe(true);
    expect(s.files.get(ID)).toContain(SECTION);
    expect((await createOrganisedNote(s.deps, ID)).ok).toBe(true);
    const note = s.files.get('Areas/Home/Memo.md')!;
    expect(note).toContain(SECTION);
    expect(note).not.toContain('Tasks tracked in');
  });

  it('a plain note keeps its section in the new note', async () => {
    const s = await seeded(HAND, { source: 'note-text', text: '', attachments: [] });
    expect((await createOrganisedNote(s.deps, ID)).ok).toBe(true);
    expect(s.files.get('Areas/Home/Memo.md')).toContain(SECTION);
    expect(s.files.get(ID)).toBe(HAND);
  });

  it('says before Accept that the new tasks will not be written', async () => {
    const entry = (await seeded(HAND)).entry();
    const deps = { sweepOn: () => true, maxChars: () => 20_000, scope: () => ({ skipFolders: [], skipSourceLinked: false }), readNote: async () => HAND };
    expect(await taskReach(deps, entry, ['Task: pay rent.'])).toBe('section-exists');
    expect(await taskReach(deps, entry, ['my own task'])).toBeNull();
  });
});

describe('the companion note of a bare recording', () => {
  const MEDIA = 'Inbox/Rec.m4a';
  const companionOf = async (machine: string) => {
    const s = await seeded('unused', {});
    s.files.set(MEDIA, 'a');
    const attachments = [{ path: MEDIA, size: 1, kind: 'audio' as const }];
    await s.deps.journal.mutate((j) => upsertEntry(j, { id: MEDIA, uid: 'bare', state: 'awaiting_review', fingerprint: '', processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1, hasNote: false, source: 'transcript', text: machine, attachments, proposal: { title: 'Rec', tags: [], folder: 'Areas/Home' } }));
    await s.deps.journal.mutate((j) => upsertEntry(j, { ...getEntry(j, MEDIA)!, fingerprint: '' }));
    const fingerprint = await computeFingerprint('', attachments);
    await s.deps.journal.mutate((j) => upsertEntry(j, { ...getEntry(j, MEDIA)!, fingerprint }));
    expect((await acceptCapture(s.deps, MEDIA)).ok).toBe(true);
    return { ...s, companion: 'Inbox/Rec (capture).md', recorded: () => getEntry(s.deps.journal.get(), MEDIA)!.inserted! };
  };

  it('claims no task section when it wrote none: one the person adds later stays theirs', async () => {
    const s = await companionOf('just a thought');
    expect(s.recorded().tasksCreated).toBeFalsy();
    const added = `${s.files.get(s.companion)!}\n${SECTION}\n`;
    s.files.set(s.companion, added);
    expect(ownsTaskRegion(added, s.recorded())).toBe(false);
    expect(userText(added, 'Rec (capture).md', s.recorded())).toContain(SECTION);
    expect(await computeFingerprint(added, [], s.recorded())).not.toBe(await computeFingerprint(added.replace('a line I added', 'x'), [], s.recorded()));
    expect((await createOrganisedNote(s.deps, MEDIA)).ok).toBe(true);
    expect(s.files.get('Areas/Home/Rec.md')).not.toContain('Tasks tracked in');
    expect(s.files.get(s.companion)).toBe(added);
  });

  it('claims the section it did write', async () => {
    const s = await companionOf('Task: pay rent.');
    expect(s.recorded().tasksCreated).toBe(true);
    expect((await createOrganisedNote(s.deps, MEDIA)).ok).toBe(true);
    expect(s.files.get('Areas/Home/Rec.md')).toContain('- Task: pay rent.\nTasks tracked in');
  });
});

describe('keys that read back', () => {
  const ids = ['2026-05-01', '2026-05-01 10:00:00', '2026-5-1', 'true', '1e3', 'a: b #c', 'Inbox/Voice note.md'];

  it.each(ids)('a new frontmatter block returns %s as written', (id) => {
    const r = setCaptureKeys('body\n', { id, status: 'accepted-text' });
    expect(r.ok).toBe(true);
    if (r.ok) expect([readCaptureId(r.value.text), readCaptureStatus(r.value.text)]).toEqual([id, 'accepted-text']);
  });

  it.each(ids)('and so does an existing one: %s', (id) => {
    const r = setCaptureKeys('---\na: 1\n---\nbody\n', { id, status: 'accepted-text' });
    expect(r.ok && readCaptureId(r.value.text)).toBe(id);
  });

  it('refuses, writing nothing, when the result would not read back', () => {
    // A byte-order mark hides the note's own frontmatter, so a second block would be put in front of it.
    expect(setCaptureKeys('body\n', { id: '', status: 'accepted-text' }).ok).toBe(false);
  });
});

describe('the status line', () => {
  const note = (status: string) => `---\ndescription: "first\ncapture-status: accepted-text\nlast"\ncapture-id: u\ncapture-status: ${status}\n---\nbody\n`;
  const props = (text: string) => yaml.load(text.split('---')[1]) as Record<string, unknown>;

  it('changes the root property, never a line inside another value', () => {
    const r = setCaptureStatus(note('accepted-text'), 'processed');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toBe(note('accepted-text').replace('capture-status: accepted-text\n---', 'capture-status: processed\n---'));
  });

  it('repeating a status leaves every byte as it is', () => {
    expect(setCaptureStatus(note('processed'), 'processed')).toEqual(ok(note('processed')));
    expect(props(note('processed')).description).toBe('first capture-status: accepted-text last');
  });

  it.each([
    'meta: &meta\n  self: *meta',
    'meta: &m {self: *m}',
    'a: &x [1, 2]\nb: *x\nwhen: 2026-05-01\nnested:\n  deep: {k: v}',
  ])('keeps recursive, shared and nested values and returns a result: %s', (other) => {
    const text = `---\n${other}\ncapture-status: accepted-text\n---\nbody\n`;
    expect(setCaptureStatus(text, 'processed')).toEqual(ok(text.replace('capture-status: accepted-text', 'capture-status: processed')));
  });

  it('finds the real property after any number of look-alike lines, without trying each', () => {
    const noise = 'capture-status: accepted-text\n'.repeat(5000);
    const text = `---\ndescription: "x\n${noise}y"\ncapture-status: accepted-text\n---\n`;
    const started = performance.now();
    const r = setCaptureStatus(text, 'processed');
    expect(performance.now() - started).toBeLessThan(1500);
    expect(r.ok && r.value.endsWith('y"\ncapture-status: processed\n---\n')).toBe(true);
  });

  it('finds the real property when many look-alike lines come after it', () => {
    const noise = 'capture-status: accepted-text\n'.repeat(30);
    const text = `---\ncapture-status: accepted-text\ndescription: "x\n${noise}y"\n---\n`;
    expect(setCaptureStatus(text, 'processed')).toEqual(ok(text.replace('capture-status: accepted-text\ndescription', 'capture-status: processed\ndescription')));
  });

  it.each(['aio-status-probe-7f3c-custom', 'aio-status-probe-7f3c-999', 'aio-status-probe-7f3c-1'])('is not confused by a property of the person\'s own called %s', (name) => {
    const text = `---\n${name}: keep\ncapture-status: accepted-text\n---\n`;
    expect(setCaptureStatus(text, 'processed')).toEqual(ok(text.replace('accepted-text', 'processed')));
    // and with the status written in a way that is not rewritten, the answer is a refusal, not a throw
    expect(setCaptureStatus(`---\n${name}: keep\n"capture-status": accepted-text\n---\n`, 'processed').ok).toBe(false);
  });

  it('stays fast beside a very long property name that starts like a probe', () => {
    const text = `---\n? aio-status-probe-7f3c${'x'.repeat(100_000)}\n: keep\ncapture-status: accepted-text\n---\n`;
    const started = performance.now();
    expect(setCaptureStatus(text, 'processed').ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('refuses when there is no such root property, or only text that looks like it', () => {
    expect(setCaptureStatus('---\ndescription: "x\ncapture-status: a\ny"\n---\n', 'processed').ok).toBe(false);
    expect(setCaptureStatus('---\ncapture-status:glued\n---\n', 'processed').ok).toBe(false);
    expect(setCaptureStatus('body\ncapture-status: accepted-text\n', 'processed').ok).toBe(false);
  });
});
