# Capture Inbox

The **Clarify** step before the inbox sweep. It makes the raw things that already arrived in your inbox folders readable (a voice memo, a photo of a whiteboard, a quick typed or dictated note, a forwarded email) and proposes a title, tags and a folder. Nothing is written until you choose it. Default off (`capture-inbox`, stage Refine, requires a provider) and byte-identical when off.

It does **not** move captures into the vault. How a capture gets into the folder is up to you: a sync tool, an email-to-vault plugin, a phone shortcut, a share action, the phone's own dictation, or typing. See [Where captures come from](#where-captures-come-from).

## How it fits the rest

| Step | Where | Here? |
|---|---|---|
| Capture (transport) | whatever drops a note and/or attachments into an inbox folder | never built here |
| **Clarify** | this feature: transcribe attached audio, read images only when needed, propose title, tags, folder | yes |
| Organise | **Create note**: a new note in a folder you pick, with a link back | yes, an explicit action |
| Reflect | the inbox sweep, vault upkeep | existing |
| Engage | tasks the sweep proposes and the Google Tasks export | existing: **the sweep is the only task consumer** |

This feature has no task review and no export, and asks no model for tasks. It only writes [tasks found in a recording or image](#tasks-in-recordings-and-images) as ordinary task lines, which the sweep reads and offers for approval.

## What the user does

`Set up: Voice memos and photos in my inbox` (inbox folders and an optional destination folder; **what to keep out**, which is required; limits, the privacy statement and a preview that counts without contacting a provider). `Read what is new in my inbox` shows an estimate (counts, megabytes of audio, images, a cost range) and the privacy statement, then processes one capture at a time. A status-bar item shows "N captures to review"; `Review what was read in my inbox` opens a compact queue. The review window has separate consequences:

1. **Add suggestions to this note.** Adds one labelled section and two properties to the note, and the [found tasks](#tasks-in-recordings-and-images) left in the window below that section. A capture with audio or an image must be accepted this way before 2 and 3 are offered. For a capture with neither (a note you wrote) it is optional.
2. **Create note in <folder>.** A new note with your text, then the transcript or image text, and a link back. For a note with no audio and no image it works straight from review and writes nothing into your note.
3. **Run inbox sweep (all inbox notes).** The existing sweep, with its own confirmation, review and export gates. It covers the whole inbox, not only this capture.
Capture **never moves, renames or deletes** an original. To get it out of the inbox, use the inbox sweep's **Then** choice (move it to an archive folder, once its tasks are safe), or mark it processed.

## One inbox, one privacy policy

The inbox folders and the keep-out rules are the inbox sweep's settings (`sweepInboxFolders`, `sweepExcluded*`, `sweepNothingToExclude`). Two lists that mean the same thing would drift, so there is one. Consequences that hold **with the sweep switched off**: the capture feature has its own run precondition (`captureBlocker`: an inbox folder, and a keep-out rule or the explicit "nothing to keep out"), its own setup marker (`featureSetupCompletedAt['capture-inbox']`), and its own rename tracking for the shared folder settings (`remapSharedScope`, idempotent next to the sweep's).

## Pipeline

| Stage | File | Notes |
|---|---|---|
| Scan | `services/captureInbox/captureScanner.ts` | Inbox folders and subfolders only. A kept-out note's path is judged before its text is read. Media that any note embeds belongs to that note: it is never a bare capture, so a kept-out note keeps its media out. Only captures created after the setup (`captureSince`, set once) are picked up automatically. |
| Stability | `stabilityTracker.ts` | File events are hints. A capture is `ready` only when the note and every attachment are unchanged across observations at least `captureStabilitySeconds` apart; a missing or zero-byte attachment waits. An old mtime counts as stable only on scans you start, not on file events. A capture still missing its attachment after a day is set aside (it would hold the sweep off the note forever). Optional completion marker (`capture-complete: true` or a `.done` file). |
| Source selection | `textFirst.ts` | Attached audio is **always** transcribed (a caption such as "voice note from the train" is not what was said), and the user's text stays as typed above the transcript. Beside audio any written words are kept as the note's text; a note with enough of them (three, `FIXED.captureWords`) has its images read only with `captureDigitiseImages`; images need the existing `digitisation` feature. A capture read by an earlier build without its audio still offers "Transcribe the audio anyway". |
| Guard | `capturePolicy.ts`, `inboxSweep/sweepGuard.ts` | The sweep's guard, run on paths, on the note text, again on the live note immediately before every provider call, and on machine text before it is stored or sent anywhere. |
| Media | `mediaSignature.ts`, `captureProcessor.ts` | Bytes are read once, checked against the format's signature and the size cap, and those same bytes go to `transcribeAudioFromData` (with the file's real extension). A renamed, truncated or oversized file is skipped without upload. No chunking and no temporary copies. |
| Classify | `captureClassify.ts` | The existing tagging prompt, with the capture text wrapped as data (prompt-structure tags defused) and a deliberately small folder list: the top-level folders directly under the destination folder, at most 20, minus protected, kept-out and plugin-output folders. No existing tags. The answer is validated locally; a folder the model invented is dropped. |
| Journal | `captureJournal.ts`, `captureJournalStore.ts` | Data-only key `capture-inbox-journal`. A stage marker is written before every provider call and results are stored before the next stage (at most 50 KB per entry). Nothing is stored for a capture the guard excluded. |
| Review | `ui/modals/CaptureReviewModal.ts`, `CaptureInboxQueueModal.ts`, `ui/components/CaptureInboxStatusBar.ts` | See above. |
| Write | `captureWriter.ts` | The only code that writes text. Accept = one `applyNoteEdit` composite (`review: false`, the window is the gate) inserting the block and two keys; for a bare media capture it creates a companion note. |
| Found tasks | `spokenTasks.ts`, `captureTaskReach.ts` | Pure: open checkboxes and cue sentences in machine text, shown as editable rows in the review; and whether the sweep will read them. |

