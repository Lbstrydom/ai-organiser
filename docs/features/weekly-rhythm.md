# Weekly rhythm: return dates (Cluster E, "Bring back on")

One switch, `weeklyRhythm` ("Weekly review, return dates and agendas"), default off, drawn next to "Help me file notes" by `src/ui/settings/weeklyRhythmSetting.ts`.
It is a setting, not a feature id. The gate is `weeklyRhythmOn(settings)` in `src/services/rhythm/rhythmGate.ts`: the switch **and** an inbox feature
(`filingFeedActive`, shared with filing, not copied). `laterOn(settings)` = filing on **or** rhythm on: the one question "does `aio-later` mean anything".
Both off = store, page, menu, windows and settings exactly as before (`tests/weeklyRhythmOffPath.test.ts` pins it).

## What this part builds

- **Return date on any note.** `aio-later` (rule in `laterDate.ts`) now counts on any markdown note in the vault while the rhythm is on, not only in the inbox.
  `scanInbox` still makes one pass over the metadata cache (no file read); `rhythmOn` adds `due` (notes whose day has come) next to `setAside` and `dueAt`.
  The store's day timer covers the day with no vault event. An unreadable date counts as due (a typo never hides a note); `aio-later:` with no value is no date.
- **Back today** is the last group of the waiting page (`ProcessGroup` `backToday`): `backTodayItems` in `src/services/rhythm/backToday.ts`. A note another group
  already lists (a meeting with actions to decide, a note to file) stays there; each note is on the page once and counted once. Buttons: Open, Later (the
  shared date choices, `BringBackModal`), Done (removes the property). "since 1 March" shows only when the day has passed.
- **Protected folders.** A due note in a protected folder is listed with Open only and the line "In a protected folder…"; the row is `uncounted` (not in the
  count, not in the status item) and is never written. A future date there is ignored. People files are left out everywhere.
- **Filing keeps a future date (D4).** `fileNote` passes `keepFuture = weeklyRhythmOn(...)` to `takeLater`; a date still ahead stays on the filed note (the receipt's
  `later` is `null`, so Undo has nothing to put back), a date that has come is taken off as before. The filing window says "Comes back on 1 March 2027." Rhythm off: taken off, as before.
- **Bring back on…** (`bring-back-on`, icon `clock`, search words tickler / remind / snooze): `BringBackModal` knows a path and nothing else. Registered at load while the
  gate is true and asks again when run. It is search-only in the registry: the menu place belongs to the menu cluster (the tasks group is at its limit of 9 and stays so).
- **The shared choices.** `src/ui/components/LaterChoices.ts` (tomorrow, next week, pick a date) is used by the filing window and the Bring back on window.
- **Switching off** with dates on notes that will no longer come back shows a notice with the count (`countDatedNotes`); the dates stay in the notes. A change shows the plugin's reload prompt in the row.

## Agendas, part 1 (Cluster F, Phases 3 and 4: services only, no window yet)

Everything below is behind the same switch and does nothing while it is off (`tests/weeklyRhythmOffPath.test.ts`). The windows that call it (the person picker,
raise rows, Undo, Next meeting, the dated person row) are part 2.

- **The people folder** (`peopleNotesFolder`, empty = no agendas), drawn below the switch only while it is on. `validatePeopleFolder` (`personNotes.ts`): must exist, may not be
  protected, an inbox folder or a plugin output folder, nor contain or sit inside one; the reason is said when the field is left, nothing invalid is saved.
- **Finding a person** (`personNotes.ts`): names (file name, `aliases`) come from the metadata cache, indexed once by normalised name (case and spaces ignored). One exact match =
  found; several = asked (`ambiguous`, with folders); none = asked (`none`: same first name first, then everybody, `make` = the typed name). People files of the meetings are never a person.
  `lookupPerson` is the one rule Phase 6 reuses. Topics are read with `cachedRead` only for notes whose headings show an Agenda, once per change (`readTopics`); an unreadable or over-1-MB note is
  `unavailable`, never "no topics", and a failed read is not remembered.
- **The Agenda section** (`agendaSection.ts`, pure): the first heading "Agenda", any level, outside code and the properties; ends at the next heading of the same or higher level;
  topics are top-level checkbox lines, only unticked ones are open. `insertTopic` adds after the last topic (and what is indented under it), else under the heading, else a new
  `## Agenda` at the end; every other byte stays; CRLF kept.
