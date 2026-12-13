/**
 * The capture inbox reads a linked Plaud transcript like an attached recording, without a provider call for it: scan, plan, process,
 * task cues, the Accept refusal while Plaud meetings is off, and that with it off every one of these is what it always was.
 */
import { describe, it, expect, vi } from 'vitest';

vi.stubGlobal('window', globalThis);

import { runJobs, syncEntries, type CaptureDeps, type ProcessorPort } from '../src/services/captureInbox/captureProcessor';
import { scanInbox, type CaptureVaultPort, type ScanOutcome, type VaultFileInfo } from '../src/services/captureInbox/captureScanner';
import { acceptCapture, type WriterDeps } from '../src/services/captureInbox/captureWriter';
import { captureLinkEligibility, captureLinkEligibilitySync } from '../src/services/captureInbox/captureEligibility';
import { getEntry, upsertEntry } from '../src/services/captureInbox/captureJournal';
import { spokenTasks } from '../src/services/captureInbox/spokenTasks';
import { planSources, usableText, wordCount } from '../src/services/captureInbox/textFirst';
import { transcriptMachineText, usesPlaudTranscript } from '../src/services/captureInbox/transcriptAttachment';
import { ok, err, type Result } from '../src/core/result';
import { sha256Hex } from '../src/services/attachmentDuplicateService';
import { emptyJournal, type CaptureConfig, type CaptureJournal } from '../src/services/captureInbox/captureTypes';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';
import { renderPlaudBlock } from '../src/services/plaudImport/plaudBlock';
import { REC_A, SEGMENTS, importedText } from './helpers/plaudFakes';

const config: CaptureConfig = {
    inboxFolders: ['Inbox'], destinationRoot: 'Areas', since: 0, onOpen: false, onOpenMaxPerRun: 3, maxPerRun: 10,
    maxAttachmentBytes: 100_000, minWords: 3, digitiseImages: false, maxImagesPerCapture: 3, maxTextChars: 12000, stabilityMs: 8000, requireMarker: false,
};
const policy: SweepPolicy = { excludedFolders: ['Private'], excludedTags: [], excludedProperties: [], excludedTerms: ['acme'], protectedFolders: ['Protected'], maxNoteChars: 20000 };
const ROOT = 'AI Organiser/Transcripts/Plaud';
const SIDECAR = `${ROOT}/2026-12-04 Work.md`;
const NOW = 10_000_000;
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const BLOCK = renderPlaudBlock(REC_A, SIDECAR, 'Work coordination');
const NOTE = `My own words about the meeting today\n\n${BLOCK}\n`;

