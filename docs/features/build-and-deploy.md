# Build, Test and Deploy Detail

Moved out of [AGENTS.md](../../AGENTS.md) so the canonical file stays invariant-sized.
AGENTS.md keeps the build and test commands; the integration-test roster, manual test
steps and deployment verification are here.

**Automated Integration Tests** (`scripts/automated-tests.js`, run by `npm run test:auto`):
- TypeScript compilation verification
- i18n completeness (every `Translations` key implemented in `en.ts` — English is the only locale since zh-cn was retired 2026-06)
- Template syntax validation (Bases `filters:` syntax)
- Filter injection logic (folder filtering for dashboards)
- Sanitization pipeline verification
- Settings defaults validation
- Command registration checks
- Import/export consistency

**Manual Testing**:
1. Build plugin: `npm run build`
2. Copy `main.js`, `manifest.json`, `styles.css` to Obsidian plugin folder:
   - **Deploy path**: `C:\obsidian\<vault-name>\.obsidian\plugins/ai-organiser/`
3. Reload Obsidian (Ctrl/Cmd+R or restart)
4. Test with various LLM providers and features

See `docs/usertest.md` for manual testing checklist.

## Deployment Verification

**Local dev auto-deploy**: `esbuild.config.mjs` copies `main.js`/`manifest.json`/`styles.css` to the vault plugin folder(s) listed in the gitignored `deploy.local.json` (or `AIORG_DEPLOY_TARGETS`, `;`-separated) after every build (`npm run dev`/`build:quick`/`build`). Each target is parent-guarded (skipped silently on machines/CI without that path). The manual steps below remain a fallback / for other machines. **Auto-deploy is skipped in a linked git worktree (fail closed if git cannot be read; set `AIORG_DEPLOY_FROM_WORKTREE=1` for a deliberate test deploy; `scripts/deployGuard.mjs`). **Users are not served from this step** — they get releases from the community store (see Version Management → Releasing).

**Always verify deployment after building.** Stale builds in the Obsidian vault cause confusion when changes appear not to work.

### Deploy Path
```
C:\obsidian\<vault-name>\.obsidian\plugins/ai-organiser/
```

### Required Files to Deploy
After `npm run build`, copy these files to the deploy path:
- `main.js` (required)
- `manifest.json` (required)
- `styles.css` (required)

### Verification Steps
After every build, verify the deployed files are current:

```bash
# Check repo build timestamp
ls -la main.js

# Check deployed file timestamp
ls -la "<vault>/.obsidian/plugins/ai-organiser/main.js"

# Deploy if timestamps don't match
cp main.js manifest.json styles.css "<vault>/.obsidian/plugins/ai-organiser/"
```

### Common Issue: Stale Builds
If changes don't appear after Obsidian restart:
1. Compare timestamps between repo and vault
2. Check file sizes match
3. Re-deploy all three files
4. Restart Obsidian completely (not just reload)

### Quick Deploy Command
```bash
npm run build && cp main.js manifest.json styles.css "<vault>/.obsidian/plugins/ai-organiser/"
```


## Architecture drift: what red means

`npm run arch:refresh` and then `npm run arch:drift` compare every function in the repo and score the near-identical ones
(`npm run arch:duplicates` lists them). Run both on `main` in the main checkout after a change that adds helpers, and at least before a release.
Agreed with the owner of the tooling (2026-12-20):

- **A red result is cleared, never left.** Each repeated function is merged into one home, or carries a written reason above it:
  `// @duplicate-justification: target=<file>:<symbol> reason=<why>`.
- **In `src/` size does not matter.** A copied one-liner is merged too, because a fix to one copy misses the others. Small shared helpers live in
  `src/utils/smallHelpers.ts`, value checks in `src/utils/typeGuards.ts`.
- **Copies only between tests matter from six lines up.** Shorter ones may stay, but look in `tests/helpers/` first. The tool cannot judge
  `src/` and tests apart yet, so a red score made of short test helpers alone is named as such in the report.
- **The threshold is not raised to get a green result.** That is the repo owner's decision.
- **A run that could not measure is a failure to report**, not a pass.