- **The alias** (`addListItem` / `addAlias` in `src/utils/frontmatterBlock.ts`): always writes a list; takes none, empty, one-line list, multi-line list or one plain value; any other
  form (mapping, block scalar, number, damaged block, key twice) writes nothing (`frontmatter-list-unwritable`, shown as `person-alias-unwritable`). Read back and compared. `addListItem` is the list-property writer Phase 6 reuses.
- **Raising** (`raiseTopic.ts`): `raiseTopic` puts `- [ ] <words> <link>` through `applyNoteEdit` on the live text (no diff window), with the alias in the same write when asked. The same
  open line already there = `added: false`; a ticked one does not count. A new person's note (`{ newName }`) is made only from a name `sanitizeFileName` leaves unchanged (1 to 100 characters,
  no leading dot, none of `# ^ [ ]`), directly in the folder, never over an existing note (also capitals-only), holding the heading and the topic. Raise, Undo and closing run in **one queue per plugin**.
  `removeTopic` takes one raise back: the line goes only with the last open raise resting on it, only if a raise of this session added it, and only if it still stands exactly once, open and
  unchanged, inside the write. `lookTopic` is the look that comes before an Undo changes anything. **Closing a window makes its raises final** (`closeRaiseWindow`): a line a final raise rests on
  survives every later Undo, also in a window already open; a write under way at close finishes first.
- **Reopening a meeting action**: `dismissForRaise` (the same final dismiss as `settle`, returning the receipt) and `undoRaise` (`MeetingActionsService`). The record only grows, so Undo is one
  more entry in the existing shape: state `failed`, code `undone`, no export id, a fingerprint that matches no line; `rowStatus` reads it as open, nothing reads it as a failed send, an older
  version decodes it. Only when the latest entry is the one this raise made.
