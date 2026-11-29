/**
 * A tagging step that fails (provider unreachable, error, or an answer with nothing in it) is shown as a failure,
 * never as a proposal, and can be retried without reading the audio again or sending more than the first time.
 */
import { describe, it, expect, vi } from 'vitest';

vi.stubGlobal('window', globalThis);

import { retagCapture, runJobs, syncEntries, type CaptureDeps, type ProcessorPort } from '../src/services/captureInbox/captureProcessor';
import { scanInbox, type CaptureVaultPort, type ScanOutcome, type VaultFileInfo } from '../src/services/captureInbox/captureScanner';
import { getEntry, suggestionOf, upsertEntry } from '../src/services/captureInbox/captureJournal';
import { acceptCapture, createOrganisedNote, type WriterDeps } from '../src/services/captureInbox/captureWriter';
import { ok, err, type Result } from '../src/core/result';
import { sha256Hex } from '../src/services/attachmentDuplicateService';
import { emptyJournal, type CaptureConfig, type CaptureEntry, type CaptureJournal } from '../src/services/captureInbox/captureTypes';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';
import type { PromptParts } from '../src/services/prompts/promptParts';
import type { RawProposal } from '../src/services/captureInbox/captureClassify';

const config: CaptureConfig = {
  inboxFolders: ['Inbox'], destinationRoot: 'Areas', since: 0, onOpen: false, onOpenMaxPerRun: 3, maxPerRun: 10,
  maxAttachmentBytes: 1000, minWords: 3, digitiseImages: false, maxImagesPerCapture: 3, maxTextChars: 12000,
  stabilityMs: 8000, requireMarker: false,
};
const policy: SweepPolicy = { excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: ['acme'], protectedFolders: [], maxNoteChars: 20000 };
const NOW = 10_000_000;
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0]);

function world() {
  let journal: CaptureJournal = emptyJournal();
  let clock = NOW;
  const files = new Map<string, { info: VaultFileInfo; text?: string; bytes?: Uint8Array }>();
  const links = new Map<string, string[]>();
  const calls = { transcribe: 0, classify: [] as PromptParts[] };
  const set = {
    policy,
    enabled: true,
    classify: (async () => ok({ tags: ['home'], suggestedTitle: 'Call plumber' })) as () => Promise<Result<RawProposal>>,
  };
  const vault: CaptureVaultPort = {
    listFiles: () => [...files.values()].map((f) => f.info),
    readText: async (p) => { const f = files.get(p); return f ? ok(f.text ?? '') : err('capture-file-missing'); },
    resolveAttachments: (p) => ({ resolved: links.get(p) ?? [], unresolvedMedia: [] }),
    referrersOf: (p) => [...links].filter(([, l]) => l.includes(p)).map(([n]) => n),
    digestOf: async (p) => { const b = files.get(p)?.bytes; return b ? ok(await sha256Hex(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)) : err('capture-file-missing'); },
  };
  const port: ProcessorPort = {
    readBytes: async (p) => ok(files.get(p)?.bytes ?? new Uint8Array(0)),
    stat: async (p) => { const f = files.get(p); return f ? { size: f.info.size, mtime: f.info.mtime } : null; },
    exists: (p) => files.has(p),
  };
  const deps: CaptureDeps = {
    journal: { get: () => journal, mutate: async (fn) => ok((journal = fn(journal))), mutateLazy: (fn) => { journal = fn(journal); return ok(undefined); } },
    config: () => config, policy: () => set.policy, port, vault,
    isSwept: async () => false, isEnabled: () => set.enabled, now: () => clock,
    digitisationEnabled: () => false,
    transcribe: async () => { calls.transcribe++; return ok('Remind me to call the plumber'); },
    digitise: async () => ok(''),
    classify: async (parts) => { calls.classify.push(parts); return set.classify(); },
    taxonomyPrompt: () => 'TAXONOMY', language: () => 'default', maxTags: () => 5,
    formatTags: (tags) => tags.map((t) => String(t).toLowerCase()),
    listFolders: () => ['Areas', 'Areas/Work'], folderAllowed: () => true,
  };
  const scan = async (): Promise<ScanOutcome> => {
    const r = await scanInbox(vault, { config, policy: set.policy, journal, isSwept: deps.isSwept });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };
  return {
    deps, calls, files, set, journal: () => journal, scan,
    entry: (id: string): CaptureEntry => getEntry(journal, id)!,
    addNote(path: string, text: string, attachments: string[] = []) {
      files.set(path, { info: { path, extension: 'md', ctime: NOW - 60_000, mtime: NOW - 60_000, size: text.length }, text });
      links.set(path, attachments);
    },
    addMedia(path: string, bytes: Uint8Array) {
      files.set(path, { info: { path, extension: 'mp3', ctime: NOW - 60_000, mtime: NOW - 60_000, size: bytes.length }, bytes });
    },
    async process() {
      clock += 10_000;
      const s = await scan();
      await syncEntries(deps, s);
      await runJobs(deps, s, { cancelled: () => false }, 10);
    },
    async retag(id: string) {
      clock += 1000;
      return retagCapture(deps, await scan(), id, { cancelled: () => false });
    },
  };
}

