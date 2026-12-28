---
name: run-test-app
description: Build this plugin, run it in a separate test Obsidian with made-up notes, take computer and phone-width pictures of a real screen, run a quick test and close only what was started. Use when asked to run, start, open, screenshot or try the app, or to check a change in the real app.
---

# Run and test the app

Run every command from your own checkout (a linked worktree is best). Never `cd` to another one.

**Other sessions may be on this computer.** In a new worktree run `npm ci` and `npm run skills:hydrate`.
If `scripts/.claude-skills/fleet.mjs` then exists, run `npm run build:quick` and full test runs under its
lease (`npm ci` and a single test file do not need it). `--wait` is in minutes; without it a busy lease
refuses and the command does not run. `--id` is any name for you.

```
node scripts/.claude-skills/fleet.mjs lease run --kind gate --id <your-name> --wait 30 -- npm run build:quick
```

The test app is its own copy, so it cannot disturb another one. If whoever coordinates your sessions asks
for a lease around every Obsidian run, follow that.

## Steps

1. **Build** (under the lease above, where it applies):

   ```
   npm run build:quick
   ```

   `build:quick` skips the test type-check, so it is not a push gate: see Build Commands in `AGENTS.md`.

2. **Start the test app.**

   ```
   node scripts/test-app.mjs start
   ```

   It makes a new vault of made-up notes and a new user-data folder under the OS temp folder,
   copies your build in, starts Obsidian there and switches the plugin on. It also copies the newest app
   update file (`obsidian-x.y.z.asar`, nothing else) from the owner's Obsidian folder, or the new copy
   would run the older installed app.
   Obsidian somewhere else: set `OBSIDIAN_EXE`.

3. **Look at one screen.**

   ```
   node scripts/test-app.mjs shot
   ```

   It prints two files, one at computer and one at phone width. **Open both and look at them.**
   The default screen is the plugin's full window. For another, give its command id
   (ids are in `src/commands/`), and a note to have open if the screen needs one:

   ```
   node scripts/test-app.mjs shot ai-organiser:<command> "Projects/Garden shed.md"
   ```

   A file is replaced when you shoot the same command again: copy a "before" picture elsewhere first.

4. **One quick test.** A file in `tests/` that covers your change (search it for the name you changed). With no change, for example:

   ```
   npx vitest run tests/actionRegistry.test.ts
   ```

   More: Testing Approach in `AGENTS.md`.

5. **Close.**

   ```
   node scripts/test-app.mjs stop
   ```

For clicking through a flow, attach Playwright to the running test app: the port is the first line
of `profile/DevToolsActivePort`, next to the `vault` folder `start` printed. Helpers such as `runCommand` and
`openVaultFile` are in `scripts/persona-harness/driver.mjs`. Do **not** use its `launchOrAttach`
here: it is for runs on a real vault.

## Traps

- **One Obsidian per user-data folder.** Starting Obsidian without its own folder just hands over to
  the running one, which holds somebody's real notes. Never use the owner's vault, and never close an
  Obsidian you did not start: no `taskkill /IM`, no `Stop-Process -Name`. `stop` ends only the
  processes that use this checkout's own temp user-data folder. Other sessions may have test copies open.
- **Old code keeps running.** Obsidian loads `main.js` once, and a reload can leave old code behind.
  After any change: `stop`, `npm run build:quick`, `start`. `shot` refuses when `src/`, `main.js`, `styles.css` or `manifest.json` changed.
- **Screen off or window covered:** drawing crawls or stops, and a working plugin looks as if it never
  loads. `start` passes the flags that help (`LAUNCH_FLAGS` in the script); pass them too if you
  start Obsidian by hand.
- **Deploying.** In a linked worktree a build deploys nowhere, and that is right. In the main checkout
  it copies itself into the vaults in `deploy.local.json`, the owner's included, so do not build there.
  `docs/features/build-and-deploy.md` has the deploy rules; its manual steps are not for this task.
- **A phone-width window is not a phone test.** It shows how the layout takes a narrow width.
  `Platform.isMobile` stays false, and touch, the keyboard and phone memory limits are not there;
  emulated touch does not count either. Report "phone width checked, not tested on a phone".
- **No AI keys** are in the test vault. A screen that needs a model shows its setup or error state;
  never copy keys from a real vault.

Before changing what you see: `docs/features/obsidian-conventions.md`.