## Invariants

- **The plugin changes an original only on the user's explicit choice, and in exactly three ways:** (a) Accept inserts the block, two keys and (when tasks were found and left in the list) the task section below the block, in one write, once, by insertion only; (b) Mark as processed (and its Undo) changes the value of the plugin's own `capture-status` line; (c) Add to a note marks a short capture as processed (the two keys; a return date goes as in filing; nothing else) -> [inbox-sweep](inbox-sweep.md). Capture never moves, renames or deletes an original, and creating the organised note for a plain capture changes nothing in it. The block lives between `<!-- aio:capture -->` and `<!-- /aio:capture -->`, the task lines between `<!-- aio:capture-tasks -->` and `<!-- /aio:capture-tasks -->`; the keys are `capture-id` (a stable id, not the path) and `capture-status`. The fingerprint (note with the block, task lines and keys removed, whitespace-normalised, plus attachment sizes) is unchanged by the plugin's own write.
- **Accept refuses and writes nothing** when the note changed since it was processed, when the sweep already read it, when the guard now excludes it, on a damaged capture section, an unclosed code fence or unreadable properties, or when the journal could not save the write-ahead marker. The check is repeated inside the atomic edit.
- **Machine text cannot open structure in your note:** code fences, checkboxes and `#tags` are defused, and the block must be findable again after it is written. The one deliberate exception is the task rows you saw in the review: real checkboxes, whose wording is itself defused (no tags, links, embeds or comments).
- **Held captures are invisible to the sweep.** `sweepRunPolicy` adds every capture not yet accepted to the sweep's exclusions (exact paths). Until the journal has loaded the sweep refuses to run (`sweep-capture-loading`). The held set is frozen for the length of a sweep run. With the feature off `sweepRunPolicy` is exactly `sweepPolicy`.
- **AI hand-backs are skipped.** While the hand-back review exists (`ai-workspaces` and `capture-inbox` both on), a note that `looksLikeHandback` (a level 1-3 `Handoff` heading outside code, an `aio:handoff` marker or `aio-handback: true`) is skipped with reason `handback`: no tagging call, no queue entry, and Process lists it only under hand-backs. A hand-back already queued leaves the queue on the next look. Why: Accept writes into the note, and `handbackIdOf` hashes the whole note, so the hand-back id and every item id would change and a later **Review what the AI app handed back** would add its decisions and questions again. The check runs after the keep-out guard (its media stays claimed) and again on the live note before any provider call. With either feature off `skipHandbacks` is false and the scan is byte-identical; turning the review off later offers the note as a capture again.
- **No provider call without the guard**, and an in-flight call cannot be aborted: its result is discarded before it is stored if the run was cancelled or the feature was switched off.
- **Backpressure:** processing stops at 20 captures awaiting review. Non-terminal entries are never pruned; accepted and skipped ones become compact tombstones.
- **Crash recovery:** startup fails only `processing` entries (attempts + 1, at most 3) and resumes only the Accept write that was in flight. A bare-media Accept that reached the companion note completes its journal half, so the companion is never offered as a new capture.
- **One action at a time per capture** (accept, create note, skip): a double click writes once.
- **Routing never moves the original.** "Create note" makes a new note and links back. Moving an original is the inbox sweep's **Then** choice, never capture's.
- **A plain capture needs no Accept** (`isPlainCapture`: a note, no audio or image in any format, no machine text). Create note goes from `awaiting_review` to `organised` (`unwritten`), refuses if the note changed since it was read, judges the live note with the guard, and writes only the new note. With no `capture-status` to change, its queue exit is **Remove from the queue** (journal only, undoable). Without a `capture-id` in the note, a second device that shares the vault does not know it was handled and offers it again.