function world(opts: { roots?: string[]; plaudActive?: boolean } = {}) {
    let journal: CaptureJournal = emptyJournal();
    let clock = NOW;
    const files = new Map<string, { info: VaultFileInfo; text?: string; bytes?: Uint8Array }>();
    const links = new Map<string, string[]>();
    const calls = { transcribe: 0, digitise: 0, classify: [] as string[] };
    const roots = opts.roots ?? [ROOT];
    const vault: CaptureVaultPort = {
        listFiles: () => [...files.values()].map((f) => f.info),
        readText: async (p) => { const f = files.get(p); return f ? ok(f.text ?? '') : err('capture-file-missing'); },
        resolveAttachments: (p) => ({ resolved: (links.get(p) ?? []).filter((x) => files.has(x)), unresolvedMedia: [] }),
        referrersOf: () => [],
        digestOf: async (p) => { const f = files.get(p); const b = f?.bytes ?? (f?.text !== undefined ? enc(f.text) : undefined); return b ? ok(await sha256Hex(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)) : err('capture-file-missing'); },
    };
    const port: ProcessorPort = {
        readBytes: async (p) => { const f = files.get(p); return f ? ok(f.bytes ?? enc(f.text ?? '')) : err('capture-file-missing'); },
        stat: async (p) => { const f = files.get(p); return f ? { size: f.info.size, mtime: f.info.mtime } : null; },
        exists: (p) => files.has(p),
    };
    const deps: CaptureDeps = {
        journal: { get: () => journal, mutate: async (fn) => ok((journal = fn(journal))), mutateLazy: (fn) => { journal = fn(journal); return ok(undefined); } },
        config: () => config, policy: () => policy, port, vault, isSwept: async () => false, isEnabled: () => true, now: () => clock,
        digitisationEnabled: () => true,
        transcribe: async () => { calls.transcribe++; return ok('nope'); },
        digitise: async () => { calls.digitise++; return ok('nope'); },
        classify: async (parts) => { calls.classify.push(JSON.stringify(parts)); return ok({ tags: ['work'], suggestedTitle: 'Work', suggestedFolder: 'Areas' }); },
        taxonomyPrompt: () => 'TAXONOMY', language: () => 'default', maxTags: () => 5, formatTags: (t) => t.map(String),
        listFolders: () => ['Areas'], folderAllowed: () => true,
        transcriptRoots: () => roots,
        plaudActive: () => opts.plaudActive ?? true,
    };
    const w = {
        deps, calls, files, links, journal: () => journal,
        note(path: string, text: string, linked: string[] = []) {
            files.set(path, { info: { path, extension: 'md', ctime: NOW - 60_000, mtime: NOW - 60_000, size: text.length }, text });
            links.set(path, linked);
        },
        sidecar(path: string, text: string) {
            files.set(path, { info: { path, extension: 'md', ctime: NOW - 60_000, mtime: NOW - 60_000, size: enc(text).length }, text });
        },
        scan: async (over: Partial<Parameters<typeof scanInbox>[1]> = {}): Promise<ScanOutcome> => {
            const r = await scanInbox(vault, { config, policy, journal, isSwept: async () => false, transcriptRoots: () => roots, ...over });
            if (!r.ok) throw new Error(r.error);
            return r.value;
        },
        async go() {
            for (let i = 0; i < 2; i++) {
                clock += 10_000;
                const scan = await w.scan();
                await syncEntries(deps, scan);
                await runJobs(deps, scan, { cancelled: () => false }, 10);
            }
        },
    };
    return w;
}

const linkedWorld = (opts: Parameters<typeof world>[0] = {}) => {
    const w = world(opts);
    w.note('Inbox/meeting.md', NOTE, [SIDECAR]);
    w.sidecar(SIDECAR, importedText(REC_A));
    return w;
};

describe('scanning a linked note', () => {
    it('gives the transcript file as an attachment with a digest of its bytes', async () => {
        const w = linkedWorld();
        const r = await w.scan();
        expect(r.captures).toHaveLength(1);
        const att = r.captures[0].attachments;
        expect(att).toHaveLength(1);
        expect(att[0]).toMatchObject({ path: SIDECAR, kind: 'transcript', ext: 'md' });
        expect(att[0].digest).toMatch(/^[0-9a-f]{64}$/);
    });

    it('is a different capture when the transcript file changes', async () => {
        const w = linkedWorld();
        const before = (await w.scan()).captures[0].fingerprint;
        w.sidecar(SIDECAR, importedText(REC_A, [...SEGMENTS, '[00:20 - 00:21] Louis: more']));
        expect((await w.scan()).captures[0].fingerprint).not.toBe(before);
    });

    it('waits while the transcript file has not arrived', async () => {
        const w = world();
        w.note('Inbox/meeting.md', NOTE, [SIDECAR]);
        const r = await w.scan();
        expect(r.captures[0].missingAttachments).toEqual([SIDECAR]);
        expect(r.captures[0].attachments).toEqual([]);
    });

    it('ignores a link outside the transcript folders and a damaged block', async () => {
        const w = world();
        w.note('Inbox/a.md', 'Words about the thing [[Elsewhere/x]]\n\n<!-- aio:plaud -->\nPlaud recording: [[Elsewhere/x|x]]\n<!-- /aio:plaud -->\n', ['Elsewhere/x.md']);
        w.files.set('Elsewhere/x.md', { info: { path: 'Elsewhere/x.md', extension: 'md', ctime: 1, mtime: 1, size: 3 }, text: 'abc' });
        w.note('Inbox/b.md', `Words about the thing\n\n<!-- aio:plaud -->\n<!-- aio:plaud -->\nPlaud recording: [[${SIDECAR}|x]]\n<!-- /aio:plaud -->\n`, [SIDECAR]);
        w.sidecar(SIDECAR, importedText(REC_A));
        const r = await w.scan();
        expect(r.captures.map((c) => c.attachments.length)).toEqual([0, 0]);
        // A link outside the folders makes the note wait, so it is never accepted without the meeting's words.
        expect(r.captures.find((c) => c.id === 'Inbox/a.md')?.missingAttachments).toEqual(['Elsewhere/x.md (outside the transcript folders)']);
    });

    it('sets the whole note aside when the transcript folder is kept out', async () => {
        const w = world({ roots: ['Private/Plaud'] });
        const sidecar = 'Private/Plaud/x.md';
        w.note('Inbox/m.md', `Some words here now\n\n${renderPlaudBlock(REC_A, sidecar, 'x')}\n`, [sidecar]);
        w.sidecar(sidecar, importedText(REC_A));
        const r = await w.scan();
        expect(r.skipped).toEqual([{ id: 'Inbox/m.md', reason: 'excluded' }]);
    });
});