const TEXT = 'Planning the work roadmap for next quarter';

describe('a failed tagging step is a failure, not a proposal', () => {
  const failures: Array<[string, () => Promise<Result<RawProposal>>]> = [
    ['an error', async () => err('connect ECONNREFUSED')],
    ['a throw', async () => { throw new Error('network'); }],
    ['an answer with nothing in it', async () => ok({ tags: [] })],
    ['an answer with only a made-up folder', async () => ok({ tags: [], suggestedTitle: '  ', suggestedFolder: 'Nowhere' })],
  ];
  for (const [name, classify] of failures) {
    it(`${name}: stays reviewable, is marked failed and carries no title, tags or folder`, async () => {
      const w = world();
      w.set.classify = classify;
      w.addNote('Inbox/a.md', TEXT);
      await w.process();
      const e = w.entry('Inbox/a.md');
      expect(e).toMatchObject({ state: 'awaiting_review', taggingFailed: true });
      expect(e.proposal).toBeUndefined();
      expect(e.noteText).toBe(TEXT);
    });
  }

  it('an answer with only a title is still a proposal', async () => {
    const w = world();
    w.set.classify = async () => ok({ suggestedTitle: 'Roadmap' });
    w.addNote('Inbox/a.md', TEXT);
    await w.process();
    expect(w.entry('Inbox/a.md').taggingFailed).toBeUndefined();
    expect(w.entry('Inbox/a.md').proposal?.title).toBe('Roadmap');
  });

  it('a stored fallback proposal from an earlier version is not shown either', () => {
    const legacy: CaptureEntry = { id: 'Inbox/a.md', state: 'awaiting_review', fingerprint: 'f', processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1, taggingFailed: true, proposal: { title: 'Planning the work', tags: [], folder: 'Areas/Work' } };
    expect(suggestionOf(legacy)).toBeUndefined();
    expect(suggestionOf({ ...legacy, taggingFailed: undefined })?.title).toBe('Planning the work');
    // what the user typed before a refused write is theirs, not the failed step's
    expect(suggestionOf({ ...legacy, edited: true })?.title).toBe('Planning the work');
  });
});