## Tasks in recordings and images

Only **machine text** (a transcript, or text read from an image) is searched, never what you typed, and no provider is called for it. A task is:

- an open checkbox in that text (a ticked one never is), or
- a whole sentence that **starts** with `remind me to`, `task:` or `to do:` (`to-do:`, `todo:`). "To do" counts only with its colon. A sentence inside a quotation, retold speech ("…, she said", "he told…") and "Task: nothing" / "never mind" / "do not call…" are left alone ("don't forget…" and "not miss…" are tasks). Ordinary speech ("I need to…") is left to the sweep.

The sentence is proposed **verbatim and untrimmed** (only tags, links, embeds and comment markers are escaped); a full stop after a common abbreviation or a single letter does not cut it. The cues depend on the transcription writing them that way. The detection is a short word list, so it can miss or over-match: that is why the review shows each row with its source sentence.

**In the review, before Accept:** one row per task, editable and removable. **Every row left there is written**; approval happens later, in the sweep's review. Editing the transcript updates the rows and keeps your changes to unchanged sentences. A plain warning shows, before and at Accept, when the sweep will not read them: the sweep is off, the note will be longer than the sweep reads, or the sweep skips its folder or notes with a source link. They are still written to your note. A task or text your keep-out rules exclude is different: Accept refuses, writes **nothing**, and says the tasks stay only in the recording or image.

**What Accept writes**, in the same single edit as the block, directly below it (in the companion note for a bare media capture):

```markdown
<!-- aio:capture-tasks -->
- [ ] Remind me to call the plumber.
<!-- /aio:capture-tasks -->
```

- Write once. Nothing is written for an empty list; a task the note already lists (as any checkbox) is not added, and a note that already has the section gets no second one, so a repeated or recovered write never duplicates. A section the plugin did not write (the journal records whether Accept added it, and the block must be there) is **the user's**: never changed, counted as their text and in the fingerprint, copied into the new note as typed, and the review says the new tasks will not be written. The rows are saved with the write-ahead marker.
- Until Accept the capture is held out of the sweep (`sweepRunPolicy`). Accept releases it and marks nothing as swept: the sweep's next run reads the note, task lines included, and nothing reaches Google Tasks without its review.
- After Accept the lines are yours. **Create note** lists what the note holds then as **plain bullets** under the transcript, followed by `Tasks tracked in [[original]]`, and escapes open boxes inside the transcript. The new note never holds a machine-made `- [ ]`, so no task can be offered twice.

## What reaches a provider

Audio goes to the transcription provider and images to the multimodal provider **before their content can be checked against your keep-out words**, so do not put sensitive voice memos or photos in this folder (attachment names are matched against the words). The tagging step sends the capture text, your tag taxonomy and the names of the folders directly under your destination folder. Notes and attachments in kept-out or protected folders are never sent. The setup and the run confirmation both say so.

## Linked Plaud transcripts

With [Import Plaud meetings](plaud-import.md) on, a note whose `<!-- aio:plaud -->` block links to a transcript file under the transcript output folder has that file as a `transcript` attachment (digest, size and exclusion judged like audio; the capture waits for a file that has not arrived). Its segment lines are the capture's machine text with no provider call, `segmented` is recorded on the entry, and only then are time spans and speakers looked past for task cues. Accept refuses with `capture-plaud-off` while the feature is off. Off, the scan takes no Plaud branch (`transcriptRoots` is `[]`).

## Settings