describe('processing a linked note', () => {
    it('reads the lines without any provider call for them, and keeps its words and the link out of the prompt', async () => {
        const w = linkedWorld();
        await w.go();
        const e = getEntry(w.journal(), 'Inbox/meeting.md')!;
        expect(e.state).toBe('awaiting_review');
        expect(e.text).toBe(SEGMENTS.join('\n'));
        expect(e.segmented).toBe(true);
        expect(e.source).toBe('mixed');
        expect(e.attachments).toEqual([expect.objectContaining({ kind: 'transcript', path: SIDECAR })]);
        expect(w.calls.transcribe + w.calls.digitise).toBe(0);
        expect(w.calls.classify).toHaveLength(1);
        expect(w.calls.classify[0]).not.toContain('aio:plaud');
        expect(w.calls.classify[0]).toContain('Remind me to send the deck');
    });

    it('a note that is only the block is a transcript capture, not a note with words', async () => {
        const w = world();
        w.note('Inbox/meeting.md', `${BLOCK}\n`, [SIDECAR]);
        w.sidecar(SIDECAR, importedText(REC_A));
        await w.go();
        const e = getEntry(w.journal(), 'Inbox/meeting.md')!;
        expect(e.source).toBe('transcript');
        expect(e.noteText).toBe('');
    });

    it('is dropped, not read, when Plaud meetings is off at that moment', async () => {
        const w = linkedWorld({ plaudActive: false });
        await w.go();
        expect(getEntry(w.journal(), 'Inbox/meeting.md')?.text).toBeUndefined();
        expect(w.calls.classify).toEqual([]);
    });

    it('does not read a transcript file edited into something else', async () => {
        const w = linkedWorld();
        w.sidecar(SIDECAR, `${importedText(REC_A)}\nrandom prose added by hand\n`);
        await w.go();
        expect(getEntry(w.journal(), 'Inbox/meeting.md')?.text).toBeUndefined();
        expect(w.calls.classify).toEqual([]);
    });

    it('does not read a transcript file that changed after the scan', async () => {
        const w = linkedWorld();
        const scan = await w.scan();
        await syncEntries(w.deps, scan);
        w.sidecar(SIDECAR, importedText(REC_A, ['[00:01 - 00:02] Louis: swapped']));
        const stale = await w.scan();
        stale.captures[0].attachments[0].digest = scan.captures[0].attachments[0].digest;
        await runJobs(w.deps, { ...stale }, { cancelled: () => false }, 10);
        expect(w.calls.classify).toEqual([]);
    });
});

describe('the transcript text', () => {
    it('keeps only segment lines and refuses anything else', () => {
        expect(transcriptMachineText(enc(importedText(REC_A)))).toEqual({ ok: true, value: SEGMENTS.join('\n') });
        expect(transcriptMachineText(enc('# T\n\n[00:01 - 00:02] A: hi\nand a stray line\n')).ok).toBe(false);
        expect(transcriptMachineText(enc('---\nsource: plaud\n---\n\n# T\n\n')).ok).toBe(false);
        expect(transcriptMachineText(new Uint8Array([0xff, 0xfe, 0x41])).ok).toBe(false);
        expect(usesPlaudTranscript({ segmented: true })).toBe(true);
        expect(usesPlaudTranscript({ attachments: [{ path: 'x', size: 1, kind: 'audio' }] })).toBe(false);
    });
});

