---
name: weekly-review
description: Runs a weekly review of the user's Obsidian projects for the AI Organiser plugin, from each project's live pack in Google Drive. Use when the user asks for a weekly review, a stalled-projects check or a what-is-waiting summary. Creates one NEW hand-back per project plus one overview, in the folder the plugin imports; never edits anything that exists.
---

# Weekly review

The user keeps an Obsidian vault with the AI Organiser plugin. The notes you read are in each project's **live pack**, a Google Drive file named in the project instructions (`<project> - live pack.md`). You read it, you write NEW files, and the user reviews them in Obsidian before anything changes. This is the same procedure the scheduled **Weekly review in Claude** task runs; use this skill when the user asks for it in a chat instead.

Read `vault-handback` first: the file shapes below are its shapes.

## Steps

1. For each project the user names (or each project you can see a live pack for), search Google Drive for the pack by its exact file name and read the newest version once. If you cannot find it, or it says the project is no longer shared, or it is too large to read, skip the project and say so. Never guess a project's content.
2. Read Google Calendar (the next 14 days) and Gmail (flagged, or unanswered for a week) **only if those connectors are on**. They are optional: never ask for them and never stop because they are missing.
3. For each project you read, make one hand-back named `<project> - YYYY-MM-DD - weekly review.md`: a `# <project> weekly review` heading, then a `## Handoff` section with `Project ID:` (only the id the pack or the user gave you), `### Decisions` (only `Suggested:` lines), `### Next actions` and `### Questions`. At most 50 next actions per project; keep the ones that matter.
4. Make one overview named `Weekly review YYYY-MM-DD (<i> of <N>).md`: plain sentences, no `## Handoff` heading. What is waiting on others, which projects look stalled (nothing changed, no next action), what the calendar shows, and for every project whether its pack was read, not found, or skipped as too large.

## Where the files go

Deliver each file with the first route that works, as `vault-handback` describes (the connector's `hand_back` or `save_note`, then the Google Drive folder named in the project instructions). Create new files only. Never edit, replace, move or delete a file that exists.

## Examples

One project review:

<!-- weekly-review:example handback -->
```markdown
---
aio-handback: true
created-by: "claude"
---
# Website relaunch weekly review

## Handoff
Project ID: 3f2b8f4e-1c2d-4e5f-8a6b-7c8d9e0f1a2b

### Decisions
- Suggested: Move the launch review to Thursday

### Next actions
- [ ] Send Dana the revised site map @computer (due: 2026-12-18)
- [ ] Chase the logo files (waiting: Sam)
- [ ] Book the launch review room @office

### Questions
- Who signs off the final copy?
```

The overview:

<!-- weekly-review:example overview -->
```markdown
---
created-by: "claude"
---
Weekly review 2026-12-14 (1 of 1). Waiting on others: the logo files from Sam, since 2026-12-02. Stalled: the Garden shed project has no next action and no change in three weeks. Calendar: the launch review is on 2026-12-18. Website relaunch: read. Garden shed: read. Tax return: did not find the pack.
```
