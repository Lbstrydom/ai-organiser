# Import Plaud meetings

Pick new Plaud recordings and import the **raw transcript** into your inbox, or **link** a recording to an inbox note you already have, so the capture inbox clarifies it and the meeting's tasks reach the inbox sweep exactly once. Desktop only, default off (`plaud-import`, stage Capture, requires nothing), byte-identical when off. Nothing is sent to any LLM provider by this feature: the transcript is Plaud's own.

It uses the Plaud command-line tool (`@plaud-ai/cli`, checked against 0.3.15) that the person has installed and signed in to (`plaud login`). The plugin never runs `login`, `logout` or anything else that changes an account: only `recent` and `transcript`.

## What the user does

1. Settings → Features → **Import Plaud meetings** on, reload Obsidian.
2. Settings → Integrations → **Import Plaud meetings**: the vault folder (default `0 Inbox`), the first-time look-back (14 days), and, only if they are not found automatically, the Node program and the Plaud tool's `dist/index.js`. **Check Plaud** is a read-only `recent` call: "Signed in. Recordings in the last day: N."
3. Command **Import Plaud meetings**: the picker lists recordings newest first (title, date, length). Tick and **Import N**; or **Hide** a row for good (**Show hidden** brings it back); or **Link to note…**.
4. **Link to note…** suggests the best one or two inbox notes (same day, next day, similar title) and any other inbox note can be chosen. A note that cannot be linked is listed with its reason. Choosing one opens the usual review of the exact change to the note. Nothing links automatically.

## What an import writes

One new note per ticked recording, in the import folder, named `<recorded> <title>.md` (` (2)`…` (9)`, then the last six characters of the id, when the name is taken):

```markdown
---
source: plaud
plaud-id: <id>
recorded: <YYYY-MM-DD>
---

# <title without its MM-DD prefix>

[00:01 - 00:13] Louis: …raw lines exactly as the tool prints them…
```

No Plaud summary, no polished block. The CLI text is accepted only whole: a header, then only `[mm:ss - mm:ss] text` lines. Any other line rejects the transcript (`plaud-output-unreadable`) so a half transcript never looks complete. A line holding an owned-block marker, a Templater tag or inline script syntax is refused too, and the title (a heading) loses backticks, angle brackets and square brackets.

## What a link writes

- The transcript file `AI Organiser/Transcripts/Plaud/<recorded> <title>.md` (under the transcript output folder, outside every inbox folder, so neither the capture scan nor the sweep reads it on its own).
- One reviewed insertion into the inbox note (`applyNoteEdit`): a `plaud-id` property and an owned block at the end:

```markdown
<!-- aio:plaud -->
Plaud recording: [[AI Organiser/Transcripts/Plaud/2026-12-04 Work|Work coordination]] (2026-12-04, 13m02s)
<!-- /aio:plaud -->
```

Insertion only: removing the block and the property gives the note back. Refused (nothing written): a protected folder, a note outside the inbox folders, a kept-out note, an AI hand-back, a note the capture inbox already accepted or the sweep already read, a note older than the capture setup, a note that already has a `plaud-id`, an `aio:plaud` marker in any spelling or a `capture-id`, unreadable properties, an open code fence. The capture inbox must be on with its setup confirmed (`plaud-link-needs-capture`): without Clarify the meeting's tasks would never reach the sweep.

### How the capture inbox reads it (the audio-attach pattern)

With the feature on, `scanInbox` gets `transcriptRoots` (`[]` when off: the scan takes no new branch). A note whose well-formed block links to a file inside a root has that file as a `transcript` attachment: digest, size and exclusion judged like an audio file, and the capture waits while the file has not arrived. `processOne` reads the file's bytes (checked against the digest), refuses anything but segment lines, and uses the lines as machine text **with no provider call**. The entry records `segmented: true`; only then does `spokenTasks` look past the time span and speaker (`remind me to…` after `Louis:` is a task), and only then does `usableText` take the Plaud block out of the word count and the tagging prompt. The note stays held out of the sweep until Accept (`sweepRunPolicy`); Accept writes the found tasks once into the note; the sweep reads the note after that. **Exactly once.**

Turning the feature off with transcript-backed captures in flight: review and Accept refuse (`capture-plaud-off`), the next scan (no transcript root) gives a different fingerprint, and the note is read again without the transcript. Turning it back on reverses it the same way.

## Parts