describe('task cues in a transcript', () => {
    it('finds a cue after the time span and the speaker, only when asked', () => {
        const text = SEGMENTS.join('\n');
        expect(spokenTasks(text, { segmentPrefix: true }).map((t) => t.text)).toEqual(['Remind me to send the deck.']);
        expect(spokenTasks(text)).toEqual([]);
    });
    it('finds a cue later in the same segment, and leaves a speaker that is itself a cue alone', () => {
        expect(spokenTasks('[00:01 - 00:09] Sam: Okay. Remind me to call Ann.', { segmentPrefix: true }).map((t) => t.text)).toEqual(['Remind me to call Ann.']);
        expect(spokenTasks('[00:01 - 00:09] Task: nothing', { segmentPrefix: true })).toEqual([]);
        expect(spokenTasks('[00:01 - 00:09] Task: send the minutes', { segmentPrefix: true }).map((t) => t.text)).toEqual(['Task: send the minutes']);
    });
});

describe('what the person sees and what Accept does when Plaud meetings is off', () => {
    it('refuses to accept a transcript capture, writes nothing and leaves it in review', async () => {
        const w = linkedWorld();
        await w.go();
        let writes = 0;
        const writer: WriterDeps = {
            port: {
                readNote: async () => { writes++; return null; }, editNote: async () => { writes++; return ok(undefined); }, createNote: async () => { writes++; return ok('x'); },
                pathExists: () => false, folderExists: () => true, fileSize: async () => 1, fileDigest: async () => null, findNoteByFrontmatter: () => null,
            },
            journal: { get: w.journal, mutate: w.deps.journal.mutate },
            config: () => config, policy: () => policy, isSwept: async () => false, protectedFolders: () => [], outputRoots: () => [], now: () => NOW,
            plaudActive: () => false,
        };
        const r = await acceptCapture(writer, 'Inbox/meeting.md');
        expect(r).toEqual({ ok: false, error: 'capture-plaud-off' });
        expect(writes).toBe(0);
        expect(getEntry(w.journal(), 'Inbox/meeting.md')!.state).toBe('awaiting_review');
    });

    it('turned off, a rescan reads the note again without the transcript: a different capture', async () => {
        const w = linkedWorld();
        const on = (await w.scan()).captures[0];
        const off = (await w.scan({ transcriptRoots: () => [] })).captures[0];
        expect(off.attachments).toEqual([]);
        expect(off.fingerprint).not.toBe(on.fingerprint);
    });
});

describe('with the feature off nothing differs', () => {
    it('a scan without transcript folders is the scan it always was, for a note with the block', async () => {
        const w = linkedWorld();
        const omitted = await w.scan({ transcriptRoots: undefined });
        const empty = await w.scan({ transcriptRoots: () => [] });
        expect(omitted).toEqual(empty);
        // A literal expectation recorded from the scan as it was before transcripts existed: a regression that changed both forms
        // the same way would still fail this.
        expect(omitted).toEqual({
            captures: [{
                id: 'Inbox/meeting.md',
                notePath: 'Inbox/meeting.md',
                text: NOTE,
                attachments: [],
                missingAttachments: [],
                fingerprint: '78481590dd59349149849c935d1d1bc06879a6d7f78af04c06bfc5b0ea70ae7b',
                ctime: 9_940_000,
            }],
            skipped: [],
            olderIgnored: 0,
        });
    });

    it('planning, word counts and task reading ignore every new option unless it is passed', () => {
        const input = { body: NOTE, fileName: 'meeting.md', audioCount: 0, imageCount: 0, unsupportedCount: 0, minWords: 3, digitiseImagesWithText: false, digitisationEnabled: true, maxImages: 3 };
        const plan = planSources(input);
        expect(plan).toEqual({ source: 'note-text', useNoteText: true, transcribeAudio: false, digitiseImages: 0 });
        expect('readTranscripts' in plan).toBe(false);
        expect(usableText(NOTE, 'meeting.md')).toContain('Plaud recording');
        expect(wordCount(usableText(NOTE, 'meeting.md'))).toBeGreaterThan(wordCount(usableText(NOTE, 'meeting.md', { plaudBlock: true })));
        // Existing machine text that happens to start with a time span is read as it always was.
        expect(spokenTasks('[00:01 - 00:09] Sam: Remind me to call Ann.')).toEqual([]);
        expect(spokenTasks('Remind me to call Ann. [00:01 - 00:09]').map((t) => t.text)).toEqual(['Remind me to call Ann.']);
    });

    it('an audio capture whose transcription starts with a time span gives the tasks it always gave', async () => {
        const text = '[00:01 - 00:05] Name: remind me to call Ann.';
        expect(spokenTasks(text)).toEqual([]);
        const journal = upsertEntry(emptyJournal(), { id: 'a', state: 'awaiting_review', fingerprint: 'f', processingVersion: 1, attempts: 0, text, createdAt: 1, updatedAt: 1 });
        expect(usesPlaudTranscript(journal.entries.a)).toBe(false);
    });
});