Shared (the sweep's): `sweepInboxFolders`, `sweepExcludedFolders`, `sweepExcludedTags`, `sweepExcludedProperties`, `sweepExcludedTerms`, `sweepNothingToExclude`. Capture's own: `captureOnOpen` (false), `captureOnOpenMaxPerRun` (3), `captureMaxPerRun` (10), `captureMaxAttachmentMB` (10), `captureDigitiseImages` (false), `captureMaxImagesPerCapture` (3), `captureMaxTextChars` (12 000), `captureStabilitySeconds` (8), `captureRequireMarker` (false), `captureDestinationRoot` (empty: no folder is proposed), `captureConfirmedAt`, `captureSince`. Process-when-opened runs only after one confirmed manual run, at most `captureOnOpenMaxPerRun` captures, at least 15 minutes apart, and never widens its scope to old notes.

## Fail closed, and what identifies a capture

- **A saved journal that cannot be fully read stops the capture inbox.** An empty fallback would forget which captures were handled, so each would be processed and charged again, and held captures and pending writes would be lost. Nothing is decoded or overwritten; the sweep refuses with `capture-journal-corrupt`; the settings offer **Reset capture journal**, which keeps a copy of the unreadable data (the last three) and then starts empty. A `data.json` that cannot be read at all is treated the same way, not as a first run.
- **A capture is identified by its note text and by a sha256 digest of each attachment's bytes** (plus path and size), so swapping a file for another of the same length is a different capture. Digests are read only for attachments that already passed the exclusion guard and the size cap, and are cached by path, size and modification time, so an unchanged file is read once. The bytes sent for transcription must match the digest, and Accept re-checks it. An attachment that cannot be read yet makes its capture wait.
- **An image is digitised from the bytes that were validated.** The processor hands the buffer that passed the signature, size and digest checks to `VisionService.digitiseBytes` (`ImageProcessorService.processImageBytes`); the pipeline never re-reads the path, so a file swapped after the check is not digitised. The path-based `digitise(file)` / `processImage(file)` entry points are unchanged for every other caller.
- **Every capture service boundary returns `Result<T>`.** `scanInbox`, the vault port reads (`readText`, `digestOf`, `readBytes`) and the journal store (`load`, `mutate`, `mutateLazy`, `flush`, `resetCorrupt`) never throw or reject past their contract. A failed scan is `capture-scan-failed` (the run does not happen); an unreadable note waits for the next scan; an unreadable attachment fails the capture as retriable; a durable journal write that cannot be saved is `capture-journal-unsaved`; a corrupt journal is `capture-journal-corrupt` from `load` and the feature stays stopped.
- **Frontmatter is judged by parsing the YAML**, not by how its lines look: scalar, list, flow-style, null-like and unparseable frontmatter is refused, and `capture-id` / `capture-status` in any spelling (quoted, flow) blocks the insertion. A link inside a code fence or code span is text, not an attachment.

- **The user's text is held, shown and copied as typed (line endings and indentation included).** `userText` removes only what is not theirs (frontmatter, the plugin block, a heading that repeats the file name); links, URLs, dates and clock times stay. `usableText` (the stripped words) is for counting words and for the classify prompt only and is never written back to a note.
- **"Mark as processed" lets the inbox empty without moving or deleting an original.** From the review window of an accepted or organised capture the user previews and confirms one change: the plugin's own `capture-status` value on the note that carries it (the original, or the companion of a bare media capture) becomes `processed`. Undo writes back `accepted-text`, byte for byte. A note with that mark is not scanned as a new capture and no longer listed as to file, on any device. Search the inbox with `-[capture-status:processed]` to hide processed items. An accepted or organised capture whose original is not yet marked stays in the queue (and in the journal, up to 50 beyond the recent window) until it is; marked ones are hidden behind "Show processed" so the mark can still be undone. The organised note copies the user's text from the note itself, not from the held preview. The write is refused for a note that lost its `capture-id` or is now kept out, and the fingerprint ignores the status value.

- **Nothing is set aside without a reason.** A skipped capture leaves a tombstone with its reason (`reason` on `CaptureTombstone`). The queue lists them under "Not processed" with what to do (too large, unsupported format named by extension, damaged file, image reading off, missing attachment) and a "Try again" button that forgets the skip so the next scan judges it afresh; kept-out captures are only counted. The run notice counts scan-level skips too.
- **Waiting and failed captures explain themselves.** A settling capture shows about how many seconds are left; settling and ready are told apart ("Ready to process" waits for Process now); a long run of waiting rows is summarised so the reviewable ones are not buried. A failed capture shows its reason and guidance per stage; Retry says it is back in line; the status bar counts failed ones. Starting a run while only a background look at the inbox is in flight waits for it instead of saying a run is in progress.
- **The run confirmation states what the run will really do.** `selectForRun` picks the settled captures, oldest first, at most one run's worth; the numbers are worked out for both states of "Also process existing notes" and change when it is ticked; after a capped run the notice says how many remain.
- **A protected folder inside the inbox skips only that folder.** The setup check refuses an inbox that is or sits inside a protected folder (or overlaps a plugin output folder), not one that merely contains a protected subfolder; notes there are skipped as kept out.
- **The buttons say what they do.** "Add suggestions to this note" (one labelled section and two properties in the original), "Create note in {folder}" (a new note), then "Open new note"; Create is disabled until a folder is chosen. The sweep says "held for review" for captures it leaves out until they are accepted, instead of "kept out".

- **Render-check fixes.** Every guided setup window wraps a control under its label on a narrow screen (one rule on the setup body, so the sweep, capture and upkeep windows share it); the settling countdown ticks while the queue is open; a capture waiting for an attachment that has not arrived says so instead of counting down (`waitReason: attachment`); the status bar shows ready and settling separately; the confirmation counts only what a run sends by the same text-first rules (`outlayOf`: audio under a note's own text and images while image reading is off are not counted); a provider failure shows one friendly sentence (`friendlyProviderError`) and the raw answer goes to the debug log; a fallback title keeps the clock time the user wrote.

- **Re-test fixes (1.1.2).** A settling capture matures on its own: after every look at the inbox the runtime arms one timer for the earliest window still running (`armSettleRescan`, only windows with time left, so a capture held for another reason never loops) and looks again when it ends. An empty note gets `waitReason: 'empty'` ("Empty note", no countdown, not counted as settling) and moves on when text is written. "Process now" looks with `trustMtime: true` (the user asked), so a file untouched for the whole window is ready at once; hints still do not trust an old mtime. The run notice no longer counts failed captures as processed and says "beyond this run's limit" only when the confirmation really held some back (`runNotice.ts`). A `failed` capture stays failed until Retry (or an edit): a re-scan or restart never turns it back into ready. **Holding starts only once setup is confirmed** (`captureSetupConfirmed`: the wizard marker or a confirmed manual run): switching the feature on holds no inbox note out of the sweep and starts no background look.

- **A failed tagging step is never a proposal.** An error, an unreachable provider or an answer with no tag, title or offered folder is `err('capture-tagging-failed')`: the entry stays `awaiting_review` (a failed tagging call is not a failed capture) with `taggingFailed` and **no** proposal, and the queue and review say so. `suggestionOf` is the only reader of a proposal before Accept, so a title cut from the text that an earlier build stored is not shown either. The person fills the fields in by hand (an organised note with no title takes the file's name) or chooses **Retry suggestions** (`retagCapture`, `CaptureRuntime.retag`): one tagging call under the run mutex and run precondition, after a fresh scan and the guard on the live note, built by the same `classifyText` as the first run from the held text, so it sends no more than the first time and reads no audio or image again. The entry stays in review throughout, so no stage marker is written: a crash changes nothing and nothing repeats on its own. An answer for an entry that moved meanwhile is discarded.
- **One count per question.** The setup preview and the run confirmation both come from the run's own scan and `countCaptureRun` (older items include bare media; kept-out older notes are shown by a second look that reads no attachment). The sweep's setup preview, confirmation and held line all come from `estimateSweep`, judged under `withCaptureHold` (what `sweepRunPolicy` applies) with the base policy beside it, so held, kept-out, already-swept and over-limit notes are each counted once. A preview never builds its own filter: the old one replaced the excluded folders with the draft's and so dropped the held captures.

## Known limits (deliberate)

- **Not changed here (design or other surfaces):** several plugin inboxes (newsletters, recordings, Kindle) still need to be pointed at the capture inbox by hand.
- **While a sweep runs the held set is frozen**, so a capture that arrives during the run is held from the next run on. The sweep's own scope is fixed at its start, and the policy fail-closes if it does change.
- **If the capture feature fails to start** (its journal cannot load) the sweep keeps waiting rather than read held captures; reload the plugin after fixing the cause.
- **A line that equals the note's file name is ignored as written text, heading or not**, so a transport's repeated title does not count as the user's words. A genuine note whose only line is its own title is treated as having no text.
- The audit also reported items in settings migrations, Azure defaults, shared CSS and unrelated i18n copy in files this change touches. They predate this feature and are not part of it.

## Mobile

Runs only while Obsidian is in the foreground, yields between jobs, reads one attachment at a time, and shows no status-bar item (command and picker only). **This has not been tested on a phone.** Real-device checklist: cold start with a queued capture; the audio formats each transport produces (m4a, mp3, wav, webm, ogg and mp4 are accepted; caf, 3gp, amr, aac and flac are skipped with the format named); microphone permission and offline behaviour in the transport; an interrupted recording (zero-byte or truncated file); app suspension during an upload (the call fails and the capture returns to retry); a 10 MB audio file and a 10 MB image under low memory; an attachment that arrives after its note; offline then online recovery; duplicate file events; a vault with 2 000 files; very long note names; an hour of foreground use on battery; `visibilitychange` after the phone locks; HEIC photos.

## Where captures come from

The plugin does not ship or depend on a transport. Options that work today: a **sync tool** that puts a phone's voice-memo or photo folder into your vault; a **phone shortcut or share action** that writes a note and attachment into the inbox folder; an **email-to-vault plugin**, **with the caution that a disposable-address service is not private** (anyone who learns the address can read what arrives, so do not use it for sensitive mail); the **phone's own dictation** into a note. Set `captureRequireMarker` if your transport can write `capture-complete: true` or a `.done` file when a capture is whole.

## Pilot measure

For a small consent-based pilot (3 to 5 people, two weeks, a dedicated folder), read the on-device "Capture inbox activity" counts (processed, accepted, skipped by you, failed). They are local counters only: no network, no telemetry, and the volunteer copies them out with the "Copy summary" button. Success: at least 70% of processed captures accepted with at most one edit; at most 5% failing non-retriably; a median decision time under 30 seconds; zero originals changed outside the block, task section and two keys, zero originals moved by the capture inbox, zero writes into a protected folder, zero duplicates; no unexpected upload. A breach of the last two stops the pilot.

## Out of scope

A second Gmail label through the newsletter script (captures need their own consumer, and the newsletter's date-based retention would delete them); an in-plugin quick-capture window; moving or deleting originals; a triage board or leaf view; live transcription; any transport, phone app, mail server or share extension; automatic acceptance; asking a model for tasks, or our own task export; per-folder routing rules.

## Tests

`captureInboxStateMachine`, `captureInboxJournal`, `captureInboxJournalStore`, `captureInboxStability`, `captureInboxMedia`, `captureInboxTextFirst`, `captureInboxBlock` (the insertions-only invariant), `captureInboxClassify`, `captureInboxPolicy`, `captureInboxTitle`, `captureInboxScanner`, `captureInboxWriter`, `captureInboxProcessor` (spies prove excluded text never reaches a provider), `captureInboxRuntime` (recovery), `captureInboxSharedSettings`, `captureInboxSweepInterop`, `captureInboxOffPath`, `captureCorrectnessTagging`, `captureCorrectnessCounts`, `guidedSetupStaleMessage`, `captureInboxSkipsHandbacks` (hand-backs skipped, the off path pinned, the id-change regression), `captureInboxUi`, `captureProductPr`, `captureProductPrReview`, `captureSpokenTasks`, `inboxSweepWizardSteps` (the sweep wizard, pinned before its steps were shared), `audioTranscriptionExtension`.

## Meeting-pipeline notes

The scanner and the processor skip a note whose frontmatter carries `aio-meeting-id` (reason `meeting-pipeline`, key-based): the pipeline transcribes it itself, so it is never read here a second time. A vault with no such note is byte-identical. See [meeting-pipeline](meeting-pipeline.md).

A note made during a recorded meeting is held too (reason `for-meeting`, `ScanDeps.forMeeting`) until it joins that meeting or the person says it belongs to none: see [meeting-pipeline](meeting-pipeline.md#a-note-made-during-the-meeting-and-files-dropped-into-the-meeting-note-2026-12-23).

## To review or done

A capture that is accepted or organised is done: the queue lists it in the closed "Done (n)" fold (`drawDoneFold`) and no count includes it (`QueueRow.done`). A processed one has Undo there. A failed capture always says why (`failedLine`).