describe('retrying the suggestions', () => {
  it('sends the same prompt as the first time, reads no audio again, and replaces the failure with the proposal', async () => {
    const w = world();
    w.set.classify = async () => err('down');
    w.addNote('Inbox/v.md', '# v\n![[v.mp3]]', ['Inbox/v.mp3']);
    w.addMedia('Inbox/v.mp3', MP3);
    await w.process();
    w.set.classify = async () => ok({ tags: ['home'], suggestedTitle: 'Call plumber' });
    expect(await w.retag('Inbox/v.md')).toEqual(ok(undefined));
    expect(w.calls.transcribe).toBe(1);
    expect(w.calls.classify).toHaveLength(2);
    expect(w.calls.classify[1]).toEqual(w.calls.classify[0]);
    expect(w.entry('Inbox/v.md')).toMatchObject({ state: 'awaiting_review', proposal: { title: 'Call plumber', tags: ['home'] } });
    expect(w.entry('Inbox/v.md').taggingFailed).toBeUndefined();
  });

  it('a second failure keeps the capture as it was and returns the guidance code', async () => {
    const w = world();
    w.set.classify = async () => err('down');
    w.addNote('Inbox/a.md', TEXT);
    await w.process();
    expect(await w.retag('Inbox/a.md')).toEqual(err('capture-tagging-failed'));
    expect(w.entry('Inbox/a.md')).toMatchObject({ state: 'awaiting_review', taggingFailed: true, noteText: TEXT });
  });

  it('sends nothing once a keep-out rule covers the note', async () => {
    const w = world();
    w.set.classify = async () => err('down');
    w.addNote('Inbox/a.md', TEXT);
    await w.process();
    const s = await w.scan();
    w.set.policy = { ...policy, excludedTerms: ['roadmap'] };
    const r = await retagCapture(w.deps, s, 'Inbox/a.md', { cancelled: () => false });
    expect(r).toEqual(err('capture-source-excluded'));
    expect(w.calls.classify).toHaveLength(1);
    expect(JSON.stringify(w.journal())).not.toContain('roadmap');
  });

  it('sends nothing for a note that changed since it was processed', async () => {
    const w = world();
    w.set.classify = async () => err('down');
    w.addNote('Inbox/a.md', TEXT);
    await w.process();
    w.addNote('Inbox/a.md', `${TEXT} and more`);
    expect(await w.retag('Inbox/a.md')).toEqual(err('capture-changed'));
    expect(w.calls.classify).toHaveLength(1);
  });

  it('only retries a capture whose tagging failed', async () => {
    const w = world();
    w.addNote('Inbox/a.md', TEXT);
    await w.process();
    expect(await w.retag('Inbox/a.md')).toEqual(err('capture-changed'));
    expect(w.calls.classify).toHaveLength(1);
  });

  it('discards an answer that arrives after the capture moved on', async () => {
    const w = world();
    w.set.classify = async () => err('down');
    w.addNote('Inbox/a.md', TEXT);
    await w.process();
    w.set.classify = async () => {
      await w.deps.journal.mutate((j) => upsertEntry(j, { ...getEntry(j, 'Inbox/a.md')!, state: 'accepted' }));
      return ok({ tags: ['late'], suggestedTitle: 'Late' });
    };
    expect(await w.retag('Inbox/a.md')).toEqual(err('capture-changed'));
    expect(w.entry('Inbox/a.md').proposal).toBeUndefined();
  });
});

describe('accepting by hand after a failed tagging step', () => {
  it('writes no proposed title, tags or folder, counts as unchanged, and names the organised note after the file', async () => {
    const w = world();
    w.set.classify = async () => err('down');
    w.addNote('Inbox/garden idea.md', TEXT);
    await w.process();
    const created: Array<{ path: string; content: string }> = [];
    const writer: WriterDeps = {
      port: {
        readNote: async (p) => w.files.get(p)?.text ?? null,
        editNote: async (p, _baseline, recompute) => {
          const next = recompute(w.files.get(p)!.text!);
          if (!next.ok) return next;
          w.files.get(p)!.text = next.value.content;
          return ok(undefined);
        },
        createNote: async (path, content) => { created.push({ path, content }); return ok(path); },
        pathExists: () => false, folderExists: () => true,
        fileSize: async () => null, fileDigest: async () => null, findNoteByFrontmatter: () => null,
      },
      journal: w.deps.journal, config: () => config, policy: () => policy, isSwept: async () => false,
      protectedFolders: () => [], outputRoots: () => [], now: () => NOW,
    };
    expect(await acceptCapture(writer, 'Inbox/garden idea.md', {})).toEqual(ok(undefined));
    expect(w.files.get('Inbox/garden idea.md')!.text).not.toMatch(/Proposed (title|tags|folder)/);
    expect(w.journal().counters).toMatchObject({ acceptedUnchanged: 1, acceptedEdited: 0 });
    expect(await createOrganisedNote(writer, 'Inbox/garden idea.md', { folder: 'Areas/Work' })).toEqual(ok('Areas/Work/garden idea.md'));
  });
});