describe('eligibility of a note as a link target', () => {
    const deps = (over: Record<string, unknown> = {}) => ({ config, policy, journal: emptyJournal(), ctime: () => NOW, ...over });
    it('accepts a note the scan would offer', () => {
        expect(captureLinkEligibilitySync('Inbox/a.md', 'some words here', deps())).toEqual({ ok: true, value: undefined });
    });
    it('names why not', async () => {
        const e = (path: string, text: string, over: Record<string, unknown> = {}): Result<void> => captureLinkEligibilitySync(path, text, deps(over));
        expect(e('Elsewhere/a.md', 'x')).toEqual({ ok: false, error: 'plaud-note-not-in-inbox' });
        expect(e('Inbox/a.md', 'call acme')).toEqual({ ok: false, error: 'plaud-note-kept-out' });
        expect(e('Protected/a.md', 'x', { config: { ...config, inboxFolders: ['Protected'] } })).toEqual({ ok: false, error: 'plaud-note-kept-out' });
        expect(e('Inbox/a.md', '## Handoff\nProject ID: x\n', { skipHandbacks: () => true })).toEqual({ ok: false, error: 'plaud-note-handback' });
        expect(e('Inbox/a.md', 'x', { config: { ...config, since: NOW + 1 } })).toEqual({ ok: false, error: 'plaud-note-too-old' });
        const done = upsertEntry(emptyJournal(), { id: 'Inbox/a.md', state: 'accepted', fingerprint: 'f', processingVersion: 1, attempts: 0, createdAt: 1, updatedAt: 1 });
        expect(e('Inbox/a.md', 'x', { journal: done })).toEqual({ ok: false, error: 'plaud-note-already-clarified' });
        expect(await captureLinkEligibility('Inbox/a.md', 'x', { ...deps(), isSwept: async () => true })).toEqual({ ok: false, error: 'plaud-note-swept' });
    });
});

describe('eligibility never rejects', () => {
    it('a failing sweep record or a throwing dependency is "not offered", not an exception', async () => {
        const base = { config, policy, journal: emptyJournal(), ctime: () => NOW };
        expect(await captureLinkEligibility('Inbox/a.md', 'x', { ...base, isSwept: async () => { throw new Error('ledger'); } })).toEqual({ ok: false, error: 'plaud-note-unreadable' });
        expect(captureLinkEligibilitySync('Inbox/a.md', 'x', { ...base, ctime: () => { throw new Error('stat'); }, config: { ...config, since: NOW + 1 } })).toEqual({ ok: false, error: 'plaud-note-unreadable' });
    });
});

describe('a damaged link block', () => {
    it('makes the note wait instead of reading it without its transcript', async () => {
        const w = world();
        w.note('Inbox/b.md', `Some words about the thing\n\n<!-- aio:plaud -->\n<!-- aio:plaud -->\nPlaud recording: [[${SIDECAR}|x]]\n<!-- /aio:plaud -->\n`, [SIDECAR]);
        w.sidecar(SIDECAR, importedText(REC_A));
        const r = await w.scan();
        expect(r.captures[0].missingAttachments).toHaveLength(1);
        expect(r.captures[0].attachments).toEqual([]);
        // With the feature off the same note is read as it always was.
        const off = await w.scan({ transcriptRoots: () => [] });
        expect(off.captures[0].missingAttachments).toEqual([]);
    });
});
