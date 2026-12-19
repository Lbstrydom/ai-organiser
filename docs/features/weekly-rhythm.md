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

## Not in this part

Agendas (F), the weekly review mode (G), the people-folder setting below the switch. The switch exists and does nothing else yet: those parts read `weeklyRhythmOn`.

## Tripwires

- A new reader of `aio-later` must ask `laterOn`/`weeklyRhythmOn`, never `noteFilingOn` alone, and must leave out people files (`tests/peopleFileReaders.test.ts`).
- Any write of the property goes through `laterNote.ts` (`applyNoteEdit`, live text, verified) and honours protected folders.
- Off must stay byte-identical: add to the golden tests, not only a new test beside them.
