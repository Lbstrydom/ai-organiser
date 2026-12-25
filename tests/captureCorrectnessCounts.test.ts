/**
 * One inbox, one answer: the capture setup preview, the run confirmation, the sweep setup preview and the sweep's own
 * confirmation count the same notes the same way. Also: the setup wizards' messages read right inside the wizard.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Setting, TFile } from 'obsidian';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { describeError, formatGuidanceInSetup } from '../src/core/friendlyErrors';
import { emptyJournal } from '../src/services/captureInbox/captureTypes';
import { scanInbox } from '../src/services/captureInbox/captureScanner';
import { createVaultPort } from '../src/services/captureInbox/captureVaultPort';
import { readCaptureConfig } from '../src/services/captureInbox/captureConfig';
import { estimateSweep } from '../src/services/inboxSweep/sweepService';
import { sweepPolicy } from '../src/services/inboxSweep/sweepCommit';
import { clearHeldMirror, setCaptureActive, setHeldMirror, unfreezeHeldMirror } from '../src/services/captureInbox/heldMirror';
import { sha256Hex } from '../src/services/attachmentDuplicateService';

interface Step { id: string; validate?: () => { ok: boolean; error?: string }; render: (el: unknown) => void | Promise<void> }
const captured: { steps: Step[] } = { steps: [] };

vi.mock('../src/ui/modals/GuidedSetupModal', () => ({
  GuidedSetupModal: class {
    constructor(_app: unknown, _t: unknown, opts: { steps: Step[] }) { captured.steps = opts.steps; }
    open(): void { /* driven through the captured steps */ }
  },
}));

import { buildSweepDeps, openInboxSweepSetup } from '../src/commands/inboxSweepCommands';
import { openCaptureInboxSetup } from '../src/ui/modals/CaptureInboxSetupModal';
import { FIXED } from '../src/core/fixedValues';

const SINCE = 1_000_000;

/** A fake element that records every text written to it or its children. */
function element(texts: string[]): Record<string, unknown> {
  const el: Record<string, unknown> = {
    setText: (s: string) => { texts.push(s); },
    createEl: () => element(texts),
    createDiv: () => element(texts),
    setAttribute: () => undefined,
  };
  return el;
}

async function vault(): Promise<ReturnType<typeof build>> {
  return build();
}

function build() {
  const files = new Map<string, TFile & { text: string }>();
  const add = (path: string, ctime: number, text = 'some typed words here') => {
    const file = Object.assign(new TFile(), { path, extension: path.split('.').pop()!, text, stat: { ctime, mtime: ctime, size: text.length } });
    files.set(path, file as TFile & { text: string });
  };
  const old = SINCE - 10;
  const fresh = SINCE + 10;
  add('Inbox/old.md', old);
  add('Inbox/old memo.m4a', old);
  add('Inbox/Private/old secret.md', old);
  add('Inbox/old tagged.md', old, 'words about acme');
  add('Inbox/new.md', fresh);
  add('Inbox/held.md', fresh);
  add('Inbox/swept.md', fresh, 'already swept words');
  const app = {
    vault: {
      getFiles: () => [...files.values()],
      getMarkdownFiles: () => [...files.values()].filter((f) => f.extension === 'md'),
      getAbstractFileByPath: (p: string) => files.get(p) ?? null,
      read: async (f: { path: string }) => files.get(f.path)!.text,
      cachedRead: async (f: { path: string }) => files.get(f.path)!.text,
      readBinary: async () => new ArrayBuffer(4),
    },
    metadataCache: { resolvedLinks: {}, getCache: () => null, getFirstLinkpathDest: () => null },
  };
  const settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    sweepInboxFolders: ['Inbox'], sweepExcludedFolders: ['Inbox/Private'], sweepExcludedTerms: ['acme'],
    captureSince: SINCE, sweepMaxNotes: 2,
    featureFlags: { 'capture-inbox': true, 'inbox-sweep': true },
    featureSetupCompletedAt: { 'capture-inbox': '2026-10-25T10:00:00.000Z' } as Record<string, string>,
    sweepLedger: {} as Record<string, unknown>,
  };
  const plugin = { app, settings, t: en, llmService: {}, saveSettings: async () => undefined };
  return { plugin, files };
}

async function preview(open: () => void, stepId: string): Promise<string> {
  open();
  const texts: string[] = [];
  await captured.steps.find((s) => s.id === stepId)!.render(element(texts));
  return texts[texts.length - 1];
}

beforeEach(() => { captured.steps = []; unfreezeHeldMirror(); clearHeldMirror(); setCaptureActive(false); });

