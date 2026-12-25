# Import Plaud meetings

Pick new Plaud recordings and import the **raw transcript** into your inbox, or **link** a recording to an inbox note you already have, so the capture inbox clarifies it and the meeting's tasks reach the inbox sweep exactly once. Desktop only, default off (`plaud-import`, stage Capture, requires nothing), byte-identical when off. Nothing is sent to any LLM provider by this feature: the transcript is Plaud's own.

It uses the Plaud command-line tool (`@plaud-ai/cli`, checked against 0.3.15) that the person has installed and signed in to. The import itself runs only `recent`, `transcript` and (audio mode) `audio`. The guided setup window (see below) may also run `npm install -g @plaud-ai/cli`, `plaud me` and `plaud login`, and only `install` and `login` change anything: each runs only from its own button, never on open and never from a scheduled run. The plugin never runs `logout` or anything else that changes an account.

## What the user does

1. Settings → Meetings and recordings → Also possible here → **Meetings from Plaud** on, reload Obsidian.
2. Settings → Meetings and recordings → **Meetings from Plaud**: the vault folder (default `0 Inbox`), the first-time look-back (14 days), and, only if they are not found automatically, the Node program and the Plaud tool's `dist/index.js`. **Check Plaud** is a read-only `recent` call: "Signed in. Recordings in the last day: N."
3. Command **Bring in recordings from Plaud**: the picker lists recordings newest first (title, date, length). Tick and **Import N**; or **Ignore** a row or every ticked row for good (**Show ignored** brings them back; nothing changes in Plaud); or **Link to note…**. An imported row shows its processing stage in place and offers **Open** only when the note is written; the window says it may be closed while work goes on, the status bar counts what is being processed, and a notice says when a note is ready or could not be made. **Open** resolves the note's current path (the journal follows the rename) and never uses `openLinkText`, which creates an empty note when a path is gone. **Already handled** says whether the audio is in the vault now, so the person can decide what Plaud still needs to keep. While another Plaud operation runs (the check at start, an import from a closed window) the list waits and then opens by itself. The sync is one way: nothing is ever changed or deleted in Plaud, and ignored recordings are never cleared automatically, because one incomplete answer from Plaud would bring them back as new.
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

No Plaud summary, no polished block. The CLI text is accepted only whole: a header, then only `[mm:ss - mm:ss] text` lines (the tool prints no hours, so the minutes of a long recording go past 99). Any other line rejects the transcript (`plaud-output-unreadable`) so a half transcript never looks complete. Two exact sentences of the tool are answers of their own: no transcript was made (`plaud-transcript-none`, as on an account without a paid plan) and not ready (`plaud-transcript-empty`). **Import as** "Plaud transcript, or audio when it has none" fetches the audio on both, and on nothing else. A line holding an owned-block marker, a Templater tag or inline script syntax is refused too, and the title (a heading) loses backticks, angle brackets and square brackets.

## Import as audio

Settings → Meetings and recordings → Import Plaud meetings → **Import as**: `Transcript from Plaud` (the default; everything above, byte-identical) or `Audio, transcribed by the capture inbox`. In audio mode **Plaud's transcription is not used at all**: the recording's audio is brought into the vault and the capture inbox transcribes it with your own provider, so work recordings stay on your tenant and Plaud's monthly transcription minutes are not spent. It needs the capture inbox on with its setup confirmed (`plaud-audio-needs-capture`, which stops the batch).

- **The link.** `plaud audio <id>` (argv only, the id checked first) prints a 24-hour pre-signed storage link. It is a secret: `parseAudioUrl` takes the one `https://` line from the fixed output shape, `checkAudioUrl` allows only the observed storage host (`<region>-prod-plaud-content-storage.s3-accelerate.amazonaws.com`, no credentials or port, an audio extension, signed and not expiring within a minute), and the link lives in locals only: never in the ledger, a note, the operation record, a log line or an error (`tests/plaudImportAudio.test.ts` scans every persisted and logged string).
- **The download** (`plaudAudioDownload.ts`) uses Obsidian's `requestUrl`, which buffers a whole response and cannot count bytes. The bound therefore rests on HTTP Range, which the storage host honours: a 16-byte ranged preflight learns the total before any body is requested (`plaud-audio-too-large` over 200 MB), then the body is requested for exactly that range, its length must equal the total, and one validator (non-empty, within the cap, the format's magic bytes) judges every response. A server that ignores Range on the preflight is accepted only when its whole body is already within the cap. One physical transfer at a time, plugin-wide: a cancel or timeout only stops the caller waiting, so a download asked for meanwhile gets `plaud-busy` until the first request really settles. The timeout is derived from the size (60 s plus 64 KB/s).
- **An import writes** the audio to `<recordings output folder>/Plaud/<recorded> <title>.<ext>` (ogg, mp3, m4a or wav; the folder must be outside every inbox folder and not kept out, so the file is never a bare capture) and the note to the import folder with the same `source`/`plaud-id`/`recorded` properties, a heading and one `![[audio]]` embed. The capture inbox sees an inbox note that embeds audio and transcribes the audio like any attachment: no capture code changed and no second transcription path. Write order: intent (note hash, audio path, audio sha256) → audio → note → record.
- **A link** writes the audio and inserts the owned `aio:plaud` block through `applyNoteEdit`, with the embed in place of the transcript link (still exactly one link in the block). `plaud-id` and the block are the only insertions. The ledger intent is marked `binary` so rollback and recovery hash bytes.
- **Recovery judges both artifacts.** A note that matches is the import only while its audio is present and still hashes to the intent; a missing, changed or unreadable audio is "Check this one", and `It is the import` is refused (`plaud-audio-missing`) without the audio. An audio file is trashed only while its bytes are the ones written.
- **Size guidance.** The importer accepts up to 200 MB. The capture inbox's attachment limit defaults to 10 MB and its setup stops at 25 MB (about 100 minutes of Plaud audio), and the import result says which case applies: over the current limit (`plaud-audio-over-capture-limit`: raise it in capture inbox setup) or over the 25 MB ceiling (`plaud-audio-over-capture-ceiling`: use **Write a recording out as text** on the file; what it accepts depends on the transcription provider). Raising the capture ceiling is a separate decision.
- **Failures** are friendly codes: `plaud-audio-missing`, `plaud-audio-url-invalid` (also an expired link: try again for a fresh one), `plaud-audio-download-failed`, `plaud-audio-too-large`, `plaud-audio-folder-in-inbox`, `plaud-audio-folder-kept-out`. A bad link or failed download is an item failure; the rest of the batch continues.
- **Not in this mode:** speaker voice memory, Plaud summaries, deleting the audio after transcription. No change to any transcription provider.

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

