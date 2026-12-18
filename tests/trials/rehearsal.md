# Exec layout trial: dress rehearsal (plan meeting-note-exec-layout, C7 and C8)

Stage A ran end to end on the control and on four invented meetings in `tests/trials/fixtures/`. The meetings are a town hall, a partner
meeting and a legal meeting (all legacy shapes, read through `legacyMinutes.ts` and marked approximate) and a handover with an agenda
and later notes (a checked reading). No model was called and no vault file was read.

## How it was run

- Always, as unit tests on a memory file system (and one disk test in the OS temp folder for real links): `npx vitest run tests/trials/execLayoutTrial.test.ts` (23 passed, 1 skipped: the run on disk).
- On disk, the control alone, writing only under `C:\tmp\exec-layout-trial\`:
  `EXEC_TRIAL=1 EXEC_TRIAL_SET=control EXEC_TRIAL_ROOT="C:/tmp/exec-layout-trial" npx vitest run tests/trials/execLayoutTrial.test.ts`
  (10 passed).

## What the rehearsal records

| Check | Result |
|---|---|
| Outputs written (brief, refs with epoch, criteria, persona sheet, prompt; `out/report.md`) | yes, 5 notes; on disk the control's five files and the report |
| A1–A8 on every note | all pass (control, town hall, partner, legal, handover) |
| Source hashes unchanged after the run | yes; a planted change to `legal.json` during the run fails it (FAIL) |
| Telemetry filled on day 0 (sections, bullets, words, request against budget, windows) | yes, no empty field |
| Control's four planted faults caught | yes: duplicate risk R1 left out as `twice`, "3 more weeks" dropped as `ungrounded-number`, the bullet citing the action A3 dropped as `not-placed-at-top`, 7 worth ids gave 5 shown and 2 under Also discussed |
| A control reply that lacks the planted faults | run INCOMPLETE |
| Journal: restart reuses every done reply (no second call) | passed with a fake provider |
| Journal: deleted `out\` still reuses (the journal is outside it) | passed |
| Journal: an interrupted attempt stops the run until approved again; then marked abandoned, one new call | passed |
| Journal: approval exhausted at 2; never more than 5 whatever is approved; no automatic retry | passed |
| Output root inside the vault, holding the vault, or overlapping a source | refused, nothing written |
| A journal, run log, reply folder or `out` that is a link into the vault or onto a source (in memory, and on disk with a real symbolic link and junction) | refused, the linked note untouched |
| A source permitted through a link that leads outside the roots or to a `data.json` | refused |
| Stage B with the control missing, any one planted fault missed, or a meeting that did not load | no call made, INCOMPLETE |
| Stage B with a failed call, a reply that fails B1/B2, an interrupted attempt or the approval used up | FAIL, with sources checked and the report written |
| A changed source with the same prompt; a kept reply whose bytes changed or that is cut off mid-file | dispatched again under its own reply name; the changed or unreadable reply is not used (FAIL, no throw) |
| A Stage A failure in one invented meeting with a complete canary | FAIL, and the acceptance check the run on disk uses rejects it |

What the rehearsal found: the first run failed A4 on the three legacy notes, because the harness kept the classic guidance line ("Ticks mark…"). The production remake removes that line from a lean or brief note (`withoutGuidance`). The harness now does the same, and A4 passes. This came from a difference between the harness and production, not from the layout.

## Canary per run

Copied from the control section of each run's `out/report.md` (written outside the repository).

| Run (UTC) | Stage | Set | Canary | Status |
|---|---|---|---|---|
| 2026-12-18T20:36:05Z | A | control | all four planted faults caught | PASS |
| 2026-12-18T20:54:00Z | A | control | all four planted faults caught | PASS |
| 2026-12-18T21:16:11Z | A | control | all four planted faults caught | PASS |
| 2026-12-18T21:28:18Z | A | control | all four planted faults caught | PASS |