describe('the capture setup preview and the run confirmation count the same way', () => {
  it('says the same number of older items and of ready captures as the run would', async () => {
    const { plugin } = await vault();
    const run = await scanInbox(createVaultPort(plugin.app as never), {
      config: readCaptureConfig(plugin.settings as never), policy: sweepPolicy(plugin as never), journal: emptyJournal(), isSwept: async () => false,
    });
    if (!run.ok) throw new Error(run.error);
    // old.md, old memo.m4a and old tagged.md (older notes are not read); the private folder is kept out.
    expect(run.value.olderIgnored).toBe(3);
    expect(run.value.captures).toHaveLength(3);
    const text = await preview(() => openCaptureInboxSetup(plugin as never), 'limits');
    expect(text).toContain(`${run.value.captures.length} captures ready to process.`);
    expect(text).toContain(`${run.value.olderIgnored} older items`);
    // the rules are still shown at work on older notes too: the private folder and the keep-out word
    expect(text).toContain('2 kept out.');
  });
});

describe('the capture preview follows the limits on its own step', () => {
  it('counts again when the size limit changes', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const typed: Array<(v: string) => void> = [];
    const spy = vi.spyOn(Setting.prototype, 'addText').mockImplementation(function (this: Setting, cb: (t: never) => void) {
      const text = { setValue: () => text, onChange: (fn: (v: string) => void) => { typed.push(fn); return text; } };
      cb(text as never);
      return this;
    });
    try {
      const { plugin, files } = await vault();
      const memo = Object.assign(new TFile(), { path: 'Inbox/long memo.m4a', extension: 'm4a', text: '', stat: { ctime: SINCE + 10, mtime: SINCE + 10, size: 2 * 1024 * 1024 } });
      files.set(memo.path, memo as never);
      openCaptureInboxSetup(plugin as never);
      const texts: string[] = [];
      await captured.steps.find((s) => s.id === 'limits')!.render(element(texts));
      expect(texts[texts.length - 1]).toContain('4 captures ready');
      typed[0]('1'); // the first text box on the step is the largest file in MB
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => expect(texts[texts.length - 1]).toContain('3 captures ready'));
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('the sweep setup preview and the sweep count the same way', () => {
  it('leaves out held captures and swept notes, and says what one run leaves for later', async () => {
    const { plugin } = await vault();
    setCaptureActive(true);
    setHeldMirror(['Inbox/held.md']);
    plugin.settings.sweepLedger['Inbox/swept.md'] = { sha256: await sha256Hex(new TextEncoder().encode('already swept words').buffer) };
    const real = await estimateSweep(buildSweepDeps(plugin as never), { maxNotes: plugin.settings.sweepMaxNotes, maxChars: FIXED.sweepChars });
    if (!real.ok) throw new Error(real.error);
    // old.md and new.md fit this run; held.md, swept.md and the kept-out ones are not read
    expect(real.value).toMatchObject({ notes: 2, later: 0, held: 1, keptOut: 2, leftOut: 1 });
    const text = await preview(() => openInboxSweepSetup(plugin as never), 'preview');
    expect(text).toContain('2 notes would be read, and 2 would be kept out.');
    expect(text).toContain('1 more is held in the inbox reader');
    expect(text).toContain('1 more is not read: searched already');
  });

  it('counts a note that cannot be read as not sent, so every note is counted once', async () => {
    const { plugin } = await vault();
    const deps = buildSweepDeps(plugin as never);
    const res = await estimateSweep({ ...deps, readText: async () => null }, { maxNotes: 20, maxChars: 1000 });
    expect(res).toMatchObject({ ok: true, value: { notes: 0, keptOut: 6 } });
  });

  it('counts the notes one run cannot take', async () => {
    const { plugin } = await vault();
    plugin.settings.sweepMaxNotes = 1;
    const text = await preview(() => openInboxSweepSetup(plugin as never), 'preview');
    expect(text).toContain('1 note would be read');
    expect(text).toMatch(/3 more are left for a later run: one run reads at most 1\./);
  });
});

describe('setup messages read right inside the setup', () => {
  const inSetup = (code: string) => formatGuidanceInSetup(describeError(en, code));

  it('never point at the setup the person is in', () => {
    for (const code of ['capture-no-folders', 'capture-keepout-required', 'capture-inbox-invalid', 'capture-destination-invalid']) {
      expect(inSetup(code), code).not.toMatch(/capture inbox setup|Set up capture inbox/i);
    }
  });

  it('a destination folder that cannot be used is named as that setting, not as one note\'s folder', async () => {
    const { plugin } = await vault();
    plugin.settings.captureDestinationRoot = 'Inbox/Organised';
    openCaptureInboxSetup(plugin as never);
    const folders = captured.steps.find((s) => s.id === 'folders')!;
    expect(folders.validate!()).toEqual({ ok: false, error: 'capture-destination-invalid' });
    expect(inSetup('capture-destination-invalid')).toMatch(/destination folder/i);
  });
});
