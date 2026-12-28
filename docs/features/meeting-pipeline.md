# Meeting and voice-note pipeline (Plaud)

Builds on [Import Plaud meetings](plaud-import.md). Everything here is **default off** and **byte-identical when off**: with `plaudAutoCheck`, `plaudAutoProcess` and the consent unset, the importer, the capture inbox and the sweep behave exactly as before.

## What it is

1. **Check for new recordings** (`PlaudCheckScheduler`, an `IntervalJob`): a scheduled and manual *list only* — it never imports. The picker shows a sticky status line, a per-row **Meeting / Voice note** type (guessed from duration, `guessRecordingKind`; a chosen kind is never changed) and a collapsed **Already handled** group. A status-bar badge shows the new count.
2. **Automatic processing** (opt-in, consent): each imported recording is transcribed, summarised and written as a meeting or voice note. State lives in the **processing journal** (data key `plaud-processing`, fail-closed, write-ahead stages `importing → queued → transcribing → transcribed → generating → generated → writing → written`, plus `failed`, `kept-out`, `released`). Concurrency 2, large audio one at a time.
3. **Meeting note format**: *At a glance* callouts (every key fact grounded in a transcript timestamp or dropped), `## Actions` grouped by person with `^aio-xxxxxx` block ids, then `## Detailed minutes` (checkboxes defused). A **voice note** has a summary, ideas and a flat Actions list. The summary reads the meeting in one call, sized to the model (`summaryBudgetChars`: half its window, 60,000 to 400,000 characters); only a meeting past that loses its middle, with a debug log line. The minutes always read every line, in parts.
4. **Review meeting actions for Google Tasks** (`review-meeting-actions`, on every device: `plugin.meetingActions` exists without the import runtime): one window over every claimed note. The reader's own rows come first, ticked, then the ones without an owner and other people's, folded with a count ("A review shows what it will do", below); other people's rows can only be *tracked as waiting for*; unassigned rows say *No owner yet* and can be ticked like your own (sending one records it as yours, dismissing one does not); **Nothing to track here** dismisses the open own and ownerless actions of one meeting in one write (`dismissAll`; with only other people's actions it just marks the note), with Undo until the window closes (`undoDismissed`, all or none); a line without an id gets one through a reviewed edit. Send goes through the **existing sweep outbox** (`commitReview` → `sendApproved`) as `routingMode: 'routed'` tasks with a frozen target and wire, so nothing reaches Google Tasks unless the person ticks it. A note with actions has a **Review actions** button beside its `## Actions` heading (`meetingActionsButton.ts`, Reading view and Live Preview, display only) and the same item in its right-click section; both open the window at that meeting.
   **File this note** on a meeting note with actions still waiting offers the same "Nothing to track here" (`clearMeeting`: the note's open rows, one write) and **Review them**. The note's `reviewed` mark is held while Undo is in the window and released before any move, Later or the trash question (the trash hash is taken after the mark is written), and when the window closes. Once nothing waits, Trash is offered.
5. **Title, speakers, transcript** (2026-12-14): the glance and voice prompts return a short `title` (no date; `cleanTitle` drops a bad one, and older sidecars without it still render). An untouched import whose heading still reads as imported gets it as its heading, then the note is renamed to `<recorded> <title>.md` (`meetingNoteRename.ts`). `meetingNameSpeakers` (default on, pipeline-only) names `Speaker N` labels with the grounded `suggestSpeakerNames` behind `checkEgress('llm')`; the minutes and glance read `Marek (Speaker 6)`, the named speakers are the minutes' participants, and `ownerHeading` files it under `Marek`. A `Transcript: [[...|Full transcript]]` line sits above the owned blocks. An empty transcription is `plaud-process-no-speech`.
6. **People you meet** (2026-12-14): `meetingKnownPeople` (default empty, a settings list the person edits) is passed with `meetingMyNames` as the naming hints (`namingHints`) and, while `meetingNameSpeakers` is on, joins the MAI phrase list of the pipeline's own transcription requests after the person's own names (passed per call as `phraseNames`; other transcription callers are unchanged). Every name actually put on a label present in the transcript (`acceptedSpeakerNames`) is merged in by `mergeKnownPeople` (newest first, an existing spelling wins, own names excluded, capped at 100) and saved with `saveSettingsData`, never `saveSettings`, which would rebuild the LLM service between naming and generation; a failed save is retried at the next meeting (`knownPeopleRemember`). Text-only: a person is still named only when that meeting's transcript says the name.
7. **Transcript corrections** (2026-12-15): `meetingTranscriptCorrections` (default empty, one settings line each) holds `wrong -> right` rules (`->`, `→` or `=>`) and bare spelling hints (`transcriptCorrections.ts`). The rules are applied in `ProcessingRuntime.nameSpeakers`, the one step both the queue and Regenerate pass through before generation, so naming, the glance, the minutes and the actions all read the corrected words. One pass, longest first, never chained; whole words by Unicode letters, marks and digits (an inflected form needs its own line, deliberately: Finnish vowel harmony makes suffix rules wrong); case ignored, the right side as typed; speaker labels untouched. The stored transcript file is never changed, so a list edit applies on Regenerate and the heard words stay. Every hint and every rule's right side joins the MAI phrase list (`phraseNames`), whether or not speakers are named. Empty, the same lines and the same phrase terms come back.
   **Learned at filing** (2026-12-21): File this note compares a meeting note with what the app first wrote (the generated-content sidecar `plaud-processing/<id>.json`) and with its transcript, in code (`editedSpellings.ts`, nothing sent). A pair is offered when both words are capitalised inside a sentence and close in spelling, the old one was written by the app and is gone from the note, and the new one is in neither the transcript nor the app's text. Each wrong form is its own pair, another form of the same word is not one, and more than 12 pairs offers nothing. Each spelling is one button (one click remembers it); a word in somebody's name or one the list already has is left out (`rememberedLines` states). Remember goes through `MeetingNamesService.remember`, the same path as the call-transcript window. With nothing found the window is unchanged. A remake does not rewrite the sidecar, so only words of the first writing can be the old side. No switch of its own, by decision: it reads only inside the opt-in meeting pipeline (a note it processed), sends nothing, writes nothing until a spelling button is clicked, and the window is byte-identical when nothing is found (tested).
8. **Summary layout** (2026-12-14): `meetingSummaryStyle` is `classic` (default; anything else stored migrates to it) or `sections` ("Topic cards"). Sections is glance **v2** (`glanceSections.ts` contract, `glanceSectionsParse.ts` parser): `schemaVersion: 2`, an optional subtitle and up to five typed sections (decision, risk, figures, options, sequence, context) in a fixed kind order the code decides, each with a heading, a time and a tag from a closed list. Same owned block, same `## Actions`, same title source. The setting picks the layout of a **new** generation only; stored content renders by its own version, and a cached valid sidecar is reused on retry.
9. **Copy the actions of this meeting for the team** (`copy-meeting-actions`, in the menu under **Share this meeting**): `text/html` + plain text on the clipboard, grouped by person; reads the editor, writes nothing.
10. **Share this meeting** (`share-meeting`; `export-meeting-docx`, and `export-minutes-docx` for a pipeline note while the feature is on, open the same window with **Save as Word** as the main button; `copy-meeting-actions` stays one step without a window). `shareMeetingCommand.ts` reads the note once, `meetingDocument.ts` parses it (a note in order two is brought to order one first), and `shareVersion.ts` makes one **snapshot**: In short, Decided, Still open, the actions by person with nobody's last, then topics and details, off until ticked. `ShareMeetingModal` shows every line with a box; the copy (`shareCopy.ts`) and the Word file (`export/meetingDocxGenerator.ts`) are made only from `selected(snapshot, choice)`, so **what is shown is what goes out** (`tests/meetingShareVersion.test.ts` compares the rows, the HTML, the plain text and the Word XML). The note never changes and the app sends nothing. Nothing speaks to the note's owner: they stand by name (`meetingMyNames`; without one "Unnamed owner", and the window says so), "Your move" is dropped because it repeats an action, and "Added by you" is "Added". The person's own text (other sections, text above, under Actions, or after a closing `aio:` marker) is left out **and named in the window**. Block ids, inline fields, recording times, comments, the audio embed and the transcript link are not carried over. In Word each topic is a real heading that opens folded (`w15:collapsed`, written by the small `FoldedHeading` class because the library has no option for it); text of no topic stands before the first one, so nothing hides under a title it does not belong to. It reads the headings, the owned markers, the callouts and the Actions grammar of `meetingNoteFormat.ts`: a new section or callout there needs a line in `meetingDocument.ts` (a section it does not know is reported as left out). `tests/meetingWordExport.test.ts` exports real renders. Layout: the shared export font and colour, but the untouched 14 pt body size and the table minimum are slide sizes, so `documentSizes` gives 11 pt text with 10 pt tables; a size the person chose and a brand's sizes are kept. Table columns follow their text (`columnWidths`), a cell that is only a day reads like the other dates, and pages are numbered.

## Invariants — read before changing it

- **Consent binds to recipients, not to a toggle.** `plaudAutoProcessConsent` stores `{at, recipients:{transcription, diarization|null, llm}}`. `resolveMeetingEgress` is the one resolver for the consent screen and for every dispatch; a mismatch pauses the whole queue with `plaud-process-consent-stale` (no key fallback, no silent endpoint or deployment change).
- **A note is claimed at birth.** `aio-meeting-id` (+ `aio-note-type`) is written by the importer, before any model call. `hasMeetingClaim` is key-based (any value) and used by the **capture inbox** (`meeting-pipeline` skip) and the **sweep** (`meeting-note` skip), independent of every setting; `isMeetingNote` is the strict check (uuid + known type) that gates sendable rows, Copy and Regenerate. A transcript file carries `aio-transcript-of`, never the meeting key.
- **Crash safety.** The transcript file is published with an op id recorded in the journal first; `adoptPublishedTranscript` re-adopts a created-but-uncommitted file with **zero** provider requests. The note write persists `writing` + a write id, and the note carries `<!-- aio:meeting-glance write=<id> -->`, so a repeat is a no-op.
- **The writer never destroys the person's text.** An untouched import (title + audio embed) has its body replaced; an edited note keeps its text and the sections are inserted after it; a note with its own `## Actions` is refused (`plaud-process-note-has-actions`). Regenerate replaces **only** the two owned blocks.
- **The rename is fail-open and crash-safe.** It runs after the note is written and valid, only on the note this write produced (its marker), only while the file still carries the exact name the importer gave it (recomputed from the Plaud record, today's or the pre-2026-12-14 rendering). `renameIntent` is journaled before `fileManager.renameFile`; `settleRenameIntent` decides at start from the vault, and start also brings the Plaud ledger's `path` in line. Regenerate never renames, retitles or touches the link line.
- **Decisions are a revisioned ledger** (`meeting-actions` data key + backup + a per-device append-only log). A revision is *final* only for the fingerprint it was made for (text, due, owner source, kind — never mine/other and never the transcript time), so an edited line shows **Changed since sent**. Export results are applied by `exportId` to the owning revision only. `queued` is made durable **before** `commitReview`; `reconcileQueued` turns an uncommitted one into `failed` (never re-sent). `done` on a sent revision is what Google Tasks last reported (`rememberRemote`, only while the weekly rhythm is on): optional, dropped by older versions, never a state of its own, and it never changes a Google task.
- **Outbox additions are meeting-only.** `ApprovedTask.source/meetingId/blockId/remoteTaskId/attemptedAt` are set and kept only on meeting tasks (`carryRoutedFields`, `applyExportResults`, `mergeExportStates`); a meeting task sends its **approval snapshot** (`checkSource(..., snapshotSend)` checks existence + guard, not the whole-note hash). Every other task is unchanged.
- **Every device may review, once it knows what the others decided**: see [Review on the phone](#review-on-the-phone-and-any-other-device-2026-12-25).

### Transcripts from Teams, Zoom and Meet (2026-12-14)

A meeting held on Teams, Zoom or Meet has the platform's own transcript, with real speaker names. **Make a meeting note from a transcript** (command, or right-click a `.vtt`, `.docx` or `.txt` file in the vault; the command's window also takes a file from this computer, and a box to paste in while `meetingAddTranscript` is on) makes the same note a Plaud recording gets: title, glance, minutes, owner-grouped Actions, transcript link, rename. Default off: its own setting `meetingTranscriptImport`, and it needs automatic processing with its consent and this computer importing (`transcriptImportOn`). Off, there is no command and no menu item, and no entry is recorded.

- **Parse at import, fail closed** (`meetingTranscriptParse.ts`, pure). WebVTT: a Teams `<v Name>` voice tag, or a Zoom `Name: ` prefix, taken only when most cues carry one. Plain text (a `.docx` read by officeparser in `transcriptSourceText.ts`, or a `.txt`): Teams `Name   0:03` headers (one line; a name and clock on separate lines is not guessed at, as it reads the same as a Meet title above its first stamp; only while `meetingAddTranscript` is on is a refused text tried again as text of the Teams page, with the name and clock on lines of their own or one space apart), or Meet `Name: text` lines under `00:05:00` stamps. A document's heading lines and the "started/stopped transcription" notices are left out; consecutive turns of one speaker are merged. Anything else is `meeting-transcript-unreadable`, no spoken line is `meeting-transcript-empty`, and owned-block markers, Templater tags or inline script refuse the whole file (judged before VTT tags are stripped). Nothing is written on a refusal.
- **One journal** (`transcriptImport.ts`). The key is `tx_` plus the first 32 hex characters of the source's sha256, so the same export is refused (`meeting-transcript-already-imported`) unless its entry is settled and the person deleted its note. The entry carries `source: { kind: 'transcript', platform, format, title, recorded }` (absent on every Plaud entry, so their stored bytes are unchanged); `audioPath`/`audioSha256` hold the source file's path and hash. Write order: entry `importing` with the transcript intent → transcript file (outside the inbox) → claimed note (`aio-meeting-id`, `aio-note-type: meeting`, `source: teams|zoom|meet|transcript`, `recorded`, a heading) → entry `transcribed`. The queue then guards, checks `checkEgress('llm')`, generates, writes and renames as for a recording. **No speech provider is ever asked**: the runtime's transcribe port refuses a transcript entry (`meeting-transcript-import-interrupted`).
- **A file from outside the vault** (desktop) is read through `DocumentSources.fromDisk` with the limits of an added transcript (`readTranscriptFile`). Its folder is judged by no vault path rule, the text rules apply, and its path is not kept: as for pasted text, `audioPath` is the transcript made in the vault. A chosen file that lies in the vault is treated as a vault file.
- **Guards first.** The note path (`notePathAllowed`: protected folders and keep-out rules) and the sweep guard on the parsed text are checked before anything is written (`plaud-process-kept-out`). Both files are created through the Plaud vault port, which calls `assertWritable`.
- **Crash settle** (`reconcileTranscriptImports`, at start). If the claimed note and its own transcript file are both present, the entry is `transcribed`. If there is no note, the entry is dropped; a transcript file left behind claims nothing. Anything else is `failed`, with no automatic retries, for the person to check. `reconcileImports` (Plaud) skips transcript entries.
- **Title and date** come from the export's file name where the platform puts them (`Title-20241210_100000-Meeting Recording`, `GMT20241210-100000_Recording`), else a `December 10, 2024` line in the document, else the file's date. The rename after the first write treats `<recorded> <title>` as the importer's name.
- **Admission by path first.** A source file in a folder the sweep excludes or the person keeps out is not offered by the chooser or the menu, and is refused before it is read. Turning the setting off admits nothing new; a meeting already in the queue finishes under the pipeline's own consent.
- **Speaker names** are the platform's.
  - **VTT and Meet form:** a name is capitalised, up to six words, and may carry a comma, digits or brackets. An email address or a phone dial-in also counts.
  - **Teams header (`Name   0:03`):** looser display names count, because the clock already marks the line. These include name particles (`van der Berg, Jan`), a trailing dot (`Jr.`), tenant tags (`[EXT]`, `| Contoso`, ` - Contoso`), up to ten words, and email or phone.
  - **Speech is not a name:** every word other than a particle or tag must be capitalised, so ordinary speech that ends in two spaces and a clock (`we finish at  1:05`, `Thanks all, back at  14:30`) stays speech.
  - **Clock order:** Teams clocks move forward, so turns are the heaviest run of header lines whose times never go back. A capitalised line whose clock breaks that order stays speech. A real header up to a minute behind the turn before it still starts a turn.
  - **Meet stays Meet:** with bare stamp lines present, a transcript is read as Teams only when its turns outnumber its `Name: text` lines. Labels such as `Action:` or `Owner:` do not count as speaker lines.
  - **Known limit:** a fully capitalised spoken line ending in two spaces and an in-order clock still reads as a header. This is rare, recorded debt.
  - **The speaker step leaves real names alone:** "Name the speakers" sends nothing when every speaker is already a person, and it only ever renames `Speaker N` labels. Those names are the minutes' participants list.
  - **Text stays text:** an imported line's `<` becomes `&lt;` (including a VTT cue's own `&lt;img…&gt;`), and `![` loses its embed meaning. No remote image, link or embed from a transcript renders in the transcript file or the note. A file whose stat size is over the 20 MB cap is refused before it is read.
  - **Known people:** while the speaker step is on, an import's people join `meetingKnownPeople` (`transcriptPeople`). `Speaker N` labels, email addresses and dial-ins are left out.
- **Not built:** the capture inbox claiming a transcript dropped in an inbox folder (use the meeting inbox folder below); files outside the vault (drag them in first).

### The meeting inbox folder (2026-12-15)

**Inside an inbox folder (2026-12-28).** The folder may stand strictly inside an inbox folder (not be one or hold one), and never touch a folder the app writes to
(the import folder may be the inbox around it). While it is on, its files belong to the meeting reader alone: every other reader of new inbox files asks
`core/inboxScope.ts` (capture inbox and its link offer, sweep, notes to file, waiting page, held notes, Plaud link, quick task, menu). **A new reader of inbox files
asks it too.** Off, nothing changes. Moving or renaming the folder in Obsidian carries the setting and the journal's paths; the switch stays on, since it is the same folder.

One synced vault folder (`meetingInboxFolder`, default `Meeting inbox`). A phone recording or an exported transcript put there becomes a meeting note on the importing computer, through the same journal, consent, claim, corrections, writer and rename. Its own switch, `meetingInboxEnabled`, default off: off, there is no timer, the folder is not listed and nothing is written. On, it also needs automatic processing with its consent and this computer importing. **It does not need `meetingTranscriptImport`**, which governs only the command and the right-click item; turning on one does not turn on the other.

- **Where it may be** (`meetingInboxGate.ts`): not protected, not kept out, not a `sweepInboxFolders` entry or holding one, and no overlap either way with a folder the app writes to (inside an inbox folder: above). It is judged at every look, so a later change to any of those settings stops the intake by itself.
- **One look a minute** (`meetingInboxScan.ts`, an `IntervalJob` in `PlaudRuntime`). A file must have the same size and modified time at two looks, and its size and time are checked again after it is read. An old modified time proves nothing, because sync tools keep the one the phone wrote. At most 20 files are read per look; one that cannot be read (still downloading) is tried again after ten minutes and does not hold up the others.
- **Each content once.** A file whose sha256 any journal entry already has is known: a copy, a re-drop, a recording Plaud already imported, or one whose note the person deleted. The record also keeps the file's size and time (`inbox`), so an unchanged file is not read again after a restart.
- **The other way round too.** Importing a Plaud recording whose bytes already have a meeting note from this folder is refused before anything is written (`plaud-in-meeting-inbox`, in `ProcessingRuntime.onImporting`). Once that note is deleted the import is allowed. Only identical bytes are recognised: the same meeting recorded by another app, or re-encoded, is a different recording.
- **The source is only read.** It is never moved, renamed, edited or deleted by the pipeline, and the note embeds it where it is (only the [recording clean-up](#the-recording-goes-to-the-bin-after-filing) bins it, after filing, when the person has it on). A file another note links to is left to that note (`meeting-inbox-in-use`).
- **A recording's claim** (`inboxRecording.ts`): entry `importing` → claimed note in the Plaud import folder → entry `queued`. The queue never runs an `importing` entry. `settleInboxClaims` settles an interrupted one (the app closed, a save failed) at start and before each look, against the live record: the note with its meeting id is there = `queued`, no such note = dropped, unreadable = left alone. The key is `ia_` and 32 hex characters of the sha256. **Identity is the key, never the `inbox` field**: an older version that saves the synced record drops fields it does not know, and `reconcileImports` must still skip the entry.
- **Incomplete file.** A recording claimed while it was still arriving, and not transcribed yet, gives its note and meeting id to the complete file. The check that the queue is not working on it and the save have no await between them. Once there is a transcript, new content under the same name is a new meeting.
- **A settings change mid-look stops it.** Each look carries a key of everything that decides intake, compared again after every read and immediately before a claim. A changed key also clears the refusals; which ones were already announced is remembered separately, so a settings edit does not repeat notices.
- **Transcripts** go through `importMeetingTranscript` unchanged, under the inbox's permission.
- **Limits:** one file is one meeting (a recording split by the phone makes several notes); the file name needs to be free of `[ ] # ^ |`; 200 MB for a recording, 20 MB for a transcript.

### Plaud's own transcript (2026-12-15)

`meetingUsePlaudTranscript` (default off): when Plaud has already transcribed a recording, the note is made from that transcript and no speech provider is asked. Off, the pipeline has no way to ask Plaud (the `plaudTranscript` port is absent) and every step is as before (`tests/meetingPlaudTranscript.test.ts` pins the call order and the file bytes).

- **Where.** In `transcribeRecording`, after the recorded and the half-published transcript are looked for and the note path is allowed, and before the audio is read. The fetch comes before any write. Then the same transaction as for audio: intent, file, `transcribed`. A crash after the file is adopted without asking Plaud or a provider. There is no journal change; the file says `aio-transcript-source: plaud`.
- **Fallback.** No transcript, an unreadable one (`parseTranscript` takes it whole or not at all), one that stops more than two minutes and a fifth of the length before the end of the recording (`coversRecording`: Plaud may not have finished it), signed out, a timeout: the audio is transcribed under the consent already given. A vault or journal fault is an error, not a fallback, so a write problem never causes a paid transcription.
- **No waiting.** Plaud is asked each time a recording reaches transcription, so one that arrives later is used by a retry or by **Start transcription over**. Once a transcript is on record it stays. A recording with a split plan finishes its parts. A meeting inbox recording (`ia_` key) and an imported transcript (`tx_`) have no recording in Plaud, so it is never asked for them.
- **Consent.** The text goes only to the LLM, behind the queue's guard and `checkEgress('llm')`.
- **Speakers** (`plaudTranscript.ts`). Names set in Plaud are kept; `Speaker N` labels go through the naming step. A label counts only when most lines have one, and only when it is a plausible name or comes back (`Reminder: call Bob` stays speech). Named people join `meetingKnownPeople` as for an imported transcript. Text is made inert like an imported transcript's.
- **One fetch at a time**, so the two Plaud commands the plugin allows at once still leave one for the picker.
- **Import mode.** The audio is still imported (the note embeds it). In import mode `auto`, a recording that has a Plaud transcript becomes a plain transcript note for the capture inbox and never enters this pipeline; use `audio`.

### Names before the summary (2026-12-15)

`meetingNamesFirst` (default off, turned on per computer). On: a meeting with nameless speakers (or no labels at all) waits after transcription until the person says who was there, so the title, the glance, the minutes and the owner headings are written with the right names. Off: the order, the bytes and the calls are as before (`tests/meetingNamesOffPath.test.ts`, a golden file that is never recaptured).

- **The hold has no time limit.** It is the journal entry itself: `stage: 'kept-out'` with `code: 'meeting-names-waiting'`. It survives a restart, blocks no other meeting, costs no provider call, and only an answer moves it. Turning the setting off does not release it. An older version reads it as a kept-out meeting and leaves it alone.
- **The note says it waits** (2026-12-22, `namesWaitingBlock.ts`; part of `meetingNamesFirst`, no setting of its own). A held recording's note gets one owned block `<!-- aio:names-waiting -->` right below its title: "Transcribed. Name the speakers to get the summary." and a **Name the speakers** link, `obsidian://ai-organiser-name-speakers?vault=…&meeting=…` (registered in `noteLinkHandler.ts`; it opens the naming window for that meeting's note only, survives a rename, and opens nothing for an id the names service does not know). It is written when the entry enters `meeting-names-waiting` (the queue's `held` hook) and, for meetings already waiting, once at start: the entry's `namesLine` flag is what makes it once, so a line the person deletes stays deleted. The flag is cleared only once the line is seen to be gone (at the latest at the next start), so a removal that failed or was cut off is done at the next start. Writes and removals run one at a time, and a write is refused once the entry no longer waits. It goes through `applyNoteEdit` with the baseline check and `notePathAllowed` (protected folders). It is removed when the meeting is answered (`ProcessingRuntime.release`), by the summary write (`planWrite` sets it aside, so the note still counts as an untouched import), and by the hand-off and its interrupted-release repair (`stripClaim`). Off: no block is written, and a note without the block comes back as the same string (`tests/meetingNamesWaitingLine.test.ts`, with the golden off-path test unchanged). The text names only what the person does.
- **Three answers.** *Confirm* (`named`): the people ticked and the labels given, kept and counted. *Skip* (`labels`): the note says `Speaker N`; nobody is kept. Once a name is chosen or somebody ticked, Skip keeps that and confirms it (`named`), only the speakers without a name stay `Speaker N`, and it is not offered when all are named. *Use suggested names* (`suggested`): exactly the names listed at the button; they are put in the note but nobody is kept or counted. Once the person has named a speaker or ticked somebody, the button answers nothing: it fills in the speakers without a name and the window waits for Confirm, so a choice is never dropped. A suggestion never fills a slot by itself.
- **The journal decides, the files inform.** The importing computer alone writes the note. The answer it wrote with is in a receipt in the plugin data folder (`meetingNamesService.ts`), compared with the answers on every read: a later change on another computer shows as **New names for a finished note** with **Rewrite the note**, never as a silent rewrite.
- **People files** (`people/peopleFile.ts`, `meetingPeople.ts`, `meetingPeopleStore.ts`): `aio-people-<12 hex>.md` in the plugin's folder, **one per computer, and a computer writes only its own**. Reading combines them (`combinePeople`), the same result whatever the order of arrival. A removed person stays removed (a tombstone); a merge and a rename are records, not edits to other files. Conflict copies of any sync service are read as more files. The content is encoded so that search, chat and AI tools do not read names; it is **not encryption**, and the settings text says so.
- **Nothing depends on a sync service.** No setting names one, no file is expected to arrive, and a missing or unreadable file is said and never read as "nobody". With no sync, each computer has its own list. Two different answers for one meeting are shown side by side; the same answer twice is one.
- **Every reader of vault files leaves people files out**: `tests/peopleFileReaders.test.ts` lists each `getMarkdownFiles` / `getFiles` call site. A new reader must be added there with a guard (`notPeopleFile`) or a reason.
- **The order of people** (`orderPeople`): present in the chosen folder's recent meetings first, then everywhere. Only confirmed presence counts. The order does not change while the window is open, and no count about a person is shown, sent or exported.
- **Speakers are identified by the transcript** (`speakersKey`): an answer is for the labels it was given for. A new transcription makes the old answer ask again (`meeting-names-transcript-changed`) instead of naming the wrong voice. The transcript file keeps its numbers.
- **Skip all** writes in groups of 25 and checks the size before each write; one that changed meanwhile is left waiting and counted.
- **Not voice matching.** A person has a stable random id and names, nothing derived from sound.
- **Regenerate** keeps the names (it reads the answer again) and, when a speaker has another name now, moves that speaker's actions.
- **Correcting a finished note moves its undecided actions** (`people/relabelActions.ts`, pure; `moveActions` in `meetingActions.ts`). The lines move as they are, ids included, with what is indented under them. Whose an action is comes from `written[id].speakersOf` (action id to speaker label) and `written[id].filed` (the names each speaker's actions were filed under). An action under a heading that is none of those was put there by the person and stays. An action with any decision stays. What nobody can place (a heading from before this feature, an action of two speakers who had one name) is asked in the window, with **Leave as it is** as the default; the answer is kept in `speakersOf`.
- **Correcting and sending cannot overlap.** The note is written inside `MeetingActionsService.relabel`, in the same one-at-a-time lock as every send, dismissal and opening of the review. What may move is checked in the edit's `recompute`, against the note and the decisions as they are then. If an action that was shown as moving was decided on or changed, nothing is written (`meeting-names-actions-changed`) and the generated text is kept for the next try, so no model is asked twice. A review window opened before the move is refused and reads the actions again (`relabels`, in memory). So is a send, dismissal or "not mine" on an action decided in another window since this one read it (`decidedSince`): nothing of that press is written. Actions are not moved in a note that is kept out (protected or excluded from the sweep), as a remake writes nothing there; keeping the names answer alone still works. Where the actions are reviewed on another computer, or the decisions cannot be read, the summary is written and no heading changes. When no computer reviews actions yet, the one that moves them becomes the reviewer.
- **Who was there, before the import:** a ticked meeting in the recordings list has an optional **Who was there?** (`MeetingPresentModal`). It is saved as a `planned` answer with the new `meetingId`. It ticks the people in the naming window and helps the spelling; it is no answer, so the meeting still waits. If it cannot be saved, the import goes on. In the automatic mode a recording that Plaud already transcribed has no place for it; its row says so (`presentUnused`).
- **Spelling help** (`phraseNamesWith`): while the setting is on, the people who were there, then up to 100 kept people **sorted by name** (so a request does not show whom you meet most), then the list from point 6, without repeats, at most 250. It is worked out once per recording. A split recording stores the **ids** of those people in its snapshot (`phrasePeople`; the journal is in the settings file, where no names of kept people belong) and uses them for every part; if someone on it is removed or renamed, the list from point 6 changes or the setting is turned off, the remaining parts are refused as for any changed setting. With the setting off the list is as before.
- **After a name, the next speaker.** Naming a speaker for the first time chooses the next one without a name (after it, then from the top), says it and scrolls to it; with all named, nobody is chosen. Changing a name moves nowhere. A click with nobody chosen only says the person was there, so the line above the people always says where a click goes, and *Someone else who was there* stays one click away. Beside Confirm the window says which speakers still have no name.
- **Suggestions follow the invite** (`people/suggestName.ts`): a full name or a first name one invitee has gives their full name; several are a choice; a name that is not on the invite is asked about. Only a sure one is filled in by *Use suggested names*. A fuller invite name for a kept person is written for that meeting (`PersonRef.full`, `fullerName`) without renaming them.
- **The invite** (`InvitePanel`, at the top of both windows): a pasted or dropped list, or a screenshot of it, several adding up. Text is read in code (`people/inviteList.ts`: Outlook and Teams lists, and the tracking pane with counted headers, `Surname, First`, role lines and initials circles; rooms, groups and lists are not people). A screenshot goes to the person's AI model through the picture reader of meeting documents, only on the button that names the recipient, after the same consent check as text (`llmAllowed`); it is held in memory only. Every name is shown with what it matched before anything is kept, and no new person is kept by the list itself. **Invited is not present**: invitees are offered first under **On the invite**, nobody is ticked, and **Tick all as there** leaves out only those who declined. An answer on the invite is information: nobody is marked absent for not answering. Confirmed invitees (names and ids, never addresses) and names still to check are in this computer's local storage (`inviteStore`) until the meeting's names are settled, at most 60 days and 200 meetings.
- **One name written two ways** (`people/personName.ts`, used by the invite, suggestions and typed names): `Surname, First`, the same two or more words in another order, case, accents, titles and bracketed additions. A person kept by first name only is **offered** the invitee's surname (through `renamePatch`, the old name an alias). Two with one first name, or one letter's difference, are a question. Another surname is another person. The stored key is still `sameNameKey`.
- **The invite and one recording** (import only): its people go first in the spelling help, and `JournalEntry.maxSpeakers` = invited or there, plus 2, within 2 to 35, is the speaker cap of that recording's requests (`DiarizationOptions.maxSpeakers`, also pinned in a split's snapshot). The setting is unchanged; without a list nothing differs. MAI takes no cap.
- **One person, several speakers:** beside the chosen speaker stand the people who have a speaker already, and how many, one click each. No automatic "same person" guess.
- **Typing the name at the speaker** (`SpeakerNameField.ts`, `people/nameSearch.ts`): the chosen speaker has a field with a few likely people under it: those ticked as there without a speaker, then the invite, then the folder's regulars. What is highlighted is what Enter picks; then the focus is in the next unnamed speaker's field. The search ranks `exact`, `start`, `inside`, `close`. **A close match (a typo, a doubled letter) is only a suggestion:** Enter never picks it unless it was highlighted, *Add* stays, and the search decides nothing about who is the same person. There is one search field at a time: at the speaker, or over the full list when nobody is chosen or people are being edited.
- **Surfaces:** `MeetingNamesModal.ts` (one window for all), the status bar item, the top of the recordings list, the first group of the process view, the `name-meeting-speakers` command and right-click item, and the People list in the settings (`meetingPeopleList.ts`). They hold no rules: everything goes through `MeetingNamesService`.

### Long recordings (split, transcribe in parts, stitch)

- **Admission is bytes first, then duration.** A diarized recording at or above `minBytesForLimit` (limit seconds x 1000 bytes) is probed with FFprobe. The limit is Azure's documented 5 h (`speechLimits.ts`); one more than 5 minutes short of it goes **whole**, so each person keeps one speaker number (where nothing can split, anything under 5 h goes whole). A longer one is cut into **as few overlapping parts as possible** (10 min overlap, so far more speakers are heard on both sides of a join; at most 2 in flight, 6 h total). A failed probe leaves the recording to be tried whole. Mobile and no-FFmpeg get their own guidance codes. `TranscribePorts.long` absent = the old bytes-only path, byte-identical.
- **A whole recording refused for its length is split in the same run** (`isAudioTooLong`): parts of at most 2 h, the consent asked for the split route, the plan journaled before any part.
- **A whole recording the service took too long over is cut in two in the same run** (`isSpeechTimeout`: 408, 504 or our own limit, code `plaud-process-transcribe-timeout`). Only over 2 h (`CUT_AFTER_TIMEOUT_SEC`), with FFmpeg and a known length; the halves go one after the other (`split.oneAtATime`), to the same recipient and model. There is no second whole try: measured in December 2026, a recording of 4 h 49 min took under 3 minutes alone, but each of three sent at once ended in a 408 after 11 to 14 minutes. A shorter recording, or one that cannot be cut, keeps its retries. 401, 429 and a lost network never lead to a cut. A half that times out is tried again alone, never cut again. The recordings list and the naming window say that a recording was cut, because one voice may then have two labels.
- **The plan is journaled before any part is sent** (`entry.split`: parts, overlap, the pinned recipient and model, finished parts with the hash of each stored result). A resume uses the stored plan and re-checks the stored recipient against consent; it never re-plans. Finished parts live in `plaud-processing/<meetingId>.part-<i>.json`; a part that no longer hashes is transcribed again, a storage fault is an error. **Start transcription over** (`ProcessingQueue.restartTranscription`) drops the plan; it is the way out of a split whose recipient or model changed.
- **Stitching is pure** (`speakerStitch.ts`): word-anchor alignment in the overlap, then segment pairing, then an injective speaker mapping that needs share >= 0.7 and >= 3 s matched speech. An unmatched speaker stays separate and is counted, never guessed; a join without an anchor falls back to time and may repeat one segment. The bounds on what is compared grow with the overlap (per minute). The count and a one-line summary go in the transcript frontmatter (`aio-transcript-parts`, `-stitch`, `-stitch-counts`) only for split meetings. A plan journaled earlier keeps its own part length and overlap.
- Parts are cut on demand from one re-encoded copy (64 kbps mono MP3) in a temp directory that is always removed; a cancelled FFmpeg is killed and awaited first.
- **Not built (recorded debt):** the glossary and the max-speakers setting are read live per part (the consent check pins recipient and model, not those); the diarized-WAV fallback of `transcribeProvider` applies to whole recordings only. That fallback (`readableCopy`) sends what the speech service cannot decode, Plaud's Opus among it, as a WAV; when the WAV would be over the upload limit (from about 1 h 49 min) it sends an MP3 made by FFmpeg, and a passing fault is then retried, never settled for without speakers.

- **Classic is frozen.** Its prompt and rendering are pinned byte for byte to a golden file (`tests/meetingGlanceClassic.test.ts`); the sections path is a separate prompt and renderer, never a fallback that fakes a v1 glance.
- **Sections are grounded or dropped** (`glanceSectionsParse.ts`): every section time must be within 60 s of a transcript line; a number in prose that the transcript never contains drops that field; a figure grounds as a whole quantity (signed number, scale word, unit or currency) said within 60 s of its own time (inherited from the section only when it gives none). A quote card is never made any more (2026-12-16: without its context nobody who was not there could use it); a stored one still validates and renders. Every string is made safe (no line breaks, owned markers, block ids, structure, embeds, links, HTML, bold runs) and `isGlanceV2` re-checks a stored file without changing it; a file that fails is regenerated.
- **Times past the first hour.** A model drops the hour when `50:39` and `1:50:39` stand in one text. `stampsFor` (`transcriptFile.ts`) gives every line its hour once a recording passes one hour (glance, voice note and whole reading; shorter ones keep the same bytes). A section still given under one hour moves to the same minute of a later hour only when at least two more of its shown words were said there; a figure only when exactly one later hour has the quantity.
- **Nothing is cut so that it reads as whole.** The prompt asks for shorter headings and figure values (`SECTIONS_ASKS`) than the stored bounds allow. Longer text ends at its last whole sentence or with an ellipsis; a figure value stops at its first clause or the figure is dropped.
- **Detailed minutes** lose the title they were generated with (the imported file's name, `withoutMinutesTitle`) and header fields that are only `TBC` (`defuseMinutes`).

### A note made during the meeting, and files dropped into the meeting note (2026-12-23)

Part of `meetingDocuments`, no setting of its own; off is byte-identical. One window, **Add to this meeting**, takes everything around a
meeting. Code: `meetingPipeline/join/`, `ui/components/JoinSection.ts`, `ui/meetingFilesLine.ts`, `commands/meetingJoinCommands.ts`.

- **Which note** (`placeholders.ts`, pure; one rule for the hold, the suggestions and the day window): the times in the names of its pictures and
  handwritten pages, then the time between begun and last change that lies in a call, then nearness; 10 minutes before to 60 after, last 14
  days only. A creation time later than the change or than a picture in the note is an arrival by sync and does not count. A note begun within
  5 minutes before a call is for that call. `sure` = every time there is points to one call. Embed links are followed, never a folder. No file
  is read. A recording known by its day alone gets a note of that
  day, only when no timed recording fits. It is only ever a suggestion; nothing joins without a click. The answer is one property in the note, `aio-for-meeting`.
- **Start and done** (`meetingJoinCommands.ts`), one press each and the same words on every device: **Start a meeting note** (side bar, command)
  makes a marked note in the first inbox folder, named by the time, and the name counts as the time it was begun. **Done: this note goes to a
  meeting** (a check mark in the note's header, the menu, the command) marks the note and says how many of its pictures are on this device and
  how many are still on their way; on a computer with a recording it fits, it asks which meeting at once.
- **The hold** (`meetingHold.ts`): a suggested or marked note is left alone by the capture inbox (skip reason `for-meeting`), the sweep and
  filing until the person decides, and it is always listed on the waiting page, on a phone too. A note the keep-out rules cover is neither
  shown nor held. **A new reader of inbox notes must ask `heldForMeeting`.**
- **Joining** (`joinNote.ts`), in this order, each step repeatable: the body goes whole, as typed, into My notes between two marks that hold
  its hash; the open tasks go into the note's actions (identity: the meeting and the words, so a second try adds none); both are read back;
  only then does the note go to the trash, and only while it is still the text that was read. There is no journal: the placeholder stays
  until all is in. A summary not made yet takes the tasks at its first write (`typedTasks`); joins and that write take turns (`perMeeting`).
  Undo makes the note again first, then takes back only what nobody touched since.
- **A handwritten page** (a picture named by the sketch pad, or any picture the person says is one) is the person's own words, not a slide: read
  to text (`buildHandwritingPrompt`; `[unreadable]` instead of a guess), shown beside the picture to correct, and only then written with the page
  into My notes as typed lines are, its tasks among the actions once (`usePage`: words first, then tasks and the page's name in one edit). A
  page used again takes the place of its own part while nobody edited that part. A page written on after it was used is offered again on the computer that used it.
- **A picture that was written on** (`… written-<ms>.png`, see the sketch pad) has two times, the picture's and the writing's; the one that
  lies in a call counts. It stands for its original: only the copy is offered, and where the original was used, the copy takes its part's
  place unless the person worked in that part. It is read as a slide, with the handwriting on lines that start `Written by hand:`.
- **Late pages** (`latePages.ts`): pages and pictures of the last 14 days that no note shows and no meeting note names, whose name puts them
  in a call. They are offered with the files not used yet, and on one line of the waiting page; never joined without a click. An ordinary
  picture is offered only when a note joined that meeting on this computer and the picture was not there then. What this computer remembers
  (`joinMemory.ts`: joins, pictures lying about, pages used) is in local storage for 14 days; losing it loses an offer, never a word.
- **A note that a sync brings back** (`cameBack.ts`) is known by its place and its words (half of the shorter one's telling lines), held at
  once and offered to its meeting. Joined again, nothing new only trashes it; more words take the place of its part while that part is as
  written and loses nothing by it; else only the new lines go in as a part of their own. A new note of the same name is let go.
- **The day in one window** (`MatchNotesModal.ts`, `matchNotes.ts`), from the waiting page with two notes or more: clear pairs filled in, the
  others a question, one button. Words (title, invite, first five minutes said) are compared here only, on this computer, and only choose what
  is offered first. A note is never split over two calls. Nothing is sent from it. Only the last join of a meeting can be undone.
- The names window says which files and pages are not used yet, so the first summary has them.
- **`aio-update`** in the meeting note says its summary has not read what was added. A remake takes off only the mark it started from.
- **Not used yet** (`fileStates.ts`; only while `meetingNoteFunctions` is on, because without it no summary reads them): files embedded in the note or in its My notes that no property names. `aio-other-files` lists those used
  another way or left out by the person. The quiet line under the title offers them; it is drawn, never written. A file dropped into a part the
  app writes moves below that part when it is written again (`keepEmbeds`).
- **What a file is**: a picture with an attendee heading and at least two people goes to the invite as pending (`attendeeText.ts`), nobody is
  ticked or renamed. Agenda and task list as below, anything else is read with the meeting. One click changes a guess.
- **The press is the consent**: the line and the join button name who reads the files. The window sends by itself only for that same provider,
  only plain context, and never a picture while keep-out words are set.
- Text files (`.txt`, `.md`, `.csv`) are read here (`textReader.ts`); a note the app owns is refused. `.xls`, `.heic` and `.gif` are not read:
  the window says what to save them as. A file from outside the vault is copied to the attachment folder when it is sent.
- On a phone the note can be made, marked, opened and let go; joining needs the desktop.
- **A slide is not read for its structure.** Tested on two meetings (2026-12-23): numbered rows helped where the talk names rows by number, and
  a spoken action was lost in the other, so documents still help with names and figures only.

### Slides and documents as meeting context (2026-12-16)

Setting `meetingDocuments`, default off, desktop only. **Add to this meeting** (command, right-click on a meeting note, or
"Documents: Add" in the names window) takes PowerPoint, Word and PDF files, a downloaded Google Slides or Docs file, or pictures
(PNG, JPEG, WebP, and a screenshot pasted with Ctrl+V), or Excel workbooks (`.xlsx`), and puts
into the note only the extracts that were spoken about and that the person ticked. Code: `meetingPipeline/meetingDocs/`,
window `ui/modals/MeetingDocumentsModal.ts`.

**What the window says** (`tests/meetingDocWording.test.ts`). The line before Send is the consent text: one sentence that names every kind of
thing sent (file text, sheet rows, pictures, the text read from them, the transcript; for a shared task list also task names, the note's open
actions and speaker names), with "This is a long meeting, so it may take a few minutes." when the transcript goes in parts. The request
count and how often the transcript goes out are folded under **Details**. Progress counts one step at a time, each with its own total
(reading pictures, comparing, the agenda; for a list: its picture, comparing, checking), never the run's total beside one step's name.

**What is this?** (`tests/meetingDocPictureAgenda.test.ts`). One control per file: "Meeting agenda", "Slides or another document"
(default) and, with `meetingTaskList`, "Our team's to-do list (Planner or Excel)". A spreadsheet is never the agenda. Only one file is
the agenda; choosing a second moves the choice. A file whose name says agenda is preselected. A picture is judged from the text read
from it, in code with no request (`meetingDocs/pictureAgenda.ts`): at least three numbered or timed topic lines, and never a table of
figures. That is decided before any comparison request, so an agenda picture costs no extract comparison. With Read the whole meeting at
once off, the window then stops to show the choice before it compares the agenda itself.

**The note is made again after Add** (Read the whole meeting at once on). A deck, report or PDF of the vault and every read picture are
named with the meeting (`aio-agenda`, `aio-documents`) and the Regenerate path runs, which keeps actions, ticks and hand edits. A picture
is never saved: what is named is the app's own document file with the text read from it (`meetingDocs/pictureFile.ts`; only a whole,
unchanged file of this meeting is accepted, and keep-out and protected rules apply). A picture that is not the agenda is read for names
and figures only, never pointed to or copied. If the remake fails, the naming is taken back; when the meeting still waits for its speakers' names it stays, for the first summary (`undoNamed`, only
while the note is unchanged) and the window says the note was not changed. The window says before the press that the transcript is sent
again. A picture that was added earlier has the same choice under "Already in the note"; choosing the agenda there renames its link,
sets the frontmatter (`changeRoles`) and runs the same remake, without reading the picture again.

A picture captured as "Screenshot …" or "Pasted …" is linked by the title read from it (plus "agenda"), else "Agenda" or "Picture n".

Invariants:

- **The summary never sees a compared document** (files read with the meeting are the stated exception, below). The comparison sends document text and transcript passages and gets back pairs of ids only;
  the note's extract lines are copied from the file, never written by the model.
- **Nothing is sent before Send**, the window names the recipient, and a changed recipient, transcript or privacy rule drops the run.
  Keep-out words, protected and excluded folders are checked on file paths, text and text read from pictures.
- **Text read from a picture is labelled as such** and shown beside the picture before it can be added.
- **The documents part** is headed "Agenda check" only when an agenda was checked, else "Documents" (`retitle`; an older heading
  still parses, and a part changed by hand is never rewritten). It stands after Next steps and before
  the minutes block (`above: MINUTES_OPEN`), in the brief and the classic layout, and says only two things: for an agenda, one line per point the meeting
  did not cover or settle ("<point>: discussed, nothing recorded (mm:ss)", "<point>: not discussed", "<point>: not agreed", "<point>: not clear" when the one reading could not tell), taken from the
  point-by-point agenda comparison (`agenda.ts`); and one link line per document, "<clean title> (2 pages)" (`agendaCheck.ts`: file name without extension
  and without a copy suffix like " (1)"), to the document's **own file** beside the meeting's transcript (`Agenda (a1b2c3).md`, `aio-document-of`, written
  by `saveDocumentFile`, the one write port, which creates it or rewrites it only while it still is the app's own). Everything else the note used to carry (page
  extracts, "Possibly meant at" quotes, the coverage line) is in that file, with a `Source:` link back to the file in the vault; nothing explains itself in the note.
  A point that Decided or Still open already say (`reflected`: the exact normalised text of one line there, whatever the point's state) gets no line. The lines open with one count, "9 of 14 agenda points settled" (`settledCount`: settled or taken on, over the points with words of their own; 2026-12-21); when every point was settled or taken on the one line is "All agenda points were covered." instead (never while a point is not clear). A point an item names keeps the point's own checked time in the agenda file when none of its items has one; a document that
  is no agenda has the link alone. The sidecar is written before the note edit, and a failed save changes nothing (`meeting-docs-file-not-saved`).
  **An agenda named with the meeting goes here too** (2026-12-21): while Add documents to this meeting is on, every write of a note whose
  frontmatter names an agenda (`aio-agenda`), the first write from the queue (a meeting that waited for names included) and every remake,
  writes that agenda as its part of the Agenda check, with the same lines, file and rules (checksum, a hand-changed part is refused with
  `meeting-docs-block-changed` and told, the file is saved first, protected folders refuse). The points are read with the file's checksum,
  name and pages (`readAgenda`, `AgendaRead`), and the part is written only while the file still has that checksum; an agenda that
  changed meanwhile writes nothing and is told (`meeting-agenda-changed`: make the note again). What became of each point travels with the
  generated content (`agendaCheck` on the meeting content, kept in its sidecar), so a write of kept content (the queue after a restart, the
  retry of a remake refused because an action was decided meanwhile) writes the same part. Points that come without their read keep the agenda line.
  Documents turned off between making and writing: the queue makes the note again under today's settings (`MADE_FOR_OTHER_SETTINGS`, the agenda
  then in the note the old way), a remake does not reuse such kept content, and a remake made while they were turned off is written and the
  person is told (`meeting-agenda-not-shown`); the agenda is never lost without a word. The queue's write hands the part its run's own signal.
  A carried risk keeps the time its words were found at (`riskTimes`, by the risk's id; a risk of a reading has none), as decisions do. The states come from the meeting's own
  reading, not a second call: `meetingAgendaPoints` (`agendaCheck.ts`) takes the strongest item the reading tied to each point (decided, told or
  dropped = settled; an action = taken on; put off, open, a proposal or a risk = not agreed, since a risk tied to a point was discussed and is not
  resolved). A point no item names takes what the same reading said of the point itself (2026-12-21): only while the Agenda check is used, the
  whole reading is also asked, of every agenda point, whether the meeting talked about it and the time stamp where it took it up
  (`AGENDA_POINTS_SECTION`, the `agendaPoints` prompt option, which also asks the reading to tie an item to the most specific point under a
  heading; absent, the functions prompt is byte for byte as before, pinned by a test). The runtime passes how many points its own agenda has
  (`agendaPoints: n`), and `agendaSaidOf` keeps an answer only where it can be checked: a point from 1 to n (never the agenda the reply
  echoes), its first answer only (a first answer that cannot be checked is still the one, and a later one never stands in), and a time that is a stamp of a transcript line (`SettledMinutes.agendaSaid`). Talked about with such a time is
  "discussed, nothing recorded (mm:ss)" (state `discussed`, heading "Discussed, nothing recorded" in the agenda file); not talked about is
  "not discussed"; only a point the reading said nothing usable of is "not clear". It is made from the checked reading in every minutes style.
  **A heading is settled by a settled point under it** (2026-12-22): the reading ties an item to the most specific point, so a heading point
  ("Ordering") with no item of its own whose words all stand, as whole words, in a longer point that its own items settled ("Switch the
  ordering screen off in the live shop …") is settled too. Only a settled point covers another, a point with an item keeps its own state, and a
  point the reading said was not talked about stays "not discussed".
  **A point's label is its own words, never cut mid-line**: `clausePoint` (`meetingFunctions.ts`, 80 characters in the check, 60 elsewhere) keeps
  the whole point when it fits, else ends at its first clause break or at the last whole word, never on a word that leaves it hanging ("and",
  "of the") and never with "…"; the agenda file has the point whole.
  The remake then draws no agenda of its own (no `## Agenda`, "Agenda by point", `**Agenda:**` line or agenda file in the Documents line); the reading
  still gets the points so it can tie its items to them. The part is written after the note (`agendaFromMeeting`, `writeAgendaCheck` in the runtime);
  a failure leaves the note as written and is told. With the documents off the agenda renders as before.
  **Earlier notes** keep their markers (`aio:meeting-docs`, `aio:meeting-doc`), so they still parse. A block of an earlier version (its heading and sentence
  are `EARLIER`, and no part changed by hand) is converted by `convertEarlier`, never silently: at **Make the summary of this meeting again** (`regenerateMeetingSummary`, which
  every remake button reaches, among them the one of Update this meeting note and of the parts window) through `MeetingDocumentsService.upgradeNote`, and when a
  document is added in **Add to this meeting: documents**. Each old part's whole body goes to its own file first; an old part of an agenda check (states under
  "Settled", "Still open", "Not discussed") gets its lines, any other old part (extracts, the first version's callouts) only its link, because no comparison
  is kept to make lines from; it is made again by adding the agenda to the note anew. A block the person changed is left as it is. Off: nothing is read,
  written or converted (`tests/meetingAgendaCheck.test.ts`). The Word export lists this section as the person's own text, as it did the documents part.
  Round 3 rules: the checksum rule is chosen **per part** by its own format (an old part opens with its own `###` line; today's has none),
  never by the block's heading, and a block with an old part keeps its old fixed lines until the last old part is converted; any update
  converts every untouched old part in the same write, after the files are saved (a part about to be replaced keeps the file just written).
  The "reads the same" check is exact for every state, after dropping a leading `>` (callout) and bullet and ignoring case and
  punctuation, but **keeping `+`, `-`, `%` and digits**. A document file's `aio-document-sum` covers the whole file except its own line,
  frontmatter included, so an added tag or property marks it edited (the writer then uses `(2)`). The reading's reuse fingerprint holds each
  document's path, kind and a checksum of its text (`documentKeys`), not only its words.
- **The documents block is owned** (`aio-docs` markers with a checksum per part). A broken or hand-edited block is never
  overwritten. Regenerating the summary sets the block aside and puts it back; with the setting off the writer is byte-identical.
- **Read pictures starts ticked**: the plan's picture test passed with azure-claude, claude-sonnet-5-5 (no wrong number, 2026-12-16).
  It speaks for that model only; the guard for any other is the picture shown beside its text.
- **Charts are given in full or counted as not read** (a bubble chart is not read). A number format's applying section decides
  percent; one that cannot be read leaves the stored value.
- **Off means absent**: no command, menu item, picker row or names-window row (`shownWhen` on the action;
  `tests/meetingDocOffSurfaces.test.ts`, `tests/meetingDocOffPath.test.ts`).
- A Google link is only turned into a download address the person opens; the plugin fetches nothing from it.
- **A picture is one document**: one place, one picture part, read by the same picture reading, asked alone. It needs a model that
  reads pictures. Its rows are asked for one per line and written to the note one per line. The spoken-about rule holds: without a
  link nothing of it is written.
- **Small text stays readable** (`meetingDocs/picturePieces.ts`): a screenshot is made at most a quarter smaller; what still does
  not fit goes as up to 8 overlapping pieces, further columns starting with the left edge again. More is refused as too large.
  A text that is not whole (over 4500 characters, the model says it left something out, or its answer was cut off)
  says so.
- **A pasted screenshot is held in memory only**, like a file outside the vault it is never written; the note names it by date
  and time without a link.

- **A spreadsheet** (`meetingDocs/sheetReader.ts`, cells from `spreadsheetService.readCellSheets`; this replaces plan decision D12
  for `.xlsx` only): a visible sheet is a place, a row is a part and its own tick, written as `heading: value` as the sheet shows it
  (a system short date is written year first). `Part.cells` keeps the values under their headings, a real date as `YYYY-MM-DD`;
  `Place.sheet.complete` says whether every visible row and column was read. Hidden sheets, rows and columns are left out and
  counted. Limits (1000 rows and 50 columns a sheet, 10 sheets, 500 characters a cell) are said, never cut silently; lines above
  the heading row are not sent; the heading row is a guess (the first wide row of words), so the window shows the column names. **Every read row is compared** (pieces of rows times parts of the talk; too many is refused). A row
  with a keep-out word is taken out before anything is sent and counted.

- **An agenda** (the "Meeting agenda" choice; not for spreadsheets): no extracts are copied. With Read the whole meeting at once it is
  named with the meeting and the remake reads it; otherwise the window compares it:
  One request with the whole talk asks per point "settled", "taken on" (someone does it afterwards), "open" or "not discussed" (`agenda.ts`). Code keeps only words that
  stand in the agenda, and any of the first three without a passage is "Not clear". The check is one model reading, and says so.

Limits: `.xls`, `.xlsm`, `.csv`, SharePoint web links, Microsoft Planner itself, HEIC and GIF pictures and adding from a phone are not supported;
tasks on a board are matched with what was said only as a shared task list (below). A pasted screenshot cannot be opened again from the note. Obsidian's hotkey list still shows the command's name
while the setting is off.

### A shared task list compared with the meeting (2026-12-16)

Setting `meetingTaskList`, default off, shown under `meetingDocuments` and working only together with it (`meetingTaskListOn` in
`plaudGate.ts`). In **Add to this meeting: documents** an Excel export or a screenshot of a team's list (Microsoft Planner or another
tool) can be taken as a shared task list: the third answer to **What is this?**, "Our team's to-do list (Planner or Excel)"
(chosen for a file that looks like a Planner export). Every open task is then compared with the talk, and the note gets a block that says what to
change in that tool. The plugin never changes the tool. Code: `meetingDocs/task*.ts`, `ui/components/TaskListPanel.ts`,
`prompts/meetingTaskPrompts.ts`.

Invariants:

- **A shared task list is not the person's own actions.** A row never becomes an action, and these modules import no ledger, outbox or
  Google Tasks code (`tests/meetingTaskService.test.ts`). "Already in Planner" in **Review the actions** is information only:
  ticks, **Select all**, what is sent and the ids are the same with and without it. No text says "task list" without "shared".
- **Whole or not at all.** A sheet that was not read completely is refused as a list. Every open task meets every part of the talk;
  what does not fit makes another request, never a shorter list (`planFinds`).
- **Two readings, then code decides** (`taskVerdict.ts`). A change is stated only when both readings name the task and the kind, the
  copied words stand in the passage, and the day or person stands in those words. Anything else is a question, which starts unticked
  and becomes a change only with the person's answer, marked "(confirmed by you)". The second reading sees which passages were found
  (marked `>`) but not for which task.
- **What was not read in full is never stated.** An answer names at most 24 places of a task (`MAX_PLACES`) and a check takes four pieces
  of talk; of more, the last ones are read, because a thing is settled late. What is found then is a question with its date or owner
  (reason `many-places`), which the person can accept.
- **Only what needs a decision is counted as "to check".** An action that is a step of a task or about the same subject (`partly`) is
  folded, has no tick and goes into the note with whatever is ticked. It passes the same proof as "the same work", else it is a question. What the person left unanswered is named there under "Still to decide", what they
  took the tick from under "Left out by you".
- **A field is a value, empty, not shown or unclear** (`taskList.ts`). A field the source does not show gives questions, never changes.
- **One press approves at most 24 requests**, documents included; more need another press, and 48 is the end of a run. The number shown before Send (`checksExpected`)
  covers a meeting in which every task came up, so an ordinary one needs no second press. A failed or
  cut-off answer is never a short result: **Try again** sends only what is missing, a cut-off request as two halves.
- **The state is worked out again before every request and inside the edit**: recipient, consent, keep-out rules, talk and speaker
  names. A change ends the run. An action edited meanwhile is only left out, and counted.
- **The block is owned** (`aio:meeting-tasks`, engine `ownedBlock.ts`, shared with the documents block), stands after the documents
  block, and stays in the note when the setting is turned off.
- **Off is byte-identical; on without a ticked list, so are the requests and the note** (`tests/meetingTaskOffPath.test.ts`, recorded
  before the feature; the window then asks what each spreadsheet or picture is).

`looksLikePlanner` needs the headings Task ID, Task Name, Bucket Name and Progress. They are **an assumption: no real export has been
seen**. When they differ, the person chooses the columns, and the note says "the shared list" instead of "Planner".

Measured on invented meetings (`tests/fixtures/taskCompare/`, count in `tests/helpers/taskCompareScore.ts`) with azure-claude,
claude-sonnet-5-5 (2026-12-17, eight open and four locked meetings, each twice): no wrong change, no wrong task and no missed change. What
became a question instead were states that the picture did not show, and two actions worded "Take over … from …". After
the wording for many places changed, all twelve were run three times again as lists of rows, not pictures (2026-12-17): no wrong change, one change of owner that stood once only under "Not sure whether these came up", and no run
needed a second approval. In an earlier run one loose date was once shown as only spoken about. The meetings are tidy and made up, and one model was used: this does not prove that it never errs. A change to the prompts needs a new run. Once a result of the locked
meetings (m09 to m12) has led to a change, they are no longer locked, and new ones are needed.

Limits: English Planner headings only (others by choice of columns), no `.csv`; a board picture that shows people as round pictures has
no names, so an owner is never compared there; the day of a spoken date without a year counts only up to six months ahead.

### The call's own transcript, added to a recording (2026-12-16)

Setting `meetingAddTranscript`, default off, desktop only. A recording knows `Speaker 1`; the Teams, Zoom or Meet transcript of the same
call knows names. **Add to this meeting: the transcript of the call** (command, or **Add** in the names window) takes pasted text, a file, or a
meeting note that was made from such a transcript. The person picks what is used; the note is then written or rewritten as always.

| File (`meetingPipeline/`) | Does |
|---|---|
| `transcriptMatch.ts` | Finds where the two say the same; whether it is one call; who is who. Pure, no model |
| `transcriptDiff.ts` | Names and numbers written differently, lines the recording lacks, two people under one speaker |
| `addedEvidence.ts` | All of it for the window, from up to 5 transcripts, with what is ticked |
| `addedSources.ts`, `callTranscripts.ts`, `callPorts.ts` | Reading a source with limits; open, add, remove, "is there a note of this call" |
| `addedTranscript.ts`, `addedTranscriptStore.ts` | The file that is kept, and what a summary is made from |
| `ui/components/AddedTranscriptPanel.ts`, `ui/modals/AddTranscriptModal.ts`, `SameCallModal.ts` | The windows |

Invariants:

- **The recording's transcript file is never changed.** What was added is in `<transcript name> (added).md` beside it, written and used
  only by the computer that imports. It is read whole or refused whole, and only for the very words it was compared with
  (`aio-added-for`); otherwise the summary stops with a code instead of leaving it out silently.
- **File and answer are stored together** (`AddedTranscriptStore.change`): an answer that fails puts the file back, and no summary
  starts and no note is written in between (`counts`, asked in the same step as the write).
- **Nothing is ticked or filled in by itself.** Only a *clear* match can be used with a click; one name on several speakers, or several
  names on one, is said and left to the person.
- **Another call is refused**, by the number of separate minutes that match, not by the number of matches.
- **Comparing is local.** What was ticked goes to the model with the transcript at the next summary, after the keep-out rules saw it.
- **No second note by accident.** With the setting on, a transcript about to become a note is compared with recordings of the same day
  or one day apart (at most 20). The person is asked; the meeting inbox folder leaves the file and names the note. Any error there means
  "no such note" and the import goes on.
- **Off is byte-identical**: the parser's options, the port `sameCall` and the window's panel are all absent.

Limits: text
copied from Teams has only what the page had loaded: the window says which part is missing. The comparison takes about 0.1 s for four
hours and never holds the window longer than about 20 ms.

## Spellings from a call transcript, and where the words come from

**Likely first.** `markLikely` puts a spelling in the first list when the right form is a known name or term (people there, people kept,
`meetingTranscriptCorrections`, `azureSpeechGlossary`) or several wrong forms lead to it. The rest is one click away. Nothing is ticked.

**Remembered.** After Confirm the ticked right forms join `meetingTranscriptCorrections` as hints; `wrong -> right` only for a line the
person ticks, never for a word of a kept person's name, never over a rule that is there (`rememberedLines`). Two kept people whose names
are nearly the same (`nearlySame`) are asked about, never joined by themselves.

**Corrected in the note, without a new summary.** `planConfirm` (`confirmPlan.ts`, pure) compares the answer with `aio-added-applied`
(what the note was made with: a hash of the names, one of the other ticks, and the spellings) and says *nothing*, *correct* or *rewrite*.
Only new spellings that touch no earlier one, and not each other, are corrected in place. The window says which it is before Confirm,
and Confirm waits for it; the runtime works it out again before it writes and stops with `meeting-note-plan-changed` when it differs.

- `noteSpelling.ts` changes words only inside the plugin's own blocks and the open actions. Decided actions, ids, dates, times, links,
  code, comments and everything the person wrote stay byte for byte; `sameStructure` checks it and refuses
  (`meeting-note-spelling-refused`) rather than write.
- The write goes through `applyNoteEdit`, after the protected-folder check. Doing it again after an interruption gives the same note.

**Names and terms for the standard model** (`azureSpeechPhraseHints`, default off) are sent as a `phraseList`; details in
[azure-and-llm](azure-and-llm.md). For a recording in parts, `snapshot.phraseRules` marks a plan made with the switch on (one without
it finishes without a list), and `split.hintsRefused` keeps a refusal, saved before the request without the list, so no later part asks again.

**Where the words come from.** While that switch or call transcripts are on, a new transcript file says `aio-transcript-model`,
`aio-transcript-hints` and, when they apply, `-hints-parts` (`3/5`) and `-hints-left`; the names window shows it in one line. Other
providers than Azure Speech say nothing. With both off the file is byte-identical.

## Whose action it is when a speaker gets another name

`planActions` moves an open action with the speaker label its owner came from. The owner may also come from what was said, so a move is
in doubt (`ActionMove.doubt`) when somebody else says the owner's name in the meeting (`said`; a name of five letters or more may be
spelled a little differently), or when the heading is an earlier name of that speaker and not the last one (`back`: put back by the
person, or left there). A move in doubt is never made by itself: Regenerate leaves the action and says how many stayed, the names
window lists it unticked. A heading or speaker the person chooses there is never in doubt.

**New names alone are never a new reading** (`renameNote` in `processingRuntime.ts`, `people/renameInNote.ts`, 2026-12-22). The summary
names people only by the names its speakers had when it was written: the newest each label was filed under, else the label itself
(`writtenNames`). So when a finished note is rewritten for names only (`MeetingNamesService.rewrite` without `summaryToo`), each old name
becomes the new one as a whole word (`renamesOf`, `renameText`: a full name's first word alone too, when no other person of the
meeting has that word and it is no ordinary word, such as a month, "Will" or "Mark"; swaps swap) in the owned blocks (glance, voice and minutes; marker lines and the person's own text untouched) and in the stored brief of the
note's write (ids, times and `heard` untouched), under a new write id, through the same lock, receipt and action moves as a remake with
names. No model call. It falls back to the remake as before, and says nothing different, when it cannot be done so: the summary asked for
again or a changed added transcript (`summaryToo`), an added transcript whose plan is more than `names`, two speakers who had one name
(`renamesOf` null), an old name that is part of another person's name or the name of somebody present, no glance block, a note
written again while the change waited, a brief note whose brief is not on file, or a person named now whom the summary never names
(`namesShown`: someone present who never spoke, or a label it does not mention). Limit: a first name that the minutes use for somebody who
is not a speaker changes with it.

**A note in levels is never read again for names** (2026-12-23): a person the summary never names does not send it back to a model, since a
second reading tells the same matters twice. Where a line of the brief says "a speaker", and the transcript line it rests on (`at`) is by
a speaker who is named now, and the line opens "A speaker said" (asked, noted and the like), the name goes there (`speakersNamed`; anything unclear is left). Any rewrite that does come from the
names keeps the layout the note has, whatever the setting says now (`ownLayout`).

**A line claims no other status than the talk bears out** (2026-12-23, levels): a proposal is "Proposed" (nothing records a refusal);
an action done during the meeting is state `done`, never under Dropped (a small one is left out); the summary keeps how firm the words
were; a role written as words ("Project owners": a word in lower case) is not marked as away; a name said letter by letter keeps its bullet lead.

**The short page as a summary** (2026-12-23, levels): In short is a checked summary of the whole meeting (at most five sentences, 120
words); each topic starts with how it ended ("Decided" only with a decision of the reading behind it); day and people stand once at the
top; own actions come first, then those without an owner; "date needed" shows only where someone waits; the Why goes into the Google
task notes. A brief stored without `levels.day` renders and counts as before.

## Reading the whole meeting at once (default off)

`meetingReadWhole` (default off; anything but `true` is off, and then no request, file or note differs: `tests/minutesOffPath.test.ts`,
`tests/meetingReadWhole.test.ts`) asks for the minutes in **one** call over the whole transcript. The call and the check are in the minutes
service, see [Reading a whole meeting in one call](audio-and-minutes.md#reading-a-whole-meeting-in-one-call). When the meeting does not fit the
model or the call fails, today's way runs.

- **`MeetingAction.evidence`** holds the words, their time, the speaker, the state and the ground for the owner. It is stored with the
  content, never written in the note, and a malformed one counts as none (`evidenceOf`).
- **Whose name is sure** (`confirmedSpeakers`): the person's own answer, or the transcript of a meeting platform. A name a model suggested
  or a recorder brought along is not, so a promise by that speaker is no ground for the owner.
- **What stays an action** (`isSmall`, `settleEvidence`): the model describes, the code decides. Apart goes only what it calls small, serves
  nothing, has no time and belongs to a named other person. The person's own tasks (`meetingMyNames`), tasks with a time and work nobody took on
  (state `unowned`, owner TBC) are always actions, and so is an idea that the owner's own words promise. A time that is no day goes behind the
  text, never lost. Measured 2026-12-17 on five invented meetings, three readings each: 114 of 114 expected actions, before 75.
- **A due day has the year of the meeting** (`dueFor`, `meetingNoteFormat.ts`; every way of reading, voice notes too). A model now and then
  writes the right day with a wrong year. A day more than half a year before the meeting moves to the year in which it falls within half a
  year after it; without such a year it is not used, and a whole reading keeps the words in the text. A day shortly before the meeting
  and a year ahead stay: both can be meant.
- **The model thinks before it answers** (`thinking: 'adaptive'`, `readWhole`). Without it, promises made in half a sentence are passed over, however
  the prompt asks for them: on a real call of an hour, 13 actions became 19 or 20, in about 100 seconds instead of 25. It is one try, for at most half the time. Some
  gateways end a request after a few minutes (Azure App Service: 230 seconds), so when it fails for any reason the meeting is read again without.
- **Each matter stands in the note once** (`leanMinutes.ts`; only a whole reading in the standard minutes style;
  every other way of making a note is byte-identical). Four rules hold for every kind of meeting:
  - *The summary shows the checked items, it does not retell them* (summary in sections; the classic summary claims nothing). The sections prompt gets the items of the minutes by id; a decision, risk or
    context section answers with ids, and the code puts the checked text there, whole or not at all (`placedItems`). An item shown above is left out below, and what remains is headed "Other ...".
  - *Nothing is dropped on a guess.* Left out below is only what stands elsewhere word for word: an item a section shows, or a line that another
    list holds whole. Figures, options and steps are in the model's words, so their items stay below too. Comparing words was tried and taken
    out: "must" and "must not" share every longer word. When in doubt a matter is told twice, never lost. A due day is added to a decision
    unless its text names that day with its month (`saysDay`).
  - *Only what the meeting gave.* No placeholder, empty column, day, chair or confidentiality line; a heading only with something under it.
    That, not a template per kind of meeting, is how a status round stays short and a workshop keeps its options.
  - *The note does not explain itself.* No line on how ticks work. `## Actions` always stands, because the review and its button look for it;
    without actions it says "No actions."
  Measured 2026-12-17 on seven invented meetings of different kinds and a real call, two readings each: 12 to 41 % fewer words, 48 of 48 expected actions, 34 of 34 days.
- **What was set apart** stands below the minutes as plain lines (`apartSections.ts`): open questions, what was put off, smaller follow-ups, proposed, dropped, and "Check
  these" for words that were not found and for items without a clear yes. They have no checkbox and no id, so nothing tracks or sends them.
  After Regenerate the action lines stay as they are, so the lists say that they come from a new reading, and "Check these" is left out.
- **The meeting record** (`<meetingId>.record.json` in `plaud-processing/`) is the checked answer. It is `open` until the content was made
  from it, so a failed summary does not cost a second reading; then `done`, so Regenerate reads anew. Its key is a hash of everything the
  model was given and what the check was told: a changed spelling, name, model or prompt does not match. **The written lines**
  (`<meetingId>.written.json`, `writtenActions.ts`) are the action lines as written, by block id; nothing reads them yet. Neither file is a
  condition for the note. Both hold words of the meeting, so they never go into a log.
- **How long they are kept** (`clearOldWork`, at each start, also with the setting off): a record 30 days after it was used; both until the
  note has been gone for 30 days. The note is found by its meeting id, so moving it changes nothing, and nothing goes while the vault is loading.
- **Short answers** ("I will.", under four words) prove an action only as one person's whole sentence within five seconds of the stated time. Where several people say it there, only the one at the very second counts, else none, and the action stays marked to check.
- **The minutes by what the meeting did** (`meetingNoteFunctions`, default off; it works only with `meetingReadWhole` on
  (`meetingFunctionsOn`), and while off no request, file or note differs: `tests/meetingFunctions.test.ts`, `tests/meetingReadWhole.test.ts`).
  A meeting does four things: inform, consult, decide, follow up. The body has one heading per thing this meeting did, the largest first and
  none for what it did not do. The glance cards stay on top and `## Actions` stays where it is.
  - *The model describes and the code decides* (`meetingFunctions.ts`). The reading adds three fields, built into the minutes schema itself only while on (`fn` in `minutesPrompts.ts`, with `FUNCTIONS_SECTION`):
    whether a decision was made `here` or `elsewhere`, whether a point was `consult` or `inform`, and the 1-based `agenda_item_ref`. Every kind
    of item has one function in `KIND_FUNCTION`, an exhaustive table. The order is counted in code (`orderFunctions`); main actions are left out of
    that count, so a meeting with many tasks still opens with what it decided. On a tie the order is Decided, Consulted, Informed, Follow-up.
  - *Announced, not decided.* A decision the meeting was told about (`made: elsewhere`) goes under Informed as "Already decided", not under Decided.
  - *The set-apart lists become rows.* Open questions, what was put off, small follow-ups, proposals and dropped ideas get a label in their
    function (`LABEL`) instead of their own heading. "Check these" stays below.
  - *The agenda line* (`agendaLine`) gives each point what became of it, with the time: decided > action > put off > open > discussed >
    no record. A point is never called "not discussed": a meeting can talk about it without naming it. The points come from the agenda file
    that the note names in its own frontmatter (`aio-agenda: "[[path]]"`, `agendaLink.ts`), so every computer finds the same file. The line is
    output only and is never read back. In **Add to this meeting: documents**, the agenda choice then saves the file with the meeting in one
    write (`useAgenda`, which also removes an earlier, unchanged agenda check of that file) and sends nothing; then the window makes the note again (the Regenerate path, actions kept), which reads the agenda with the meeting. If that remake fails, the note only names its agenda and the next remake reads it.
    The remake's one snapshot of the note is read as the editor shows it (the Plaud vault port's `readLive`; every other reader, link baselines, hashes and change checks included, keeps `readText`, the file): the agenda name is written into the open
    editor, and the file on disk follows about two seconds later, so a remake that read the file never saw the agenda (the defect of 2026-12-21).
    With Add documents to this meeting on, the agenda then lands in the Agenda check rather than this line (see above).
    The file must be in the vault (`meeting-docs-agenda-not-in-vault`) and outside every protected folder. It may have at most 40 points
    (`agendaPointsOf`; more is no agenda of one meeting). A file that cannot be read, throws, has no points or is too long gives a note without the line, never a failed one, and a notice with its guidance code (`meeting-agenda-*`); the window then shows that instead of saying the line was added. It is on only with the standard minutes style (guided is read as standard), and the agenda and shape lines open the glance in both summary styles.
  - *How it went* (`shapeLine`) names the parts of the meeting from the times of its items, for example "updates 0–15 min · decisions 15–45 min".
    A point, a risk or a put-off item is kept with no time, so `talkTimes` finds any item without one by its rare words in the transcript, only when one stretch holds them plainly and no other place comes near (else it has no time, never a near one); the talk is passed in as `lines`, and it feeds this line only, never the body or the agenda line. Main actions do not count (always timed, and a time says where one was promised, not what the talk was). A part named needs at least four items and two thirds of them in one function; a part that is not clear joins its neighbour only when it mostly holds the same function and the joined stretch is clear, else it is "mixed" (two items or more) or left out. Minutes are rounded to five.
    It says nothing for a meeting under 15 minutes, with fewer than six timed items, with fewer than half of its items placed, with less than half of it clear, or where one thing fills it all. It never measures who spoke how long.
    **Brief notes have no How it went line** (2026-12-21): it came and went between remakes of one recording. A brief stores `detail.shape` as '' and never renders one, a brief stored with one included; the classic minutes keep the line (`leanMinutes` outline).
  - *Documents read with the meeting* (`documentContext.ts`): with the setting on, a deck, report or PDF in **Add documents to
    this meeting** is not compared or copied, and a picture is named by its own text file. It is named in the note (`aio-documents`, a list of up to 20 vault links (`MAX_MEETING_DOCUMENTS`), beside `aio-agenda`) in one
    `applyNoteEdit` write, which also takes out an unchanged earlier part of that file, and the window runs the remake. At every remake the files are
    read as text (no pictures, no model call) and used three bounded ways, while the minutes still come only from the talk:
    the names, terms and figures (`wordsOf`, at most 6,000 characters) go into the reading after the cached system prompt, only to spell
    what was said (`documentWords`); a line of the minutes points to the slide or page its talk was about (`pointerIndex`: the line's words and
    the talk around its time, weighted by how few places share them, named only with a clear margin), as `(12:40, slide 7)`; and where such a
    line's percentage, amount or day differs from the only one of that kind on its slide, "Check these" lists it (`differences`: "Said 15%,
    slide 7 shows 50%"). Names are not compared. The glance shows one `**Documents:**` line with links. A document that cannot be read is
    left out with a notice (`meeting-documents-unreadable`); one more is refused (`meeting-documents-too-many`). A picture's file gives
    names and figures only: no pointer, figure check or Documents line comes from it. Spreadsheets and shared task lists keep their own flow.
- **A person named for a task owns it** (`settleOwner`), also when they were not in the meeting: "Maria will prepare the slides" comes before the owner in the answer, and no speaker takes their place. The name stays as it was said. Code acts on plain words only and only in English; whether "I asked Maria" gives her the task is the model's to judge, because a word list took tasks away from people who had said yes. Two people with that name leave the owner open. Those, and an answer that named someone else, are in `ownerOpen` and under "Check these".

## Update this meeting note (default off)

`meetingNoteChanges` (needs `meetingReadWhole`). One action, **Update this meeting note**, opens one window for both ways of changing a
meeting note after the meeting:

- **Quick changes**: the box, as below. They need no remake.
- **The remake**: today's *Make the summary of this meeting again* (the same code, its review and names windows), started only by a button, never on
  its own. With the box empty the main button reads "Remake from the recording"; while the box has text it reads "Read my words", and a
  second button "Remake the summary" is offered when the notes file has entries and no card waits. After notes are saved the result says
  "Remake the summary now so your notes show in it."
- While it is on, the registry lists it and hides *Make the summary of this meeting again* and the former *Tell this meeting note what changed*
  (`shownWhen`); both command ids stay registered (`tell-note-changes` in `HIDDEN_COMMANDS`), but where Update is offered for the open note neither is
  offered in the native palette either: one thing to click. A hotkey on `regenerate-meeting-summary` works only where Update is not offered
  (box off, or a meeting note it does not take); `tell-note-changes` is never offered. The right-click remake follows the same rule per file. In a meeting
  note's rows it comes after what waits, names and actions (`src/core/noteKind.ts`). Off, the remake has its place.

One box on a meeting note: the person types or dictates what changed since the meeting. One
model reading (`readChanges.ts`) proposes typed changes; code checks them (`checkChanges.ts`: owners against the people present and the
note's headings, first names ambiguous unless unique, dates real) and the window shows one card per change, each accepted or skipped.

- **Action changes** (owner, due, done, remove, not mine, new action) go through `applyActionChanges.ts` and one composite `applyNoteEdit`.
  A card whose action (or any action inside its block) is already queued or sent to Google Tasks says so; **the box never changes a Google
  task** — the person changes or closes it there.
- **Everything else** is saved, after review, as dated entries (`- YYYY-MM-DD · text ^n-xxxxxx`) in a plain "My notes" file beside the
  transcript (`myNotesStore.ts`). Only accepted results are kept, never the raw dictation. Notes never make actions.
- **Save is one frozen operation** (`noteChangesService.prepare`): meeting id, a ledger check for every affected line (descendants of a
  removed or moved block included), the full baseline of every removed block, and each new action's full post-state. The whole write set is
  dry-run before any effect; `MeetingActionsService.withCheckedLines` re-checks under the actions lock, then decisions, the note edit and
  the notes append run in that order. A stale note refuses with nothing written. After a partial save the window locks the cards and offers
  only Try again (same operation, exact written revisions) or Close; this recovery state lives only while the window is open.
- The reply budget is sized to the model's output limit (`fitFor`); caps shrink on small models and a model too small for one change and one
  note refuses. A cut-off reply is an error, never a partial success.
- **The next remake reads the notes file** (`notesOf` in `processingRuntime.ts`; only while the box is on). Notes go after the cache
  marker, newest first within 6,000 characters. One resolver (`sourceOf`, transcript first) decides where each quote comes from: notes never
  make actions; an item proven only in the notes is marked " · added 18 Dec"; a later view is a dated line under the decision, open question,
  risk or idea it is about or settles (also in the summary callout that shows it), which keeps its own words; the rest go under "Added
  after the meeting". Open questions and risks go through the same resolver: one found only in the notes is an added line, not
  a meeting item. An added line states the matter itself: one that opens by saying where it came from ("A later note records", "According
  to my notes", "The meeting itself"), or says "the note says that", is replaced by the note's sentence that holds its quote (`matterOnly`);
  "after the meeting" inside a statement is timing and stays. A notes file that cannot be read stops the remake with the note untouched
  (`meeting-notes-remake-unreadable`). No notes file: byte-identical to before.

### Full or brief by part (default off)

`meetingPartCoverage` (`partCoverageOn` in `plaudGate.ts`: needs **Update this meeting note**, the whole reading, and the standard minutes
style; guided is read as standard). A long meeting is told part by part, and the person chooses after the meeting which parts matter.

- **Parts are matters, not stretches of the recording.** The whole reading lists them only while the setting is on (`PARTS_SECTION`,
  `parts: true` on the prompt; 1–30 parts `T1…`, each with a title, up to three time spans and a short version) and gives every item the
  part it belongs to. A topic that comes back is one part with two spans. `readParts` checks the list; a short version is one or two
  complete sentences of at most 400 characters (`briefOf`), never cut: without one a part cannot be brief.
- **The window** (`meetingPartsSection.ts`, a collapsed "Parts of the meeting" group under the box): one Full / Brief switch per part, all
  Full until changed; **Focus on these…** ticks the parts that matter and makes the rest Brief (a part without a short version stays Full);
  **Remake with these choices** saves the choices through `applyNoteEdit` (protected folders refuse) and runs the remake with the last
  reading. The list comes from the note, else from the meeting's record on this computer (`MeetingRecords.readingParts`).
- **The choices live in the note** as `aio-parts` (one double-quoted line per part: `"T2 brief 05:00-45:00,1:10:00-1:20:00 Budget"`), so
  every computer and any sync service carries them. Nothing is written to the note before the person saves a choice. A value that cannot
  be read is never rewritten by a remake; the window offers **Start over** (`meeting-parts-invalid`).
- **Code applies the choices; no model hears them** (`partCoverage.ts` `coverageView`, on the settled reading before anything is rendered).
  A brief part keeps a line `**Title** — short version` among the points, in meeting order, the decisions made in it, and the real
  commitments (a named owner, clear and agreed). Its points, risks, open questions, put-off items, small follow-ups, ideas, dropped and
  told items, and decisions only announced there are left out. The note says nothing about how it was made.
- **A new reading finds the parts again by time** (`reconcile`): the same part shares half of the shorter one and at least 30 seconds (or all of a shorter one);
  a part that holds full talk, or talk no brief part covered, is Full. The remake writes the list back with the new spans, and refuses the
  whole edit when the note's choices changed meanwhile.
- **A remake that only changes the choices reuses the reading** (`regenerate(path, request, { reuse: true })`: `take` with `done`), so a
  five-hour recording is not read again. Any other remake reads anew, as before.
- **Off is byte-identical**: no prompt text, no part fields, the setting left out of the inputs digest unless `true`, `aio-parts` in a note
  is not read. `tests/meetingPartsRuntime.test.ts` pins it; `tests/meetingParts.test.ts`, `tests/partCoverage.test.ts` and
  `tests/meetingPartsWindow.test.ts` cover the rest.
- Not yet: prefilling the choices from the agenda (follow-up).

## Brief layout for meeting notes (default off)

`meetingExecLayout` (default off; anything but `true` is off) lays out a meeting note for a quick read. The order is **Bottom line**, **Decided**, **Still open** and **Next steps** in the glance block. **Agenda**, **Worth knowing**, **Added since the meeting** and **Detailed minutes** follow in the minutes block. The layout needs Read the whole meeting at once, Minutes by what the meeting did and the standard minutes style; while one is missing, the settings say under the toggle that it has no effect yet and which one it needs (`execLayoutNeeds`). When the setting is off, no request, file or note differs (`tests/meetingExecOffPath.test.ts`).

- **The note says which layout it has.** The note carries the `aio-layout: brief` property and the glance marker `layout=brief`, and its actions sit under `## Next steps`. Only the seam in `meetingActions.ts` names an actions heading: `layoutOf`, `actionsHeadingOf`, `actionsHeadingFor` and `layoutGuard`. `tests/actionsHeadingSites.test.ts` fails on a literal heading elsewhere. Every reader (review, team copy, Word export, the Update box) takes the heading from the note it reads.
- **A brief note with two `## Next steps` headings is unclear.** Only the first would be read, so `layoutGuard` refuses every write and send (`meeting-note-layout-unclear`), and Repair leaves it to the person. The names window then says the actions stay, and why.
- **One home per item** (`KIND_SECTION`, `execBrief.ts`). Decisions and announced decisions go under Decided. Questions, risks, proposals and items put off go under Still open. Actions go under Next steps. The next meeting, items told and inform or consult points go under Worth knowing, at most 5, with the rest under Also discussed. Small and dropped items go into the detail. A row that repeats another row's words (`twice`) is left out. An agenda point or row that is only markers is left out and counted as dropped. The brief is refused only if it would lack its Bottom line.
- **Each matter once, read as a person reads it** (`execBrief.ts`). Decisions the meeting was told about stand in Decided after those made in it, with no label. Figures count inside Worth knowing's 5, after its items, and the rest go to Also discussed; every figure is compared with the top and with the Also discussed rows, those a bullet moved there included, and left out when one says it (2026-12-22: a figure that fits in Worth knowing is no longer kept when an Also discussed row says it, so a remake does not say it twice); the subject's words skip function words ("which", "that", "the"…: `FUNCTION_WORDS`), and a range counts as said by a line with all its numbers and half its subject; a figure is left out only when one shown line holds its value and two thirds of its subject, or an earlier figure has the same value and the same subject (`figureSaid`, `execBriefFigure.ts`). Values compare as amounts: number, scale, unit and currency ("EUR 200 million", "€200m" and "some 200 million euro roughly" are one), hedges left out on both sides, and the direction ("more", "higher", "increase", a sign) must be the same: an increase is never a decrease, a change reads from → to in that order, and "$" matches only "$"/"dollar". The subject is the label without hedges, directions, qualifiers ("expected", "newest") and what follows "versus"; two thirds (one of one, two of two, two of three) lets one extra word like "expected" go but keeps "Net revenue" against "Gross revenue" and "Revenue increase" against "Cost increase". Any other number the reader cannot read ("12 points", "3 hours", "1.500") counts as an amount of the line, so with it the subject must stand in the amount's own clause; a bare year (1900 to 2099), a date or a clock time is no amount. A value it cannot read with certainty (an unknown word beside the number, "1.500") is compared by its words as before, and then by its numbers (`numbersSaid`, 2026-12-21): a line that holds every number of a value with no direction, a number word as its digits and a range as both ends ("two" holds 2, "10-15" holds "10 people, maybe 15 max"), and two thirds of the subject says it; when unsure it stays shown. **An option a line of Decided or Still open already names** (every word of substance of its name in that line, two at least) is left out of Options weighed, and the block with it when fewer than two remain. A Worth knowing point whose matter a Still open line tells, or that tells the line's, goes to Also discussed (`tellsMatter` both ways). **A kept model bullet that rests on exactly one Worth knowing row and tells its matter** (`tellsMatter`: half of the bullet's words of substance, three at least, are the row's; every number of the bullet is in the row; a negation near the shared words is the same on both sides) moves that row to the front of Also discussed, so the top says the matter once and the row keeps its extra detail; the freed place goes to the next row ranked for Worth knowing (else to the figures). A row of Decided or Still open never moves. `bulletRests` is the one rule for where a bullet may rest: a line at the top, or the one line of Also discussed that it tells (a bullet on any other item of Also discussed is still refused); a brief stored before this reads and renders as before. A model bullet is dropped as a repeat only when its words equal a shown line's or the line holds the bullet whole and in order (a bullet that adds to the line stays), with the same negation words (`repeatsLine`; case, punctuation and a leading label do not count); with none left the code's counts line stands. What was put off reads "X (reason)". A later note linked to nothing stands under the one shown open question or risk it plainly answers (`settledItem`: two or more words of substance, half the item's, no tie), else in Added since the meeting. Agenda points are shortened at their first clause break or a whole word (`clausePoint`), never on a hanging function word (even when it fits: "Items to agree on" is "Items to agree"; only true function words, so "Budget for May" and "Hand over" stay whole) and never with "…" (2026-12-21); a first word longer than the limit stays whole.
- **The Bottom line is built from the code, and the model only adds to it.** The code writes the counts line and, when the reader owns an open action, the "Your move" line. The model may add at most one upshot bullet and one blocking bullet (`parseBriefReply`). Each bullet must name items placed at the top, a blocking bullet must name an open item, and every number in it must appear in the items or in the transcript within 60 seconds. A bullet that fails any of these checks is dropped and counted.
- **A failed brief call is tried again; an unusable reply is not.** A reply that is cut off, does not parse or would lose an item leaves the brief code makes alone. A call that fails is an error with its own code, as in the classic layout, so the queue tries it again with the reading on file (`MeetingRecords`: one reading is paid for, however many tries) and consent or egress codes pause it. The queue's third and last try (`briefLastTry`) ends in the code's brief, so a call that never works still gives a note. A remake whose brief call failed leaves the note as it is, and the next remake in the same session uses that reading once (`readingUnused`).
- **Made now and on file are two checks.** `isExecBrief` is what the builder may make: at most `WORTH_KNOWING_MAX` lines of Worth knowing, figures included. `isStoredExecBrief` is what may be read: it also takes the up to 9 lines of a brief made before figures counted. A stored brief is never cut on reading, because its note is compared with it to tell a hand edit.
- **A later note that names an item the brief does not hold is about something else** (`aboutUnknown`): it goes to Added since the meeting. The numbering step after the reading (`rejoinEvidence`) keeps a note with its decision, question, risk or idea; only one whose item is gone becomes unknown. Only one that names nothing is matched to the question or risk it answers (`settledItem`).
- **The check of a render never judges what was said.** A finding of `lintBrief` or `lintMeetingNote` stops the note for good, so each check looks only for what the render itself could get wrong, and words from the meeting, the agenda or the person's notes must never cause one (`tests/meetingBriefOwnWords.test.ts`). A moment of the recording at the top is found by comparing with the brief (one of its own lines with a time put behind it), so "Lunch moves to noon (12:30)" passes. A row whose words open with a checkbox ("[x] Approved") is written without it, as in the classic minutes. A model bullet that opens with "Your move:" is dropped, because that line is the app's own.
- **One extent and one fence rule.** `sectionEnd`, `fencedLines`, `fenceOpener` and `fenceCloses` in `meetingNoteFormat.ts` say where a section ends and what is code, for the actions, the Bottom line, the check of the render and the Word export.
- **"Your move" follows the actions.** Every brief write renders the Bottom line through one function (`rebuildBottom` in `execBriefFinish.ts`): the brief's bullets plus the one "Your move" made from the action lines as they stand. A first write and a remake render their own brief (`finalizeBrief`) and keep it in `<plugin>/plaud-processing/<meeting id>.briefs.json`, keyed by the write id the glance marker carries (`keepBrief`, the ten newest, `BRIEF_STORE_KEEP`, so a note several remakes back still finds its brief). The store is written right after the note, so the note stays the source of truth. A write that changes actions without a remake (actions moved by a names answer, every action edit of the Update box) calls `refreshYourMove` with that store. It rebuilds the Bottom line only while the section is exactly what the stored brief rendered, apart from the "Your move" line, and never reads bullets from the note's text. A Bottom line the person changed is a hand edit, like a touched action list: it is left byte for byte, the action change is still written, and the window says "You edited the Bottom line, so Your move was not updated." The store reader returns `ok(null)` when there is no store and `err` when the store cannot be read or is invalid. Callers map `err` to "unchecked" (`refreshFromStore`). Unchecked, like a store with no brief for the note's write id, leaves the Bottom line as it is the same way, with its own notice. The write id comes from the glance marker that the fence-aware section finder found, so an example marker inside fenced code is never used. The notice is kept with the steps record, so a retry after a later step failed still shows it. A remake renders the Bottom line again from its new brief and shows it in Review changes.
- **A remake keeps what the note it replaces showed** (`priorMatters.ts`, 2026-12-21; reworked 2026-12-22, owner decision). Every remake
  reads anew, so a second reading can pass over, reword or re-label a decision, open question, risk, proposal or put-off item the first one
  gave. The rule: **of the same talk, every Decided and Still open line the note still shows is kept exactly, in its kind and its words; of
  changed talk, the new reading wins. A line the person took out stays out.**
  - **Same talk** (`talkChanged` false or unknown): each note line is matched only against the new reading's own Decided and Still open rows
    (`holdersOf`), never against other note lines. A row that tells the same matter is removed and its agenda point and time pass to the kept
    line; a row that says something no kept line says (`addsDetail`: a new number with an agreeing unit, a month or day, a name, or a clause
    of three words of substance none of the kept lines has) stays beside it as its own line. A kept decision no row held is tied to the one
    agenda point whose words (two at least) it says in full (`agendaTie`). New matters of the reading are added as before.
  - **Changed talk** (an added call transcript, notes or corrections: all are in `heard`; **documents and the agenda are not**, 2026-12-22, because they change what is read beside the talk and not what was said, so adding a screenshot keeps the note's lines, and Add documents to this meeting also keeps the actions, `keepActions`: the list is never swapped for the new reading's, while saved speaker names and spellings are still put right in it, as in every remake that keeps its actions. With a document added, only a matter the note has nowhere becomes a line (`onlyNew`: `carryForward`, `keepShownLines`; the actions and the same figures written another way count), and the Bottom line stays): a matter the new reading
    shows in Decided or Still open stays as it says it, and other note lines are checked against the talk (`heldAt`) or dropped. A line taken out while the remake runs counts too: at the moment of writing, both write paths (with and
  without a names answer) leave out of the brief every line the snapshot showed and the note no longer shows (`withoutTakenOut`), with any
  Bottom line bullet resting on it (none left: the code's counts line), and keep that brief. The inputs check (`inputsDigest`) counts the
  earlier matters under the same condition as the making: a remake, to a brief note, with the functions on.
  - **The lines come from the note itself** (`priorMattersOf`), never only from the brief store, which is a plugin-folder file that does not
    sync and was once lost whole: the top bullets under the note's own `## Decided` (a decision) and `## Still open` (by label: `Risk:`,
    `Put off:`, `Not agreed:`; any other line an open question), outside fenced code, and each option under `Options weighed:` (a matter not
    agreed, by its name). Lines indented under another (a later note) are the person's own, read again from their notes. A line the person
    changed is carried as they wrote it; a line taken out stays out, even when its words stand elsewhere. The stored brief of the note's write
    (`glanceWriteId`), when on file, is a hint only: a line it rendered (`reflected`) takes its id's kind and its exact words. Only a brief note
    (`aio-layout: brief`) has these lines; a classic note is not covered.
  - **Only Decided and Still open rows of the new reading hold a matter** (`heldBy` / `holdersOf` against those rows: `tellsMatter` either way, or three
    shared words of substance by stem, half of the shorter line's, two in at most two rows). An action, a Worth knowing or Also discussed point
    or a row of the detailed minutes about the same subject holds nothing: an action "Call the mill about flour deliveries" never takes the
    place of the risk "Flour deliveries may stop over the holidays". A line too short for `tellsMatter` is held only by a row
    that says it whole (`repeatsLine`).
  - **The talk is checked again only when it changed.** Each brief keeps `heard`, a hash of every transcript line's time and words (the added
    call transcript and spelling corrections included, speaker names not, since naming is a model call that can differ per run; the documents
    read with the meeting and the person's notes too when there are any, so a remake with none hashes as before). A remake whose
    talk hashes differently (`talkChanged`) drops a line the talk does not hold whole (`heldAt` in `heldTalk.ts`, below); the same talk, or a
    brief from before `heard` was kept, or no brief on file, keeps every line: an earlier reading of the same talk grounded it already, and a
    word test only lost lines (5 of 13 of a real note). A carried line keeps the time `heldAt` finds, when it finds one.
  - **"prod" is "production".** `sameWord` writes out short forms said as often as the word (`SHORT_FORM` in `execBriefFigure.ts`: prod, dev,
    env, config, admin, repo, info, spec, a plural too), so "Ordering mode will be disabled in production" and "The ordering function will be
    disabled in prod" are one matter, never shown twice.
  - **The brief store loses only a bad entry.** `parseBriefStore` leaves out a brief that is not valid and keeps the others (it used to discard
    the whole store, and the next write kept only the newest brief), and logs it; reading never rewrites the store, so a left-out entry leaves
    the file only when a new brief is kept anyway. A store of another version or meeting is still unreadable.
  - **The Agenda check keeps a point settled** that the previous check of the same document (same part id) did not list as open, when the
    new reading only says "discussed" and ties nothing to it (`keepSettledBefore`, `listedBefore`, `partLinesOf`); not on Start fresh.
  - **Start fresh** (Update this meeting note, brief notes only): one button beside the remake, with the warning that it reads the recording
    again from scratch and replaces edits to the summary. It discards the carry (`regenerate(path, request, { fresh: true })`); before the
    remake, the note as it is is copied to `<plugin>/plaud-processing/<meeting id>.before-fresh.md` (`keepNoteCopyIn`; a copy that fails stops
    it: `meeting-fresh-copy-failed`).
  - Measured on a real remake pair: 15 of 15 lines of the original stayed at the top (12 before), and 13 of 13 of the next (12 before), with
    no matter twice. The price: a wrong line of an earlier reading stays until the person deletes it, and a rewording the same-matter test
    misses stands twice until they delete one.
- **A remake of the same talk keeps the rest of the note too** (`remakeKeep.ts`, 2026-12-22, owner decision: a note the reader may already
  have read, shared or acted on does not change under them when nothing new was heard; Start fresh is the way to a new take). Only when the
  talk is unchanged (`talkChangedOf` in the runtime, the same test as above); changed talk, a first write, Start fresh and the layout off are
  as before. `keepShownLines` runs on the brief the remake made, after the brief call (`withShown` in `processingRuntime.ts`):
  - **Worth knowing, Also discussed and Smaller follow-ups** (`### Also discussed`, `### Smaller follow-ups` under Detailed minutes): every
    line the note shows is kept exactly as written, read from the note (`sectionBullets` in `priorMatters.ts`, the reader `noteLines` uses
    too), with the lines indented under it (a line indented deeper by hand is kept too, one level under its top line); a line that still reads as the stored brief rendered it keeps its label and, in Worth knowing,
    its figure form. A row of the new reading is added only when the note does not say its matter anywhere it shows (Decided, Still open,
    the actions of Next steps, Worth knowing, Added since the meeting, Also discussed, Smaller follow-ups, Dropped, and the new Decided and Still open: `holdersOf`,
    `repeatsLine`, `figureSaid` for a figure; a "Next meeting:" line says the next meeting), when no row added before it says it, and when it
    is not a line the person took out (one the stored brief rendered, or a line under one, that the note no longer shows). A follow-up with
    the time of a kept one is that one, however many rows of the reading stand at that time. A kept line of the same matter takes the row's id, so a Bottom line bullet keyed by it still finds it; other kept lines get
    `K` ids after every id the brief places.
  - **Limits**: Worth knowing keeps `WORTH_KNOWING_MAX` (and the figure and item caps of the stored validator); kept lines first, then
    additions; what has no room goes to Also discussed, as the builder does (a line the person added by hand past the limit too: its words
    stay, one section down). Words a stored line may not hold (a block id, an HTML comment, which the note does not show, past 4000
    characters) are made storable for that line alone, and a line left with no words is left out. A result the stored validator still refuses is never written, and neither
    is the new reading in its place: the remake stops with `meeting-remake-keep-failed` (guidance: Start fresh), before the reading counts
    as used, so the next remake takes it again (`readingUnused`).
  - **The Bottom line** is kept as the note shows it ("Your move" aside, which the write makes again) while Decided and Still open show the
    same lines as the note did (any order), a hand edit included. Bullets that are exactly those the stored brief rendered keep what they
    rest on (ids moved to the lines that read as theirs did); others rest on the top lines they tell, else on the first one; the brief's own
    counts line stays the code's. A new or changed line in Decided or Still open, more bullets than a brief holds (two), or no top line to
    rest on: the new reading's Bottom line, without a bullet that no longer rests on a shown line (none left: the code's counts line).
  - **Taken out while the remake runs**: `withoutTakenOutShown` does for these three sections what `withoutTakenOut` does for Decided and
    Still open, at the moment of writing, a line indented under a kept one included, but only for a brief the remake kept them in (the
    runtime's `keptShown`); after changed talk the new reading's lines are its own. The inputs check (`inputsDigest`) also counts these lines and the Bottom line
    (`shownLinesOf`), only when the note has some, so a hand edit there makes a text made before stale.
  - Replayed on a real remake pair: Worth knowing 5 of 5, Also discussed 6 of 6 and Smaller follow-ups 1 of 1 lines of the first note kept
    (0 of each before), two new Also discussed matters added; the Bottom line was made again because the remake added a Decided line.

  `heldAt`, the check of a changed talk: one stretch of three minutes holds every clause (split at brackets,
  semicolons, "because", "since" and a dash), by two tests apart: all its numbers (each with a unit that agrees when both sides say one: "40 hours" is not "40 euros"), and three in five of its other words by stem ("harbours"
  holds "harbour") with one that is not everywhere in the talk; the speaker's name counts as said in a line. Numbers are read whole
  (`plainWordsOf`: "twenty-five" is 25, "one hundred and five" 105, "two thousand" 2000, "1.5" one number, digits before a scale word joined too: "2 million" is "two million" is 2000000, "1.5 million" 1500000; "sixty or
  seventy" and "60-70%" two; a scale word alone stays a word). The talk must say a clause the same way round: a negation just before its
  words in a line of the stretch that says it (two of its words or numbers; one, for a clause of one) ("we do not keep the hook") exactly when
  the clause has one, both ways; a negation in another line, about something else, turns nothing around; a line opening with "no" answers
  what came before. Those lines are read only for a stretch whose counts already hold every clause. The stretch slides once over the talk with its
  words counted, and the same reading of numbers, with the unit after each (`numbersWithUnits`, `unitsAgree`: ms is not seconds, a
  percentage is never a plain number), is what `numbersSaid` compares figures by. Briefs are kept one turn per store file (`keepBriefIn`, `oneAtATimeByKey`), so two writes of one
  meeting that finish together each keep theirs. Worth knowing is not carried: a point told is the
  reading's to pick, and one in other words would stand twice. A line is never trimmed to the part found, and nothing is invented. A put-off line
  keeps the reason it was shown with; the brief pairs a deferred item's reason with its row by the row's words, never by its place in the list. A remake reads the note once: `regenerate` passes that
  snapshot to the making and to the check of its inputs (`inputsDigest`), and the agenda, documents, kept parts and earlier matters all come from it. The earlier matters, their exact lines, are part of that digest (only when there are some), so a text made for a refused try is not reused after the person changes Decided or Still open.
- **A remake changes the layout only when it is safe.** `planLayout` changes a note to the chosen layout only while its actions heading is unchanged. `finishLayout` writes the property, compares the action set and renders the Bottom line. `remadeNote` in `remakeActions.ts` holds the fixed order of a remake's edit, for the runtime and its tests.
- **The Word export reads a brief note by its own sections** (`meetingDocument.ts`). Bottom line, Decided and Still open belong to the glance block. Agenda, Worth knowing, Added since the meeting and Detailed minutes belong to the minutes block. The actions are titled "Next steps". A note whose `aio-layout` property was deleted is read as a classic note, so its brief headings count as the person's own text and nothing is lost. The team copy and the review button find the actions under `## Next steps` in the same way.

### The trial harness (read-only, outside the vault)

`tests/trials/execLayoutTrial.test.ts`, `execLayoutHarness.ts`, `legacyMinutes.ts` and `fixtures/` remake real meeting notes as brief notes without touching them. The criteria (A1–A8, B1–B4) and the campaign contract are in the plan `docs/plans/meeting-note-exec-layout.md` §9. The tests always check the harness's own guards against a memory file system: the control's four planted faults, the refused output roots, the reader's allow-list, the source hashes, and the write-ahead journal with a fake provider. The run on disk starts only with `EXEC_TRIAL=1`.

- **Reads** go only through `SourceReader`. It reads the files permitted one by one before the run is sealed: the note, its record or content sidecar, its transcript, or a fixture. It never reads a `data.json`. Each file gets a SHA-256 at its first read and is checked again after the run. A changed file fails the run.
- **Writes** go only through `OutputWriter`, under `EXEC_TRIAL_ROOT` (default `C:/tmp/exec-layout-trial`). It refuses a root inside the vault or one that holds the vault, and a root that is or holds a source; the check runs on real paths. Every write target is judged where it leads: a link anywhere from the root down to the target is refused, and so is a real target outside the root, in the vault or on a source. Reads are judged the same way: a link that leads outside the roots or to a `data.json` is refused. `out/` is re-created on every run. `journal.jsonl`, `journal-replies/` and the run log `report.md` sit beside it and are only appended to.
- **The control runs first in every run.** A missed planted fault marks the run INCOMPLETE. The run's status is PASS only when every check holds. It is FAIL when a source changed, a telemetry field is empty, a Stage A check failed, or, in Stage B, a note has no passing B1 and B2 (a failed, interrupted, refused or missing call included) or dispatching stopped part way. The run on disk asserts PASS. B3 and B4 are the owner's persona read and never count in the status. Every output carries the contract epoch (`exec-brief-v1`).
- **Stage A** (no model; the control's reply is a fixture injected in place of the provider), rehearsal fixtures only:
  `EXEC_TRIAL=1 EXEC_TRIAL_ROOT="C:/tmp/exec-layout-trial" npx vitest run tests/trials/execLayoutTrial.test.ts`.
  Add `EXEC_TRIAL_SET=control` to run the control alone. Vault notes, listed as vault-relative paths in `<root>/notes.json`:
  `EXEC_TRIAL=1 EXEC_TRIAL_VAULT="C:/obsidian/Second Brain" EXEC_TRIAL_ROOT="C:/tmp/exec-layout-trial" EXEC_TRIAL_MY_NAMES="Owen Strand,Owen" npx vitest run tests/trials/execLayoutTrial.test.ts`.
  A note without a checked reading is read from its stored minutes through `legacyMinutes.ts` and marked *approximate*.
- **Stage B** (model calls through the running Obsidian's own provider over CDP) runs only after the owner approves it in chat. Use the vault command plus `EXEC_TRIAL_STAGE_B=1 EXEC_TRIAL_APPROVED=<n ≤ 5> EXEC_TRIAL_CDP_PORT=9222`. Stage B makes no call at all unless the control was loaded, every planted fault was caught and every meeting loaded; the run is then INCOMPLETE. Before the first call it checks every source again and reads the journal whole: a changed source, or a journal line that is no whole entry (`isJournalLine`; a run killed while it wrote one, a missing field, an unknown state), stops it with no call and a FAIL report that names the file or the line. At most 5 attempts are dispatched per epoch, retries included, and the count comes from the journal's `dispatching` entries. Each attempt is journalled before the call. Its reply is kept under a name made of the full dispatch key (epoch, note, the note's own sources with their hashes, prompt) and the attempt. A finished reply is reused only by the name and hash its `done` line recorded, so a changed source is never answered by an old reply. A kept reply that is missing, changed or no longer parses gives `reply-missing-or-changed` for that note (FAIL), never a throw. The run stops at an attempt that never finished unless `EXEC_TRIAL_REDISPATCH=<meeting id>` approves dispatching that note again. The run never makes an automatic retry and never reads the 21 Dec meeting.

## Meeting notes in levels (default off)

**Order of a note.** In short, Your actions, Decided, Still open, Needs an owner, Topics, Other people's actions, transcript link; empty parts are left out. The information layout keeps one `## Actions` section. The three action areas are found in one place, `meetingNoteOrder.ts`: readers read them where they stand, and every write is made to the note in the older one-section order (`toOrderOne`) and brought back (`inOrderOne` / `toOrderTwo`). A new writer of actions must go through it. Notes in the older order stay as they are until a remake in levels, which brings them to the new order also when their actions were reviewed. Under "Your actions" the first own name is kept in an unseen `<!-- aio-own-name … -->` comment, so a line's heading (part of its fingerprint) does not follow the setting. A plugin version older than this reads no actions in a note in the new order.

`meetingLevelsLayout` (needs what the brief layout needs; with both on, this one wins). `aio-layout: levels` or `info`, glance marker
`layout=`. A working meeting: In short, Decided, Still open, Actions (no owner yet, the reader, others), then folded Topics. An information
meeting: In short, What is new, What it means for us, Topics, Questions and answers, Terms explained, Asked of you (only on a clear request).

- **Off is byte-identical** (`tests/meetingLevelsOffPath.test.ts`); the setting is left out of the reading's digest unless on.
- **Two more calls.** A second check of the first reading for missed actions and wrong owners (`secondCheck.ts`), then the topics call
  (`levelsBuild.ts`). A check that fails keeps the first reading with one notice and is not read again; a topics call that fails keeps the
  note code can make alone.
- **Nothing generated stands without the talk** (`talkSupport.ts`): numbers, words and time words near the line it rests on. A fix or a
  missed action needs a quote the transcript holds; a promised owner is never replaced.
- **A translated note is checked less** (`talkLanguage.ts`): it is one where the talk's language, read from its own words, differs from
  the output-language setting. Then only times, numbers, names and quotes are held against the talk, so an invented sentence with none of
  them can stand. A language the code cannot tell counts as not translated, and every unsupported sentence is dropped. How much of a reply
  fails is never read as a sign of translation.
- **Every row of the reading stands exactly once**: above Topics, told by a topic bullet, or under "Also said".
- **Kind**: the model says it; code takes "information" only with fewer than two decisions and fewer than three agreed named actions. A
  remake keeps the note's kind. "Kind of meeting" in Update this meeting note switches it through the same remake; block ids, the ledger and
  Google tasks are untouched, and a list the person ticked, changed or sent stays whole.
- **A remake of the same talk** keeps In short (while Decided and Still open say the same), topics, what is new, questions and terms as the
  note shows them (`levelsKeep.ts`); only a part switched between Full and Brief takes new topics.
- **Review window**: only the unfolded meeting's own open actions are pre-ticked; folding takes those ticks back, the person's own stay.

## To review or done

One rule, `standing` in `reviewModel.ts`; the window lists **To review** first and **Done** as one closed list at the bottom.

- To review: an own or ownerless action is open, or anything is queued, failed, unknown, changed, quarantined or without an id, or the actions could not be read. A meeting with only other people's actions is to review until the person has chosen something in it (or said **Nothing to track here**).
- `aio-actions` carries it: the reviewing computer writes `reviewed` when a meeting is done and `pending` again for a new or changed action or an Undo (`markNotes`). The waiting page and its counter read only this value, so they agree with the window once it has read the notes. A hand edit of a `reviewed` note shows there only after the window has been opened.
- Where not every decision is known (another computer, or a take-over), a `reviewed` note with open actions nothing is recorded for stays done.
- Other people's actions are never dismissed to make a meeting done, so agendas and waiting lists keep them.

## A review shows what it will do

**Review meeting actions.** `groupRows` (`reviewModel.ts`) gives the reader's own rows first, then the ones without an owner, then other people's; the last two are folded with a count when the reader has rows of their own. A shared action ("Nina, Ben") is the reader's when one of its names is (`ownerKindOf`). A comma always parts two people, also in "Berg, Nina": a row shown to one Nina too many is seen and unticked, a missed one is not seen. **Send, Dismiss and Not mine act on nothing that is out of sight**: when a ticked row is folded away, the first press opens its place, says so and does nothing else. One line per choice says what it does.

**A changed note is shown as a result.** `applyNoteEdit` takes `result: { own }`; only the writes of a meeting note pass it, every other caller gets the line comparison as before. The window (`ChangeResultView.ts`) shows the lines that may be the person's own, what goes, what changed, what is new, then the note as it will read; the comparison is one click away, and nothing is written before *Use the new note*. The lists are code (`changeResult.ts`): a line that moved or got other marks is no change; another due date, tick or owner is; another time in the recording is not.
- **Whose line it was** comes from `<meetingId>.lines.json` in `plaud-processing/` (`appLines.ts`): the lines the app wrote, kept after each write and bound to the write id in the note's marker. No file, a broken one or another write id means "not known", and the window says so instead of guessing. It follows the 30-day rule of the meeting's other files.
- A new write path of a meeting note must call `keepAppLines` with the text before and after, or its lines count as the person's.

**Technical text is hidden, never changed.** In a meeting or voice note (known by `aio-note-type`) the `aio-` properties, marker comments, block ids and `[due:: ]` fields are hidden or drawn as words: Reading view by `meetingFieldsPostProcessor.ts`, live preview by `meetingLivePreview.ts` (decorations only; the line with the cursor shows its text), properties and the file-name title by `styles.css`. `aio-later` stays visible, because a person edits it.

## Someday and Project… in Review meeting actions (default off)

`meetingActionChoices`. On the person's own and unowned open, failed or changed actions. **Both are marks** (`src/ui/meetingChoices.ts`):
nothing is written or sent before Send, Undo is complete, and closing with a typed step asks once.

- **Someday** exists only while a routing rule for `someday_maybe` names a configured list that needs no date (`somedayDestination`, no fallback).
  The task has no due date and its report line starts `Someday:`, so no reader takes it for a next action.
- **Project…** (`MeetingProjectModal`): an existing project or a new one, and the first next step (one line, 1 to 300 characters, one
  `countsAsNextAction` accepts). At Send `fileResult` checks BOTH notes against the keep-out rules (the length cap aside, their text is not
  sent), writes the result as a plain bullet under `## Wanted results` with a link to the action's block (a repeat is found by that link),
  and only the step goes to Google Tasks, with `sourcePath` the project note and `projectId`. Never a checkbox: the weekly review would read it
  as a next action.
- A retry re-checks the meeting note too, found by `aio-meeting-id` (`checkTask`).
- The record keeps its shape: one optional field `project: true`, so a finished first step never reads as a finished result (Open from last
  time shows it as sent). Do not add a new `kind` or `state`: an older plugin would call the whole record corrupt.
- After Send the plugin takes nothing back: a sent step is changed in Google Tasks, the result line in the note.

## Review on the phone and any other device (2026-12-25)

The same window, ledger, outbox and rules on every device. Two mechanisms, and each works without the other's luck:

- **One id per send** (`sendIdentity.ts`): `exportIdFor(meeting id, action id, send)`, a hash, never random. The script (all three versions, unchanged) makes
  one task per id, also when it was finished or deleted since. `send` goes up only after a task exists and the person sends again (changed words, **Send as
  new**). A send whose outcome is not known goes again under its own id (**Send again**), old random ids included. The value is pinned by a test: changing
  the hash would send every action a second time. Google has the id with other words or in another list (`tasks-conflict`): no tick box; a second task only
  through **Send as new**, which the service checks too (`Selection.asNew`).
- **Decision files** (`decisionFile.ts`, `decisionFiles.ts`; one codec with the people files, `dataNote.ts`): `<config folder>/Decisions/aio-decisions-<12 hex of the
  device>-<year>[-<part>].md`, 500 decisions each, so a decision writes one small file. A device writes only its own and combines all of them before every
  reading and every decision (`takeShared`; no file is read again while its time and size are the same). `combine` is a union: the order of the files, how often
  they are read and a late old copy make no difference (`tests/decisionFile.test.ts`). The ledger in the plugin data stays as this device's own copy, and what is
  missing in its files is put back, so a sync service that silently keeps one of two versions loses nothing. No sync service is assumed, and the plugin data
  need not sync; when it does and another device's copy arrives, both are kept.

**Who may decide** (`reviewer()`): the device named in `meetingActionsDeviceId`, or one that has read `base`: the statement "every decision from before there were
such files is in my files, and it is this many". Files arrive one at a time, so the number is checked. An empty, cut-off or half-arrived set gives no right, and the
window says to open the other device once. A take-over (**Review on this device**) works without it and never says `base` itself. A device nobody named says it only
when no note and no line of the sweep report shows a decision it does not know.

**Order of an action's history**: `n` (the place its device gave it; old revisions have their `rev`), then failed < dismissed or not mine < queued < sent, then time.
Undo is one more revision, never a removal. `n`, `by` and `send` are optional and not part of `revisionMark`; older versions ignore them. Another device's queued send
is not judged here (`reconcileQueued(…, mine)`): it shows as "On its way from another device" and can be sent from here under the same id.

Rules: a new write of the ledger goes through `persist` (it puts the decision with the notes) and a new revision through `append` (it gives `n` and `by`). The
decision files are the plugin's own data: every reader of vault files leaves them out through `notPeopleFile`, like the people files.

## Known limits (recorded debt)

- The decisions log is a single device-scoped file replayed over the stored ledger; **segment rotation, verified checkpoints and compaction** from the design are not built yet.
- Review on several devices: a device with an older plugin version still sends under random ids and writes no decision file, so update all of them. Two computers that both import and share neither settings, plugin data nor the sweep report cannot know of each other. The third script version removes receipts after thousands of tasks: an id sent again after that, for a task deleted in Google, makes the task anew.
- Review's **Then** filing choice (leave / trash / move) is the sweep's own; filing a meeting note by hand is [Help me file notes](inbox-sweep.md#filing-a-note-from-the-waiting-page-help-me-file-notes), which keeps the journal, the import record and the tasks' sources in step with the move.
- Closing the window with ticked rows does not ask first.

## Where things live

`src/services/meetingPipeline/` (Plaud's transcript: `plaudTranscript.ts`; transcript import: `meetingTranscriptParse.ts`, `transcriptImport.ts`, `transcriptSourceText.ts`; names and people: `people/`; meeting inbox folder: `meetingInboxGate.ts`, `meetingInboxScan.ts`, `inboxRecording.ts`; journal, queue, runtime, egress, transcribe, generate, glance sections contract and parser, note format and writer, actions parser, ledger, review model, service, team copy), `src/services/plaudImport/plaudCheckScheduler.ts`, `src/ui/modals/MeetingActionsReviewModal.ts`, `MeetingTranscriptChooserModal.ts`, `PlaudAutoProcessConsentModal.ts`, `src/ui/components/PlaudStatusBar.ts`, `src/ui/utils/richClipboard.ts`.

### People links and Raise with… (weekly rhythm, Cluster F part 2)

The meeting note gains one optional property, `aio-attendees` (quoted links to the notes of the confirmed attendees), written only at four events (a summary with confirmed names is written, the names of a
finished note are confirmed or corrected, a person's note is made from the meeting's window, Link earlier meetings is confirmed). It is removed by `toModelText` wherever note text goes to a model or an
index, and never appears in Copy for the team or the Word export. In Review meeting actions an open action that is the person's own or unassigned can be raised on a person's agenda; the meeting is not
marked `aio-actions: reviewed` for a raised row until the window closes (`holdReviewed` / `releaseReviewed`). Details: [weekly-rhythm](weekly-rhythm.md).

## Found but not added

With "Update this meeting note" on, a remake never drops what it found. `leftOut.ts` compares the made body (and, for decisions and
Start fresh, the old note) with the written note; what is missing is kept in `plaud-processing/<id>.leftout.json` and listed at the
top of the update window with **Add**, **Not needed** and **Add all**. Invariants: the store is saved before the note write; nothing
is written to a note without a click; a line the person took out or declined is not offered again, one a remake itself drops is;
an added line is not recorded in `written.json`, so the list counts as touched and a later remake keeps it. `sameSaying.ts` is the
strict "one saying" test used there and to list a decision or question once. Off (setting not on): byte-identical.

## The recording goes to the bin after filing

Recordings exist to get a transcript. After the filing window moves a meeting note, `services/meetingPipeline/recordingCleanup/` may bin its
recording. The setting `recordingCleanup` is `unset` (ask the first time it would happen; closing the question keeps the file and asks again),
`on` or `off` (no reads, no tick box, filing as before). Not named `meeting*`: every such setting is part of a remake's fingerprint.

- **Every condition is a keep when unknown** (`cleanup.ts`, one test each): a written meeting with a recording (never a transcript import or
  voice note); the note outside the inbox folders, meeting inbox, import folder and Later folder, without `aio-later` or `aio-keep-recording`;
  every speaker named, or answered with Confirm or Skip; the transcript of this meeting readable and not running past the audio; the audio's
  length readable (ffprobe, so desktop only); at most 300 MB; the same bytes that were transcribed; not protected or kept out; Obsidian not set
  to delete permanently; exactly one reference in the whole vault, the note's own embed line.
- A stretch of more than 5 minutes without words, or a long silent end (over 3 minutes and a tenth), is **asked**, never guessed; the yes is
  for exactly those times.
- **Order:** checks, one last look with nothing awaited, `fileManager.trashFile`, then the player line is taken out of the note through `applyNoteEdit`; nothing is written in its place, and Undo puts it back. A refused note write puts the file back. A crash between the two leaves a missing embed and
  the file in the bin. Undo (in the filing notice) writes the file back from the bytes that were hashed.
- "Keep the recording" in the filing window writes `aio-keep-recording`.
- The names window says when there is no recording to play.
- Filing by the inbox sweep or by hand bins nothing. A folder of test recordings is kept by making it a protected folder.

**Voice notes** in which two or more people speak are named like meetings (note line, menu, waiting page) and their recording follows the same clean-up rule. A voice note with one speaker is left alone. `speakersOf(path)` finds the one to name; `meetingOf` stays meetings only.

**Names, actions, file:** while a speaker who says something has no name, "Review the actions" says so with a Name button and ticks nothing beforehand. Saving names offers "Review N actions" (after a summary rewrite, the finished message does). A meeting with nothing left to decide, still in the inbox, is offered "File".

**Naming after filing:** saving names (Confirm, Skip, Skip all) for a note that is already filed runs the recording clean-up, with the same question, message and Undo (`cleanAfterNaming`). A note still waiting to be filed is left to filing, without a message.

## A meeting whose note is gone, and labels left in a note (2026-12-28)

**Make a note** (waiting page, a meeting row with no note). `processingRuntime.makeNote(meetingId)` works from the transcript file that is
there; nothing is transcribed again, and the summary goes to the AI through the same consent check as any meeting (no approval: refused,
nothing created). The journal record is saved first (`again: 'stub'`), then an empty claimed note, then `again: 'made'`; a stop in between
is finished at the next start, and a second press does nothing. The queue does not work on a `stub` record. A meeting that waits for names
gets its note back and goes on waiting. Actions the person had decided on (`remadeNote.ts`) are written back under their old ids and in
their old words, and a newly read action that says the same is not added, so nothing sent to Google is offered as new. Where the record
stands on another computer the row offers Remove only.

**Names in the whole note.** Saving names also replaces the labels in the words of every action (a queued or sent one included: its record
follows the note, the Google task is never changed) and in an embedded `## Transcript` section (speaker position only: what somebody said
about "Speaker 1" stays). "Speaker 1" never matches "Speaker 10". A finished note that still has labels gets the row **Put names in**
(`putNames`, no AI). An action gets an owner only from the write's own record of who spoke; never from its words, so a note written before
that record keeps its actions under "Unassigned".