| Part | File | What it is |
|---|---|---|
| Gate | `src/services/plaudImport/plaudGate.ts` | `plaudImportActive`, `plaudTranscriptRoots` (`[]` off), `checkImportFolder`. |
| Parse | `plaudParse.ts` | Pure: `parseRecent`, `parseTranscript` (the whole grammar), `cliErrorOf`, title and file names, `renderNote`. |
| Runner | `cliRunner.ts` | `node <entry> <args>`, `shell: false`, no batch file. Output bounded (4 MB / 64 KB), settles once, on `close`. `ChildSupervisor` keeps every child until it has really exited (kill, then SIGKILL after 2 s; at most 2 unexited children, else `plaud-cli-stuck`). |
| Port | `plaudCli.ts` | The only two calls. Every id is checked against `^[A-Za-z0-9_]{6,80}$` first. |
| Record | `plaudLedger.ts`, `plaudLedgerStore.ts` | Data-only key `plaud-ledger`: `entries` (imported, linked, declined), `seen`, write-ahead `pending`, `lastImportAt`. Strict decoder, fail-closed store: an unreadable record stops everything; a record that changed underneath is `plaud-ledger-conflict`; a reset keeps the last three unreadable copies. |
| Heal | `plaudReconcile.ts` | A note whose properties name a recording counts as handled (this is how the by-hand seed `f_s_01a241ad…` is recognised). A transcript file is never counted on its own. |
| Block | `plaudBlock.ts`, `plaudLinkPlan.ts` | The owned block and the insertion-only link plan. |
| Suggest | `linkSuggest.ts` | Date (property, name, created) 0.6 + title overlap 0.4, at least 0.3, top two. Orders only. |
| Writer | `plaudWriter.ts` | The only writes, each after `assertWritable`; the one note edit goes through `applyNoteEdit`. |
| Service | `plaudService.ts` | One per plugin, one mutex (`plaud-busy`). `listNew`, `importMany` (BatchResult), `linkOne`, `declineMany`, `restore`, `recover`, `resolvePending`. Every public operation checks ownership. |
| Runtime | `plaudRuntime.ts` | Builds the environment, owns the store, service and supervisor; teardown aborts and kills children. |
| Capture seam | `captureEligibility.ts`, `transcriptAttachment.ts`, and small gated changes in `captureScanner.ts`, `textFirst.ts`, `captureProcessor.ts`, `spokenTasks.ts`, `captureWriter.ts`, `runSelection.ts` | See above. |
| UI | `PlaudPickerModal.ts`, `PlaudLinkChooserModal.ts`, `PlaudImportSettingsSection.ts`, `plaudImportCommands.ts` | Commands `import-plaud-meetings` (desktop) and `open-plaud-import-settings`. |

## The discovery window

`recent -d N` with N = days from the earliest of (today minus the look-back, the last import, the recorded date of any recording that was shown and is still open, for up to 90 days) to today, at most 365. So importing only the newest never hides an older, unticked recording, and a recording uploaded late is still found. A shown recording the CLI no longer returns is dropped from `seen`. The empty state names the date actually queried: "No new meetings since <date>."

## Write order and recovery

Import: save the intent (with the sha256 of the bytes) → create the note → save `imported`. Link: save the intent → create the transcript file → save phase `sidecar-created` → the reviewed note edit → phase `note-edited` → save `linked`. A crash or a failed save at any step is settled by `recover()` (run at start and before every list): a note with the intended bytes is the import; a note that links the file is linked; the half-made link is rolled back only when the note is readable, shows no link, the phase is before the edit, and the file's bytes are still the ones written. Anything else (other bytes, an unreadable note, a committed edit phase, a trash that was refused) is kept as "Check this one" for the person (`It is the import`, `Keep the transcript file`, `Forget it`); nothing is trashed on a guess.

## Invariants

- **Off is byte-identical** (`tests/plaudOffPath.test.ts`, `tests/plaudCaptureSeam.test.ts`): no runtime, command, settings section, data key, transcript root, and `scanInbox`, `planSources`, `usableText`, `spokenTasks`, Accept behave as before.
- **No LLM provider** is reachable from the importer.
- **One importing computer** (`plaudImportDeviceId`, the first manual run claims it). `data.json` syncs eventually and is not a lock: a computer that was offline across an ownership change can import a duplicate, which the picker flags ("Imported twice"). It is never deleted automatically.
- **No write into a protected folder** (`tests/protectedWriteSites.test.ts` classifies `plaudWriter.ts`).
- **Every refusal names what to do next** (`plaud-*` guidance codes).

## Known limits

- The CLI's text format is the contract; a change fails closed, never half-imports. If the tool gains `--json`, only `plaudParse.ts` and `plaudCli.ts` change.
- The imported note is never cut, but the capture inbox holds at most 50 000 characters of machine text (60 000 at Accept) when it reads a **linked** transcript: tasks spoken after that point in a very long meeting are not found by the cue reader. They remain in the transcript file and in the note, and the sweep reads the note up to its own cap.
- Accept copies the transcript into the note's capture block, as it does for a recording; the transcript file keeps the raw copy.
- Desktop only; not offered on a phone. No automatic polling, no Plaud summaries, no audio download, no unlinking.
- Whether `recent` filters on the recorded or the upload date was not established; the window always reaches back at least the look-back period, so either way a late upload within it is found.

## Tests

`plaudParse`, `plaudCli` (runner, supervisor, locating the programs), `plaudLedger` (codec and store), `plaudImportService` (window, import, hide, recovery, concurrency), `plaudLink` (suggestions, the insertion, the gates, crash injection at every save, cautious recovery, reconciliation), `plaudCaptureSeam` (scan, process, task cues, Accept refusal, eligibility, off path), `plaudOffPath`, `protectedWriteSites`.