- **Sweep item keys** (`addRaisedItemKeys` / `removeRaisedItemKeys` in `sweepCommit.ts`, in the sweep's own queue): a raised item's keys are remembered so the sweep does not offer it again;
  Undo removes exactly the keys the raise added, from the note's current list, and refuses with `sweep-keys-moved` (nothing changed) when the note moved and its keys are not under the path.
- **What you wait for** (`reportItems.ts`, `readReportItems` in `sweepReport.ts`): one parse of the report per change of the file (`readReport`: `absent`, `ok`, or `failed`, never an empty list for
  a failure; over 2 MB is not read). `waitingByPerson` joins the open `Waiting for <name>: ` lines to a person by the same exact rule, oldest first; the old `Waiting: ` has no name and joins nobody.
  `tickReportItem` (Done) ticks one line by id through `applyNoteEdit` in the approval queue; `report-line-gone` when it is gone. A task in Google Tasks stays as it is.
- **One text for a person** (`personAgenda.ts`, `personAgendaText`): "Anna: 4 topics to raise, waiting for 2 things", a zero part left out, an unreadable agenda said, a failed report
  "What you wait for could not be checked." Back today, the meetings and the review's agenda step all use it.
- **The name in a new sweep line** (`sweepLineText.ts`): with the switch on and the name known, a waiting item is written `Waiting for Anna: <text>` (the form of the meeting actions) when the
  name reads back exactly from the line the report will hold (at most 60 characters, no ": ", no link or escape characters); otherwise, and with the switch off, it is `Waiting: <text> (Anna)` as always.
  Old report lines are never rewritten. Every reader of the old form takes both: `kindOfText` (`tasksRouting.ts`), `legacyTaskKeys` / its prefix (`sweepItemIdentity.ts`), `readReportItems`, the
  report's Done (`tickDone` works by id); `tests/reportItems.test.ts` gives both forms to each. The setting's text says a Tasks query of your own on "Waiting:" has to look for "Waiting".

## Agendas, part 2 (Cluster F, Phases 5 and 6: the windows and the links between meetings and people)

- **Where "Raise with…" is** (`MeetingActionsReviewModal`, `InboxSweepReviewModal`; shared parts in `ui/raiseHost.ts`, `PersonPicker.ts`, `RaisedRow.ts`): only with the switch on, an inbox feature
  on and a people folder set (`raiseAvailable`). In the meeting window on an open action that is the person's own or unassigned (`meetingRowChoice`); another person's action only has Track waiting.
  In the sweep window on a next action, a project or a someday item that is new, never in quick mode, never on a waiting item. Raising replaces the task and sends or changes nothing in Google Tasks.
- **Order** (`raiseFlow.ts`): Raise = topic first, then the decision (meeting) or the saved keys (sweep); pressing again with the same `raiseId` finds the topic. Undo = look, reopen / remove keys,
  remove the line last; if the removal fails the second step is taken back, and if that fails too the code is `raise-undo-failed` (the matter is in both places, never in neither). The window
  owns this order; `RaiseHost` only draws.
- **`aio-actions: reviewed` waits** (`holdReviewed` / `releaseReviewed` on `MeetingActionsService`): a meeting with a raised row is not marked reviewed until its window closes; closing makes the raises final.
- **Back today and under a meeting** (`backToday.ts` `withAgendas`, `agendaRows.ts`, `PersonAgendaRow.ts`): a due person's note carries the one text with a fold of waiting lines (Open, Done =
  `tickReportItem`); under a recorded meeting the same row for the people who were there (and the owners of other people's actions), read after the window is drawn. Next meeting… writes
  `aio-later` through `setLater` only when the person's note has no future date.
- **`aio-attendees`** (`attendeeLinks.ts`): quoted `[[links]]` to the notes of the confirmed attendees, written in one `applyNoteEdit` edit with `addListItem` / `removeListItem`. Only confirmed
  names, only a person with exactly one note under that name, never the user's own names, only a note that has `aio-meeting-id`. **Four events only**: (1) a summary with confirmed names is
  written (`MeetingNamesService.writeEnded`), (2) the names of a finished note are confirmed or corrected (`answer`; only the people who changed), (3) a person's note is made or an alias ticked
  from a meeting's window (that meeting only, then the question about earlier ones), (4) the person confirms Link earlier meetings. Never at start, after a sync, in the background or when the
  switch is turned on. A failed link says so in one line and never undoes the summary, the names or the topic. A remake keeps the property (`withMeetingFrontmatter` keeps what is there).
- **Link earlier meetings** (`earlierMeetings.ts`, `LinkEarlierMeetingsModal`, command `link-earlier-meetings`, search-only; the tasks menu group is unchanged): the list is read from the metadata
  cache and the people files; a box starts ticked only when the name is two words or more and is the note's own file name. One edit per meeting; the summary says how many were linked and
  how many were refused ("in a protected folder").
- **Last met** (`personMeetings.ts`, `ui/personMeetingsBlock.ts`): drawn, never written, in Reading view (post-processor) and Live Preview (block widget below the properties), and as a line in the
  Back today row. The newest meeting dated today or earlier; future and undated meetings are listed last and never count; one meeting id counts once. The index is dropped when a meeting note
  changes, a markdown file is made, renamed or deleted, or links resolve again.
- **Note text seams** (`tests/noteTextSeams.test.ts`): `toModelText` removes `aio-attendees` from the opening properties only (same string for a note without it); every caller of `toModelText`
  is listed with its class. Copy for the team and the Word export never contain the property. The agent index lists links, so the setting's text says once that the names of those notes can be seen.

## Not in this part

The weekly review mode (G).

## Tripwires

- A new reader of `aio-later` must ask `laterOn`/`weeklyRhythmOn`, never `noteFilingOn` alone, and must leave out people files (`tests/peopleFileReaders.test.ts`).
- Any write of the property goes through `laterNote.ts` (`applyNoteEdit`, live text, verified) and honours protected folders.
- Off must stay byte-identical: add to the golden tests, not only a new test beside them.
- A person's note is the user's own text: change only the Agenda section and the `aliases` property, through `applyNoteEdit`, and write nothing when the properties cannot be read safely.
- A new reader of a waiting line takes both `Waiting: ` and `Waiting for <name>: `; add it to the parity test in `tests/reportItems.test.ts`.
- Anything that reads a meeting note's text for a model or an index goes through `toModelText` or is classified in `tests/noteTextSeams.test.ts`; a new writer of `aio-attendees` is one of the four events or does not exist.
- `RaiseHost` draws and the window decides: do not add a raise step to a row without an Undo that takes it back in the reverse order.
