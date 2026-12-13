/**
 * Spoken tasks: found without a provider, written as real task lines below the capture block in the inbox original at
 * Accept (once), carried into the organised note, visible to the inbox sweep, and counted before an archive.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { isSpeakerLabel, openTaskLines, spokenTasks, taskTexts } from '../src/services/captureInbox/spokenTasks';
import { acceptCapture, createOrganisedNote, retryPendingWrites, type JournalAccess, type WriterDeps, type WriterPort } from '../src/services/captureInbox/captureWriter';
import { applyAccept, computeFingerprint, normaliseForFingerprint, stripCaptureInsertions, type BlockContent } from '../src/services/captureInbox/enrichmentBlock';
import { userText } from '../src/services/captureInbox/textFirst';
import { getEntry, heldPaths, upsertEntry } from '../src/services/captureInbox/captureJournal';
import { clearHeldMirror, setCaptureActive, setHeldMirror } from '../src/services/captureInbox/heldMirror';
import { sweepPolicy, sweepRunPolicy } from '../src/services/inboxSweep/sweepCommit';
import { estimateSweep, runSweep } from '../src/services/inboxSweep/sweepService';
import { taskReach } from '../src/services/captureInbox/captureTaskReach';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { ok, err, type Result } from '../src/core/result';
import { emptyJournal, type CaptureConfig, type CaptureEntry, type CaptureJournal } from '../src/services/captureInbox/captureTypes';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';
import { spokenTaskTexts as texts } from './helpers/captureFixtures';

describe('finding tasks in machine text', () => {
  it('takes whole sentences that start with a cue, and open checkboxes, each with its source', () => {
    const said = [
      'Notes from the train. Task: call the plumber about the leak. The weather was bad.',
      'To do: send Dana the figures! Remind me to book the room?',
      '- [ ] renew the passport',
      '- [x] already done',
      'To-do: water the plants. Todo: feed the cat.',
    ].join('\n');
    expect(texts(said)).toEqual([
      'Task: call the plumber about the leak.', 'To do: send Dana the figures!', 'Remind me to book the room?', 'renew the passport',
      'To-do: water the plants.', 'Todo: feed the cat.',
    ]);
    expect(spokenTasks(said)[3]).toEqual({ text: 'renew the passport', source: '- [ ] renew the passport' });
  });

  it('matches only at the start of a sentence, and "to do" only with its colon', () => {
    expect(texts('Please remind me to call. And task: pay. To do list is long. I have a lot to do: everything. Action item: file it.')).toEqual([]);
  });

  it('leaves negation and retold speech alone', () => {
    expect(texts('Task: none. To do: nothing today. Remind me to call Dana, never mind. Remind me to go, she said. He said. "Wait. Remind me to call." Task: what they told me to skip.')).toEqual([]);
    expect(texts('Task: ring Sam. "Quoted words." Task: pay rent.')).toEqual(['Task: ring Sam.', 'Task: pay rent.']);
  });

  it('lists each task once, whole, and opens no structure', () => {
    expect(texts('Task: call Dana. task: call Dana!')).toEqual(['Task: call Dana.']);
    expect(texts('Task: .\n```\n- [ ] in code\n```')).toEqual([]);
    expect(taskTexts(['- [ ] Tag #urgent with [[Note]] <!-- /aio:capture-tasks -->', '', '  '])).toEqual(['Tag \\#urgent with \\[[Note]] &lt;!-- /aio:capture-tasks --&gt;']);
  });

  it('counts only open tasks in a note, outside code', () => {
    expect(openTaskLines('---\na: 1\n---\n- [ ] one\n- [x] two\n- \\[ \\] escaped\n```\n- [ ] code\n```\n1. [ ] three\n')).toEqual(['- [ ] one', '1. [ ] three']);
  });
});

const content: BlockContent = { machineText: 'Task: call the plumber.', proposal: { title: 'Call plumber', tags: [], folder: 'Areas/Home' }, source: 'mixed', tasks: ['Call the plumber'] };

describe('the second insertion', () => {
  it('goes below the capture block, once, and is stripped with it', () => {
    const src = 'My caption\n![[a.m4a]]\n';
    const first = applyAccept(src, 'uid', content);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.text).toContain('<!-- /aio:capture -->\n\n<!-- aio:capture-tasks -->\n- [ ] Call the plumber\n<!-- /aio:capture-tasks -->\n');
    expect(applyAccept(first.value.text, 'uid', content)).toEqual(ok({ text: first.value.text, inserted: null }));
    expect(normaliseForFingerprint(stripCaptureInsertions(first.value.text, first.value.inserted!))).toBe(normaliseForFingerprint(src));
    // the section Accept wrote leaves the user's text only when the plugin is known to have written it
    expect(userText(first.value.text, 'n.md', first.value.inserted!)).toBe('My caption\n![[a.m4a]]');
    expect(userText(first.value.text, 'n.md')).toContain('- [ ] Call the plumber');
  });

  it('writes no region when there is no task, or when the note already has it', () => {
    const none = applyAccept('x\n', 'uid', { ...content, tasks: [] });
    expect(none.ok && none.value.text).not.toContain('capture-tasks');
    const same = applyAccept('- [ ] call the plumber\n', 'uid', content);
    expect(same.ok && same.value.text).not.toContain('capture-tasks');
    // a region left behind (the block was removed by hand) is not doubled
    const left = applyAccept('<!-- aio:capture-tasks -->\n- [ ] Call the plumber\n<!-- /aio:capture-tasks -->\n', 'uid', content);
    expect(left.ok && left.value.text.match(/- \[ \] Call the plumber/g)).toHaveLength(1);
  });

  it('keeps CRLF notes CRLF', () => {
    const r = applyAccept('a\r\nb\r\n', 'uid', content);
    expect(r.ok && r.value.text).toContain('<!-- aio:capture-tasks -->\r\n- [ ] Call the plumber\r\n<!-- /aio:capture-tasks -->');
  });
});

const config: CaptureConfig = {
  inboxFolders: ['Inbox'], destinationRoot: 'Areas', since: 0, onOpen: false, onOpenMaxPerRun: 3, maxPerRun: 10,
  maxAttachmentBytes: 10 * 1024 * 1024, minWords: 3, digitiseImages: false, maxImagesPerCapture: 3, maxTextChars: 12000,
  stabilityMs: 8000, requireMarker: false,
};
const policy: SweepPolicy = { excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: ['acme'], protectedFolders: [], maxNoteChars: 20000 };

function setup() {
  const files = new Map<string, string>();
  const port: WriterPort = {
    readNote: async (p) => files.get(p) ?? null,
    editNote: async (p, _b, recompute) => { const r = recompute(files.get(p) ?? ''); if (!r.ok) return err(r.error); files.set(p, r.value.content); return ok(undefined); },
    createNote: async (p, c): Promise<Result<string>> => { files.set(p, c); return ok(p); },
    pathExists: (p) => files.has(p),
    folderExists: () => true,
    fileSize: async (p) => (p.endsWith('.m4a') ? 5 : null),
    fileDigest: async () => 'd',
    findNoteByFrontmatter: () => null,
  };
  let journal: CaptureJournal = emptyJournal();
  const access: JournalAccess = { get: () => journal, mutate: async (fn) => ok((journal = fn(journal))) };
  const deps: WriterDeps = { port, journal: access, config: () => config, policy: () => policy, isSwept: async () => false, protectedFolders: () => [], outputRoots: () => [], now: () => 1 };
  return { files, deps, get journal() { return journal; }, set(j: CaptureJournal) { journal = j; } };
}

const ID = 'Inbox/Memo.md';
const SAID = 'Task: call the plumber.\n- [ ] send the figures';

async function seed(s: ReturnType<typeof setup>, over: Partial<CaptureEntry> = {}, text = 'From the train\n![[Memo.m4a]]\n') {
  s.files.set(ID, text);
  const attachments = [{ path: 'Inbox/Memo.m4a', size: 5, kind: 'audio' as const }];
  const entry: CaptureEntry = {
    id: ID, uid: 'uid', state: 'awaiting_review', fingerprint: await computeFingerprint(text, attachments), processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1,
    hasNote: true, source: 'mixed', text: SAID, noteText: 'From the train', attachments, proposal: { title: 'Memo', tags: [], folder: 'Areas/Home' }, ...over,
  };
  s.set(upsertEntry(s.journal, entry));
}

const lines = (text: string) => openTaskLines(text);

describe('spoken tasks through Accept and Create note', () => {
  it('writes the found tasks into the original and the same lines into the new note, each once', async () => {
    const s = setup();
    await seed(s);
    expect((await acceptCapture(s.deps, ID)).ok).toBe(true);
    const tasks = ['- [ ] Task: call the plumber.', '- [ ] send the figures'];
    expect(lines(s.files.get(ID)!)).toEqual(tasks);
    const made = await createOrganisedNote(s.deps, ID);
    expect(made.ok).toBe(true);
    const note = s.files.get('Areas/Home/Memo.md')!;
    expect(lines(note)).toEqual([]);
    expect(note).toContain('- Task: call the plumber.\n- send the figures\nTasks tracked in [[Inbox/Memo.md]]');
    expect(note).toContain('- \\[ ] send the figures');
    expect(note).not.toContain('aio:capture');
  });

  it('writes the tasks as edited in the review, and none when the list was emptied', async () => {
    const s = setup();
    await seed(s);
    await acceptCapture(s.deps, ID, { tasks: ['Ring the plumber on Monday'] });
    expect(lines(s.files.get(ID)!)).toEqual(['- [ ] Ring the plumber on Monday']);
    expect(s.journal.counters.acceptedEdited).toBe(1);

    const t = setup();
    await seed(t);
    await acceptCapture(t.deps, ID, { tasks: [] });
    expect(lines(t.files.get(ID)!)).toEqual([]);
    await createOrganisedNote(t.deps, ID);
    expect(t.files.get('Areas/Home/Memo.md')).not.toContain('Tasks tracked in');
  });

  it('lists what the original holds now, as plain bullets', async () => {
    const s = setup();
    await seed(s);
    await acceptCapture(s.deps, ID);
    s.files.set(ID, s.files.get(ID)!.replace('- [ ] Task: call the plumber.', '- [x] Task: call the plumber on Monday.'));
    await createOrganisedNote(s.deps, ID);
    expect(s.files.get('Areas/Home/Memo.md')).toContain('- Task: call the plumber on Monday.\n- send the figures');
    expect(s.files.get('Areas/Home/Memo.md')).not.toContain('- [x]');
  });

  it('a recovered write replays the saved tasks and does not double them', async () => {
    const s = setup();
    await seed(s, { state: 'accept_pending_write', tasks: ['Saved task'] });
    await retryPendingWrites(s.deps, [ID]);
    await retryPendingWrites(s.deps, [ID]);
    expect(lines(s.files.get(ID)!)).toEqual(['- [ ] Saved task']);
  });

  it('judges an edited task by the keep-out rules, writes nothing, and says where the tasks stay', async () => {
    const s = setup();
    await seed(s);
    expect(await acceptCapture(s.deps, ID, { tasks: ['Call ACME'] })).toEqual(err('capture-excluded-tasks'));
    expect(s.files.get(ID)).toBe('From the train\n![[Memo.m4a]]\n');
  });

  it('a bare voice memo gets them in its companion note', async () => {
    const s = setup();
    const media = 'Inbox/Memo.m4a';
    const attachments = [{ path: media, size: 5, kind: 'audio' as const }];
    s.set(upsertEntry(s.journal, { id: media, uid: 'u', state: 'awaiting_review', fingerprint: await computeFingerprint('', attachments), processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1, hasNote: false, source: 'transcript', text: SAID, attachments }));
    await acceptCapture(s.deps, media);
    expect(lines(s.files.get('Inbox/Memo (capture).md')!)).toHaveLength(2);
  });

  it('digitised text counts too: an image capture gets its open boxes', async () => {
    const s = setup();
    const attachments = [{ path: 'Inbox/Memo.m4a', size: 5, kind: 'image' as const }];
    await seed(s, { attachments, source: 'digitised' });
    s.set(upsertEntry(s.journal, { ...getEntry(s.journal, ID)!, fingerprint: await computeFingerprint(s.files.get(ID)!, attachments) }));
    await acceptCapture(s.deps, ID);
    expect(lines(s.files.get(ID)!)).toEqual(['- [ ] Task: call the plumber.', '- [ ] send the figures']);
  });
});

describe('the sweep sees them', () => {
  afterEach(() => { setCaptureActive(false); clearHeldMirror(); });

  it('after Accept the sweep reads the original, tasks included', async () => {
    const s = setup();
    await seed(s);
    setCaptureActive(true);
    const plugin = { settings: { ...structuredClone(DEFAULT_SETTINGS), sweepInboxFolders: ['Inbox'], sweepNothingToExclude: true, featureFlags: { 'capture-inbox': true, 'inbox-sweep': true }, featureSetupCompletedAt: { 'capture-inbox': 'x' } } } as never;
    const ready = async () => {
      setHeldMirror(heldPaths(s.journal));
      const res = await estimateSweep({ candidates: () => [ID], readText: async () => s.files.get(ID)!, complete: async () => { throw new Error('no call'); }, policy: () => sweepRunPolicy(plugin), basePolicy: () => sweepPolicy(plugin), ledger: () => ({}) }, { maxNotes: 5, maxChars: 5000 });
      if (!res.ok) throw new Error(res.error);
      return res.value;
    };
    expect((await ready()).held).toBe(1);
    await acceptCapture(s.deps, ID);
    expect((await ready()).held).toBe(0);
    expect(lines(s.files.get(ID)!)).toContain('- [ ] Task: call the plumber.');
  });

});

describe('from held to the sweep review', () => {
  afterEach(() => { setCaptureActive(false); clearHeldMirror(); });

  it('held until Accept; then the sweep sends the task lines for review and nothing marks the note swept', async () => {
    const s = setup();
    await seed(s);
    setCaptureActive(true);
    const settings = { ...structuredClone(DEFAULT_SETTINGS), sweepInboxFolders: ['Inbox'], sweepNothingToExclude: true, featureFlags: { 'capture-inbox': true, 'inbox-sweep': true }, featureSetupCompletedAt: { 'capture-inbox': 'x' } };
    const plugin = { settings } as never;
    const prompts: string[] = [];
    const sweep = async () => {
      setHeldMirror(heldPaths(s.journal));
      const res = await runSweep({
        candidates: () => [ID], readText: async () => s.files.get(ID)!, policy: () => sweepRunPolicy(plugin), basePolicy: () => sweepPolicy(plugin), ledger: () => settings.sweepLedger,
        complete: async (prompt) => { prompts.push(prompt); return ok(JSON.stringify({ next_actions: [{ text: 'Call the plumber', evidence: 'Task: call the plumber.' }] })); },
      }, { maxNotes: 5, maxChars: 12000 });
      if (!res.ok) throw new Error(res.error);
      return res.value;
    };
    expect((await sweep()).notes).toEqual([]);
    expect(prompts).toEqual([]);
    await acceptCapture(s.deps, ID);
    const after = await sweep();
    expect(prompts[0]).toContain('- [ ] Task: call the plumber.');
    expect(after.notes.map((n) => n.path)).toEqual([ID]);
    expect(after.notes[0].items.length).toBeGreaterThan(0);
    await createOrganisedNote(s.deps, ID);
    expect(settings.sweepLedger).toEqual({});
  });
});

describe('will the sweep read them', () => {
  const entry: CaptureEntry = { id: ID, state: 'awaiting_review', fingerprint: 'f', processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1, source: 'transcript', text: SAID };
  const reach = (over: Partial<Parameters<typeof taskReach>[0]> = {}, tasks = ['Pay rent']) => taskReach({
    sweepOn: () => true, maxChars: () => 20_000, scope: () => ({ skipFolders: [], skipSourceLinked: false }), readNote: async () => 'mine\n', ...over,
  }, entry, tasks);

  it('names why not', async () => {
    expect(await reach()).toBeNull();
    expect(await reach({ sweepOn: () => false })).toBe('sweep-off');
    expect(await reach({ maxChars: () => 20 })).toBe('too-long');
    expect(await reach({ scope: () => ({ skipFolders: ['Inbox'], skipSourceLinked: false }) })).toBe('skip-folder');
    expect(await reach({ scope: () => ({ skipFolders: [], skipSourceLinked: true }), readNote: async () => '---\nsource: https://example.com\n---\nx\n' })).toBe('source-link');
    expect(await reach({ readNote: async () => null })).toBe('unknown');
    expect(await reach({ sweepOn: () => false }, [])).toBeNull();
  });
});

describe('segment speaker label contract', () => {
    const stripped = (label: string) => spokenTasks(`[00:01 - 00:09] ${label}: Remind me to call Ann.`, { segmentPrefix: true }).map((t) => t.text)[0];
    it.each([['Sam'], ['Anna Maria'], ['Mary Jane Watson'], ["O'Brien"], ['Jean-Luc'], ['Speaker 2']])('strips the name %s', (label) => {
        expect(stripped(label)).toBe('Remind me to call Ann.');
    });
    it.each([
        ['Task'], ['To-do'], ['to do'], ['Action'], ['Action item'], ['  Reminder '], ['Follow up'], ['Follow-up'], ['Next step'], ['Note'], ['Decision'],
        ['One two three four'], ['https'], ['10'], ['a/b'], ['Re: x (y)'],
    ])('does not treat %s as a speaker', (label) => {
        expect(isSpeakerLabel(label)).toBe(false);
    });
    it('accepts a plausible name and refuses an empty label', () => {
        expect(isSpeakerLabel('Sam')).toBe(true);
        expect(isSpeakerLabel('  ')).toBe(false);
    });
    it('keeps the Task cue in the task text, and leaves a line without a segment prefix alone', () => {
        expect(spokenTasks('[00:01 - 00:09] To-do: send the minutes', { segmentPrefix: true }).map((t) => t.text)).toEqual(['To-do: send the minutes']);
        expect(spokenTasks('Sam: Remind me to call Ann.', { segmentPrefix: true }).map((t) => t.text)).toEqual([]);
    });
});