## Where transcript and audio files are read and written

`plaudGate.homes` is the one answer. The usual folder is under the output root. A usual folder inside an inbox folder is never used, and the plugin folder's fallback (`Plaud transcripts`, `Plaud recordings`) takes its place. **Reading accepts both**, so changing the output root leaves no file behind (`plaudTranscriptRoots`, the meeting inbox overlap check). **Writing uses one**: a vault that already holds the fallback folder keeps writing there, so its files are not split over two folders.

## Parts

| Part | File | What it is |
|---|---|---|
| Gate | `src/services/plaudImport/plaudGate.ts` | `plaudImportActive`, `plaudTranscriptRoots` (`[]` off), `checkImportFolder`. |
| Parse | `plaudParse.ts` | Pure: `parseRecent`, `parseTranscript` (the whole grammar), `cliErrorOf`, title and file names, `renderNote`. |
| Audio mode | `plaudAudioUrl.ts`, `plaudAudioDownload.ts`, and the audio branches of `plaudService.ts`, `plaudBlock.ts`, `plaudLinkPlan.ts`, `plaudLedger.ts`, `plaudWriter.ts` (`createAudio`, `readAudio`) | See above. |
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
- **No LLM provider** is reachable from the importer. In audio mode the importer only brings the file in; the capture inbox does the transcription.
- **One importing computer** (`plaudImportDeviceId`, the first manual run claims it). `data.json` syncs eventually and is not a lock: a computer that was offline across an ownership change can import a duplicate, which the picker flags ("Imported twice"). It is never deleted automatically.
- **No write into a protected folder** (`tests/protectedWriteSites.test.ts` classifies `plaudWriter.ts`).
- **Every refusal names what to do next** (`plaud-*` guidance codes).

## Known limits

- The CLI's text format is the contract; a change fails closed, never half-imports. If the tool gains `--json`, only `plaudParse.ts` and `plaudCli.ts` change.
- The imported note is never cut, but the capture inbox holds at most 50 000 characters of machine text (60 000 at Accept) when it reads a **linked** transcript: tasks spoken after that point in a very long meeting are not found by the cue reader. They remain in the transcript file and in the note, and the sweep reads the note up to its own cap.
- Accept copies the transcript into the note's capture block, as it does for a recording; the transcript file keeps the raw copy.
- Desktop only; not offered on a phone. No automatic polling, no Plaud summaries, no unlinking. Audio is downloaded only in audio mode.
- Whether `recent` filters on the recorded or the upload date was not established; the window always reaches back at least the look-back period, so either way a late upload within it is found.

## Tests

`plaudAudioParse` (audio output grammar, link check, Range helpers), `plaudAudioDownload` (the port, single flight), `plaudImportAudio` (import, link, recovery matrix, secrecy, scan), `plaudImportAudioDefault` (default byte-identical), `plaudParse`, `plaudCli` (runner, supervisor, locating the programs), `plaudLedger` (codec and store), `plaudImportService` (window, import, hide, recovery, concurrency), `plaudLink` (suggestions, the insertion, the gates, crash injection at every save, cautious recovery, reconciliation), `plaudCaptureSeam` (scan, process, task cues, Accept refusal, eligibility, off path), `plaudOffPath`, `protectedWriteSites`.

## Scheduled check and automatic processing

The importer can list new recordings on a schedule (never importing) and, with explicit consent, hand each imported recording to the meeting pipeline. It can also reuse Plaud's own transcript instead of transcribing the audio (`meetingUsePlaudTranscript`, default off). See [meeting-pipeline](meeting-pipeline.md). With both off, nothing in this file changes.


## Guided setup (owner scope, 2026-12-12)

`PlaudSetupModal` (Settings > Meetings and recordings > Import Plaud meetings > Set up Plaud import, or the "Plaud sign-in expired — Sign in" status item) walks Node.js (>= 20), the Plaud tool (version, warns below `PLAUD_CLI_CHECKED_VERSION`), sign-in (`plaud me`) and a test (the latest recording), each a status row with **Check again**. `plaudSetupBoard.ts` is the pure model: nothing is offered out of order and install and sign-in are buttons only.

- **Closed command set** in `plaudSetup.ts`, separate from the connector `PlaudCliPort`; `tests/plaudSetup.test.ts` scans the source tree so only the window, its board and the runtime constructor import it. Install is `node <npm-cli.js> install -g @plaud-ai/cli` (no `npm.cmd`, no shell). Plaud has no public API, so the CLI stays the only route; a future official API replaces `createPlaudCli` behind the same connector.
- **The scheduled check** (default on, hourly) runs only while the feature is on and `plaudSetupVerifiedAt` is set (the setup test, a manual check or a list that worked). A sign-in that expired shows one sticky status-bar item, never a notice per tick.
