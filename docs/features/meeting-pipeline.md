# Meeting and voice-note pipeline (Plaud)

Builds on [Import Plaud meetings](plaud-import.md). Everything here is **default off** and **byte-identical when off**: with `plaudAutoCheck`, `plaudAutoProcess` and the consent unset, the importer, the capture inbox and the sweep behave exactly as before.

## What it is

1. **Check for new recordings** (`PlaudCheckScheduler`, an `IntervalJob`): a scheduled and manual *list only* — it never imports. The picker shows a sticky status line, a per-row **Meeting / Voice note** type (guessed from duration, `guessRecordingKind`; a chosen kind is never changed) and a collapsed **Already handled** group. A status-bar badge shows the new count.
2. **Automatic processing** (opt-in, consent): each imported recording is transcribed, summarised and written as a meeting or voice note. State lives in the **processing journal** (data key `plaud-processing`, fail-closed, write-ahead stages `importing → queued → transcribing → transcribed → generating → generated → writing → written`, plus `failed`, `kept-out`, `released`). Concurrency 2, large audio one at a time.
3. **Meeting note format**: *At a glance* callouts (every key fact grounded in a transcript timestamp or dropped), `## Actions` grouped by person with `^aio-xxxxxx` block ids, then `## Detailed minutes` (checkboxes defused). A **voice note** has a summary, ideas and a flat Actions list.
4. **Review meeting actions** (`review-meeting-actions`): one window over every claimed note. Mine rows start unticked; other people's rows can only be *tracked as waiting for*; unassigned rows can be *claimed*; a line without an id gets one through a reviewed edit. Send goes through the **existing sweep outbox** (`commitReview` → `sendApproved`) as `routingMode: 'routed'` tasks with a frozen target and wire, so nothing reaches Google Tasks unless the person ticks it.
5. **Copy actions for the team** (`copy-meeting-actions`): `text/html` + plain text on the clipboard, grouped by person; reads the editor, writes nothing.

## Invariants — read before changing it

- **Consent binds to recipients, not to a toggle.** `plaudAutoProcessConsent` stores `{at, recipients:{transcription, diarization|null, llm}}`. `resolveMeetingEgress` is the one resolver for the consent screen and for every dispatch; a mismatch pauses the whole queue with `plaud-process-consent-stale` (no key fallback, no silent endpoint or deployment change).
- **A note is claimed at birth.** `aio-meeting-id` (+ `aio-note-type`) is written by the importer, before any model call. `hasMeetingClaim` is key-based (any value) and used by the **capture inbox** (`meeting-pipeline` skip) and the **sweep** (`meeting-note` skip), independent of every setting; `isMeetingNote` is the strict check (uuid + known type) that gates sendable rows, Copy and Regenerate. A transcript file carries `aio-transcript-of`, never the meeting key.
- **Crash safety.** The transcript file is published with an op id recorded in the journal first; `adoptPublishedTranscript` re-adopts a created-but-uncommitted file with **zero** provider requests. The note write persists `writing` + a write id, and the note carries `<!-- aio:meeting-glance write=<id> -->`, so a repeat is a no-op.
- **The writer never destroys the person's text.** An untouched import (title + audio embed) has its body replaced; an edited note keeps its text and the sections are inserted after it; a note with its own `## Actions` is refused (`plaud-process-note-has-actions`). Regenerate replaces **only** the two owned blocks.
- **Decisions are a revisioned ledger** (`meeting-actions` data key + backup + a per-device append-only log). A revision is *final* only for the fingerprint it was made for (text, due, owner source, kind — never mine/other and never the transcript time), so an edited line shows **Changed since sent**. Export results are applied by `exportId` to the owning revision only. `queued` is made durable **before** `commitReview`; `reconcileQueued` turns an uncommitted one into `failed` (never re-sent).
- **Outbox additions are meeting-only.** `ApprovedTask.source/meetingId/blockId/remoteTaskId/attemptedAt` are set and kept only on meeting tasks (`carryRoutedFields`, `applyExportResults`, `mergeExportStates`); a meeting task sends its **approval snapshot** (`checkSource(..., snapshotSend)` checks existence + guard, not the whole-note hash). Every other task is unchanged.
- **One reviewing device.** Decisions are written only on `meetingActionsDeviceId`; another device opens read-only until the person chooses *Review on this device*.

## Known limits (recorded debt)

- The decisions log is a single device-scoped file replayed over the stored ledger; **segment rotation, verified checkpoints and compaction** from the design are not built yet, nor is cross-device `meeting-actions-ledger-conflict` detection beyond the data-key basis check.
- Review's **Then** filing choice (leave / trash / move) is not offered; sent notes stay where they are.
- Closing the window with ticked rows does not ask first.

## Where things live

`src/services/meetingPipeline/` (journal, queue, runtime, egress, transcribe, generate, note format and writer, actions parser, ledger, review model, service, team copy), `src/services/plaudImport/plaudCheckScheduler.ts`, `src/ui/modals/MeetingActionsReviewModal.ts`, `PlaudAutoProcessConsentModal.ts`, `src/ui/components/PlaudStatusBar.ts`, `src/ui/utils/richClipboard.ts`.
