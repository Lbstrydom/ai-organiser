/**
 * @fileoverview The consumer `skills:hydrate` bootstrap: copy the synced tooling tree
 * and its bundle stamp from a repo's main checkout into a linked git worktree.
 *
 * UPSTREAM-OWNED. The sync writes this file to `.audit-loop/hydrate-bootstrap.mjs` in
 * every consumer, where it is TRACKED (commit it with the rest of the sync's output). A
 * bug here is fixed in claude-engineering-skills and re-synced, never patched in place.
 * Plan: docs/plans/consumer-hydrate-bootstrap-hardening.md (source repo only).
 *
 * **Why a tracked file and not the old `node -e` one-liner.** `scripts/.claude-skills/`
 * is gitignored, so `git worktree add` never populates it; the remedy must ride on
 * tracked content. The one-liner rode on `package.json`, which the sync never edits, so
 * every revision of it was permanent in each consumer that pasted it. This file rides on
 * the sync instead, and the `package.json` entry shrinks to one line that never changes:
 *
 *     "skills:hydrate": "node .audit-loop/hydrate-bootstrap.mjs"
 *
 * **Constraints, each pinned by tests/hydrate-bootstrap.test.mjs.**
 *   - `node:` builtins only, no relative imports: it runs in a fresh worktree that has no
 *     tooling tree and possibly no node_modules.
 *   - No exports and no entry guard. The `isInvokedAsScript` rule governs modules that
 *     both export and execute; this file is only ever executed.
 *   - It never calls `process.exit` (a piped stdout would be truncated); it sets
 *     `process.exitCode` and returns.
 *
 * **Trust model.** Non-adversarial. The hazard is a junction or symlink LEFT IN PLACE at
 * or inside the destination (a consumer lost a `node_modules` that way): a recursive copy
 * writes through it and a recursive delete empties its target. Every link on either side
 * is a refusal, every write and delete re-checks that its target resolves inside the
 * boundary it belongs to, and a lock serialises hydrations of one worktree. A deliberate
 * attacker racing the hydrator is out of scope: Node has no portable no-follow open.
 *
 * Usage (from the worktree root; npm/pnpm/yarn/bun run it the same way):
 *   node .audit-loop/hydrate-bootstrap.mjs             hydrate from the main checkout
 *   node .audit-loop/hydrate-bootstrap.mjs --dry-run   show what would change, write nothing
 *   node .audit-loop/hydrate-bootstrap.mjs --json      one JSON object on stdout
 *   node .audit-loop/hydrate-bootstrap.mjs --from DIR  copy from the checkout at DIR
 *                                                      (or set SKILLS_SOURCE)
 *
 * Exit codes: 0 hydrated, dry run, or the main checkout (nothing to do);
 *             1 refused or failed (nothing half-done is reported as success);
 *             2 usage error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Layout literals. Agreement with scripts/lib/sync-path-map.mjs LAYOUT_CONSTANTS is
// asserted by tests/hydrate-bootstrap.test.mjs (this file cannot import it).
const TOOLING_DIR = 'scripts/.claude-skills';
const STAMP_PATH = 'scripts/.sync-manifest.json';
const SYNC_LOCK_NAME = '.sync.lock';
const SYNC_JOURNAL_PATH = 'scripts/.sync-in-progress.json';
const HYDRATE_LOCK_PATH = 'scripts/.hydrate.lock';
const SOURCE_ENV_VAR = 'SKILLS_SOURCE';
// TEST-ONLY seam: names a release path. After copying, the run writes `<path>.ready` and
// waits (at most 10 s) for `<path>` to exist, so a test can change the source mid-run.
// It only pauses; it cannot make a run succeed.
const PAUSE_ENV_VAR = 'HYDRATE_BOOTSTRAP_TEST_PAUSE';
const INSTALL_HINT = 'npx github:Lbstrydom/claude-engineering-skills .';
const LIST_LIMIT = 20;

const USAGE = [
  'Usage: node .audit-loop/hydrate-bootstrap.mjs [--dry-run] [--json] [--from <dir>]',
  '',
  'Copies scripts/.claude-skills/ and scripts/.sync-manifest.json from the main checkout',
  'into this linked worktree, deleting what the source no longer has.',
  '  --dry-run     show what would be added, updated and deleted; write nothing',
  '  --json        print one JSON object on stdout',
  `  --from <dir>  copy from the checkout at <dir> instead (env: ${SOURCE_ENV_VAR})`,
  '',
  'Refuses (exit 1) on: no tooling or no valid bundle stamp in the source, any symlink or',
  'junction on either side, a sync in progress in the source, a concurrent hydration.',
].join('\n');

class HydrateError extends Error {
  constructor(code, message, { exit = 1, phase = null, path: p = null } = {}) {
    super(message);
    this.code = code;
    this.exit = exit;
    this.phase = phase;
    this.path = p;
  }
}

const isWin = process.platform === 'win32';
const samePath = (a, b) => (isWin ? a.toLowerCase() === b.toLowerCase() : a === b);
/** Is `child` strictly inside `parent` (both absolute, real)? */
function isInside(child, parent) {
  const rel = path.relative(parent, child);
  // By path COMPONENT: `..cache` is a child; only `..` itself (or `../…`) is outside.
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
// Path-traversal review (Snyk CWE-23, 2026-11-30): readlink returns the LINK'S OWN TEXT for a refusal
// message; it opens no file and does not follow the final link. Every caller passes a path the code built: a tree-walk
// entry under a root it computed (refuseLinks), or src / scripts / dest, all derived from git and cwd.
function linkTarget(p) {
  try { return fs.readlinkSync(p); } catch { return '?'; }
}
const short = (sha) => sha.slice(0, 12);

function parseArgs(argv) {
  const opts = { dryRun: false, json: false, help: false, from: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--selfcheck-relocation') opts.selfcheck = true;
    else if (a === '--from') {
      const v = argv[i + 1];
      if (typeof v !== 'string' || v === '' || v.startsWith('--')) {
        throw new HydrateError('usage', `[hydrate] --from requires a non-empty path value (got ${JSON.stringify(v ?? null)})`, { exit: 2 });
      }
      opts.from = v;
      i++;
    } else if (a.startsWith('--from=')) {
      const v = a.slice('--from='.length);
      if (!v) throw new HydrateError('usage', '[hydrate] --from requires a non-empty path value', { exit: 2 });
      opts.from = v;
    } else {
      throw new HydrateError('usage', `[hydrate] unknown argument ${JSON.stringify(a)}\n${USAGE}`, { exit: 2 });
    }
  }
  return opts;
}

/**
 * Is `<main>/.git` the common dir itself (a normal checkout), or a `gitdir:` file pointing at it?
 * A parent that merely holds SOME `.git` may be an unrelated checkout. Same rule as
 * skills-hydrate.mjs `resolveMainWorktree`.
 */
function dotGitIsCommonDir(main, common) {
  const dotgit = path.join(main, '.git');
  try {
    const st = fs.statSync(dotgit); // follows a symlinked .git; realpath below compares the target
    let target = dotgit;
    if (st.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotgit, 'utf8'));
      if (!m) return false;
      target = path.resolve(main, m[1]);
    } else if (!st.isDirectory()) return false;
    return samePath(fs.realpathSync(target), fs.realpathSync(common));
  } catch { return false; }
}

function resolveBase(opts, env, cwd) {
  if (opts.from) return path.resolve(cwd, opts.from);
  if (env[SOURCE_ENV_VAR]) return path.resolve(cwd, env[SOURCE_ENV_VAR]);
  let common = '';
  try {
    common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { windowsHide: true, cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch { /* handled below */ }
  // The common dir's parent is the main checkout only when it holds that `.git`. With
  // `git init --separate-git-dir` (or a bare repo) it does not, and git itself cannot name the main
  // checkout from a linked worktree (`git worktree list` reports the git dir), so refuse, never guess.
  const main = common ? path.dirname(path.resolve(common)) : null;
  if (!main || !dotGitIsCommonDir(main, common)) {
    throw new HydrateError('no-git', '[hydrate] could not resolve the main worktree (is this a git repo?) - '
      + `pass --from <path> or set ${SOURCE_ENV_VAR} to name the tooling source explicitly`);
  }
  return main;
}

/**
 * Validate the bundle stamp against the consumer manifest contract (SyncManifestSchema in
 * lib/sync-manifest.mjs, re-stated here because this file cannot load zod), and STRICTER in one
 * place: `commitSha` is required, because a stamp that cannot name its commit is the state the
 * fail-closed rule exists to stop. A parity test pins both directions against the real schema.
 */
function validateStamp(bytes, where) {
  let parsed;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch (err) {
    throw new HydrateError('bad-stamp', `[hydrate] bundle stamp ${where} is not valid JSON (${err.message}) - re-sync the main checkout`);
  }
  const bad = (why) => new HydrateError('bad-stamp', `[hydrate] bundle stamp ${where} ${why} - re-sync the main checkout`);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw bad('is not a JSON object');
  const nonEmpty = (v) => typeof v === 'string' && v.length > 0;
  for (const key of ['generatedAt', 'repo', 'branch']) if (!nonEmpty(parsed[key])) throw bad(`has no ${key}`);
  if (typeof parsed.commitSha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(parsed.commitSha)) {
    throw bad('has no valid commitSha (a 7-64 character hex string)');
  }
  if (parsed.sourceDirty !== undefined && parsed.sourceDirty !== null && typeof parsed.sourceDirty !== 'boolean') throw bad('has a non-boolean sourceDirty');
  if (parsed.layout !== undefined && !['legacy', 'isolated'].includes(parsed.layout)) throw bad('has an unknown layout');
  const files = parsed.files;
  if (!files || typeof files !== 'object' || Array.isArray(files) || Object.keys(files).length === 0) {
    throw bad('has no files map');
  }
  for (const [rel, hash] of Object.entries(files)) {
    if (!rel || rel.length > 512 || typeof hash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(hash)) {
      throw bad(`has an invalid files entry (${JSON.stringify(rel).slice(0, 80)})`);
    }
  }
  return { commitSha: parsed.commitSha };
}

/**
 * No-follow walk. Returns entries keyed by POSIX-relative path. Any symlink or junction is
 * collected into `links` (and not descended), so the caller can refuse with names.
 */
function walk(root, skip = () => false) {
  const entries = new Map();
  const links = [];
  const special = [];
  // Path-traversal review (Snyk CWE-23, 2026-11-30): `rel` is only ever '' or names joined from readdir
  // results (a dirent name cannot hold a separator, and readdir never yields '.' or '..'). Recursion goes
  // only into entries lstat calls real directories; links are collected, never descended. Nothing from
  // file contents reaches it; the only argv input is the operator's own `--from`, which picks the SOURCE
  // root to read, never a name inside the walk. RESIDUAL RACE, not a taint path: another process with write access
  // to this worktree that swaps a just-checked directory for a link before readdir could make it list an
  // outside directory's names (no contents). Node has no fd-relative readdir to close that window; the
  // same process could already edit the worktree directly, so it is outside the threat model.
  const visit = (rel) => {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (skip(r)) continue;
      const st = fs.lstatSync(path.join(root, r));
      if (st.isSymbolicLink()) { links.push(r); continue; }
      if (st.isDirectory()) { entries.set(r, 'dir'); visit(r); } else if (st.isFile()) entries.set(r, 'file');
      else special.push(r); // a FIFO, socket or device: reading one can block forever
    }
  };
  visit('');
  return { entries, links, special };
}

function inspected(kind, root, w) {
  if (w.links.length) throw refuseLinks(kind, root, w.links);
  if (w.special.length) {
    throw new HydrateError(`${kind}-special`, `[hydrate] refusing: ${w.special.length} entry(ies) in ${root} that are neither a file nor `
      + `a directory (${w.special.slice(0, 5).join(', ')}) - the sync never writes one`, { path: path.join(root, w.special[0]) });
  }
  return w;
}

/**
 * Plan by content. Each source file is added / updated / unchanged; each destination entry the source
 * lacks, or has as the other type, is pruned (top-most only: a pruned directory takes its contents).
 * Bytes are compared, never retained: the write re-reads the source.
 */
function planTree(src, dest, srcWalk, destWalk) {
  const prune = [];
  const pruned = new Set();
  const underPruned = (rel) => {
    if (pruned.size === 0) return false;
    for (let i = rel.indexOf('/'); i !== -1; i = rel.indexOf('/', i + 1)) if (pruned.has(rel.slice(0, i))) return true;
    return pruned.has(rel);
  };
  for (const [rel, type] of destWalk.entries) { // pre-order: a parent is seen before its children
    if (underPruned(rel)) continue;
    if (srcWalk.entries.get(rel) !== type) { prune.push(rel); pruned.add(rel); }
  }
  const added = [], updated = [], unchanged = [];
  for (const [rel, type] of srcWalk.entries) {
    if (type !== 'file') continue;
    if (underPruned(rel) || destWalk.entries.get(rel) !== 'file') { added.push(rel); continue; }
    const a = path.join(src, rel), b = path.join(dest, rel);
    const sa = fs.statSync(a), sb = fs.statSync(b);
    // Permission bits are part of "the same": a copy that lost an executable bit (before the
    // bootstrap kept modes) is repaired on the next run, and a source-only mode change lands.
    const same = (sa.mode & 0o777) === (sb.mode & 0o777)
      && sa.size === sb.size && fs.readFileSync(a).equals(fs.readFileSync(b));
    (same ? unchanged : updated).push(rel);
  }
  return { prune, added, updated, unchanged, files: added.length + updated.length + unchanged.length };
}

function refuseLinks(kind, root, links) {
  const named = links.slice(0, 5).map((r) => `${r} -> ${linkTarget(path.join(root, r))}`).join(', ');
  return new HydrateError(`${kind}-link`, `[hydrate] refusing: ${links.length} symlink/junction(s) inside ${root} (${named}`
    + `${links.length > 5 ? ', ...' : ''}). The sync never writes links; a copy or delete through one would reach another tree. `
    + 'Remove the link(s), then re-run.', { path: path.join(root, links[0]) });
}

function hydrate(opts, env, cwd) {
  const base = resolveBase(opts, env, cwd);
  const cwdReal = fs.realpathSync(cwd);
  const src = path.join(base, TOOLING_DIR);
  let baseReal;
  try { baseReal = fs.realpathSync(base); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    throw new HydrateError('no-source', `[hydrate] the tooling source ${base} does not exist`);
  }
  const srcSt = lstatOrNull(src);

  // 2. The main checkout: compared by REAL path, so a link cannot make two trees look like one.
  if (samePath(baseReal, cwdReal)) {
    if (!srcSt) {
      throw new HydrateError('no-tooling-here', `[hydrate] nothing to hydrate FROM: ${src} does not exist, and this tree `
        + 'is its own main checkout (a plain clone, e.g. actions/checkout). skills:hydrate copies tooling BETWEEN worktrees '
        + `of one checkout; it cannot fetch it. Install the bundle instead (${INSTALL_HINT}), or point this at a checkout `
        + `that has it with --from <path> / ${SOURCE_ENV_VAR}.`);
    }
    // Nothing to copy, but the tree every worktree copies FROM must carry a valid stamp.
    const mainStamp = path.join(base, STAMP_PATH);
    const mainStampSt = lstatOrNull(mainStamp);
    if (!mainStampSt) {
      throw new HydrateError('no-stamp', `[hydrate] no bundle stamp at ${mainStamp} - re-sync the main checkout first; `
        + 'refusing to hydrate a tree that cannot say which upstream commit it came from');
    }
    if (mainStampSt.isSymbolicLink() || !mainStampSt.isFile()) {
      throw new HydrateError('source-link', `[hydrate] refusing: ${mainStamp} is not a regular file`, { path: mainStamp });
    }
    validateStamp(fs.readFileSync(mainStamp), mainStamp);
    return { code: 'main-checkout', message: '[hydrate] main checkout - nothing to do', from: base };
  }

  // 3. The source tree.
  if (!srcSt) throw new HydrateError('no-tooling-in-main', `[hydrate] no tooling at ${src} - re-sync the main checkout first`);
  const srcScriptsSt = lstatOrNull(path.join(base, 'scripts'));
  if (srcScriptsSt?.isSymbolicLink() || srcSt.isSymbolicLink()) {
    const p = srcScriptsSt?.isSymbolicLink() ? path.join(base, 'scripts') : src;
    throw new HydrateError('source-link', `[hydrate] refusing: ${p} is a symlink/junction (-> ${linkTarget(p)}). The sync never writes one.`, { path: p });
  }
  if (!srcSt.isDirectory()) throw new HydrateError('no-tooling-in-main', `[hydrate] ${src} is not a directory - re-sync the main checkout first`);
  const sourceBusy = () => fs.existsSync(path.join(src, SYNC_LOCK_NAME)) || fs.existsSync(path.join(base, SYNC_JOURNAL_PATH));
  if (sourceBusy()) {
    throw new HydrateError('source-busy', `[hydrate] a sync is writing ${base} (its lock or in-progress journal is present) - `
      + 're-run once it finishes');
  }

  // 4. The stamp: absent is a refusal, not a warning. Read once; these bytes are what is copied.
  const stampSrc = path.join(base, STAMP_PATH);
  const stampSt = lstatOrNull(stampSrc);
  if (!stampSt) {
    throw new HydrateError('no-stamp', `[hydrate] no bundle stamp at ${stampSrc} - re-sync the main checkout first; `
      + 'refusing to hydrate a tree that cannot say which upstream commit it came from');
  }
  if (stampSt.isSymbolicLink() || !stampSt.isFile()) {
    throw new HydrateError('source-link', `[hydrate] refusing: ${stampSrc} is not a regular file`, { path: stampSrc });
  }
  const stampBytes = fs.readFileSync(stampSrc);
  const stamp = validateStamp(stampBytes, stampSrc);

  const srcWalk = inspected('source', src, walk(src, (r) => r === SYNC_LOCK_NAME));

  // 5. The destination: no link at any component this run will write through.
  const destScripts = path.join(cwd, 'scripts');
  const dest = path.join(cwd, TOOLING_DIR);
  const stampDest = path.join(cwd, STAMP_PATH);
  const lockPath = path.join(cwd, HYDRATE_LOCK_PATH);
  const expectScriptsReal = path.join(cwdReal, 'scripts');
  for (const p of [destScripts, dest, stampDest, lockPath]) {
    const st = lstatOrNull(p);
    if (st?.isSymbolicLink()) {
      throw new HydrateError('dest-link', `[hydrate] refusing: ${p} is a symlink/junction (-> ${linkTarget(p)}). Hydrating `
        + 'would write and delete through it into another tree. Remove the link (it holds nothing of its own), then re-run.', { path: p });
    }
  }
  const destScriptsSt = lstatOrNull(destScripts);
  if (destScriptsSt && (!destScriptsSt.isDirectory() || !samePath(fs.realpathSync(destScripts), expectScriptsReal))) {
    throw new HydrateError('dest-link', `[hydrate] refusing: ${destScripts} does not resolve to ${expectScriptsReal}`, { path: destScripts });
  }
  const destSt = lstatOrNull(dest);
  if (destSt && !destSt.isDirectory()) {
    throw new HydrateError('dest-not-dir', `[hydrate] refusing: ${dest} exists and is not a directory - move it aside, then re-run`, { path: dest });
  }
  const stampDestSt = lstatOrNull(stampDest);
  if (stampDestSt && !stampDestSt.isFile()) {
    throw new HydrateError('dest-not-dir', `[hydrate] refusing: ${stampDest} exists and is not a regular file`, { path: stampDest });
  }
  const srcReal = fs.realpathSync(src);
  const destRealExpected = path.join(cwdReal, TOOLING_DIR);
  const destReal = destSt ? fs.realpathSync(dest) : destRealExpected;
  if (!samePath(destReal, destRealExpected) || samePath(srcReal, destReal) || isInside(srcReal, destReal) || isInside(destReal, srcReal)) {
    throw new HydrateError('overlap', `[hydrate] refusing: source ${srcReal} and destination ${destReal} overlap`);
  }
  // A sync writing THIS tree is control state, never a prune candidate (and syncing into a worktree is
  // itself unsupported: docs/runbooks/consumer-adoption.md "Do NOT sync into a worktree").
  const destBusy = () => fs.existsSync(path.join(dest, SYNC_LOCK_NAME)) || fs.existsSync(path.join(cwd, SYNC_JOURNAL_PATH));
  const refuseDestBusy = () => new HydrateError('dest-busy', `[hydrate] a sync is writing ${dest} (its lock or in-progress `
    + 'journal is present) - let it finish, then re-run', { path: dest });
  if (destBusy()) throw refuseDestBusy();
  const walkDest = () => (lstatOrNull(dest) ? inspected('dest', dest, walk(dest)) : { entries: new Map(), links: [], special: [] });

  if (opts.dryRun) {
    const plan = { base, cwd, stamp, ...planTree(src, dest, srcWalk, walkDest()) };
    return { code: 'dry-run', plan, from: base };
  }

  // 6 + 9. Lock FIRST, then inspect and plan the destination, then execute: two hydrations can never plan
  // against a tree the other is about to change. Every write and delete re-checks its boundary first.
  let phase = 'prepare';
  let current = destScripts;
  const assertScriptsChild = (p) => {
    const st = lstatOrNull(p);
    if (st?.isSymbolicLink()) throw new HydrateError('dest-link', `[hydrate] refusing: ${p} became a symlink/junction mid-run`, { path: p, phase });
    if (!samePath(fs.realpathSync(path.dirname(p)), expectScriptsReal)) {
      throw new HydrateError('dest-link', `[hydrate] refusing: ${path.dirname(p)} no longer resolves to ${expectScriptsReal}`, { path: p, phase });
    }
  };
  const assertTreeChild = (p) => {
    const st = lstatOrNull(p);
    if (st?.isSymbolicLink()) throw new HydrateError('dest-link', `[hydrate] refusing: ${p} became a symlink/junction mid-run`, { path: p, phase });
    const parent = fs.realpathSync(path.dirname(p));
    if (!samePath(parent, destRealExpected) && !isInside(parent, destRealExpected)) {
      throw new HydrateError('dest-link', `[hydrate] refusing: ${p} resolves outside ${destRealExpected}`, { path: p, phase });
    }
  };
  const rm = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  // A NEW inode, never an in-place truncate: an existing file may be a hard link into another tree.
  // `mode` carries the source file's permission bits: the delete-then-create would otherwise give
  // every file the default mode and drop an executable bit, breaking a consumer that runs a synced
  // script directly (a shebang hook) on POSIX. The file is created WITH the mode (so it is never
  // wider than the source, the umask only narrowing it), then fchmod'd through the same descriptor
  // to undo the umask: no second path lookup, so nothing can be swapped in between. On Windows only
  // the read-only bit exists, and node maps it the same way.
  const writeNew = (p, bytes, mode) => {
    if (lstatOrNull(p)) rm(p);
    const fd = fs.openSync(p, 'wx', mode ?? 0o666);
    try {
      fs.writeFileSync(fd, bytes);
      if (mode !== undefined) fs.fchmodSync(fd, mode);
    } finally { fs.closeSync(fd); }
  };

  if (!destScriptsSt) {
    fs.mkdirSync(destScripts);
    if (lstatOrNull(destScripts)?.isSymbolicLink() || !samePath(fs.realpathSync(destScripts), expectScriptsReal)) {
      throw new HydrateError('dest-link', `[hydrate] refusing: ${destScripts} does not resolve to ${expectScriptsReal}`, { path: destScripts });
    }
  }
  assertScriptsChild(lockPath);
  let fd;
  try { fd = fs.openSync(lockPath, 'wx'); } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    throw new HydrateError('busy', `[hydrate] another hydration holds ${lockPath} - wait for it, or delete the file if no `
      + 'hydration is running', { path: lockPath });
  }
  let plan;
  try {
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    fd = null;
    try {
      phase = 'plan';
      current = dest;
      if (destBusy()) throw refuseDestBusy();
      const destNow = lstatOrNull(dest);
      if (destNow && (destNow.isSymbolicLink() || !destNow.isDirectory())) {
        throw new HydrateError('dest-link', `[hydrate] refusing: ${dest} changed before the lock was taken`, { path: dest, phase });
      }
      plan = { base, cwd, stamp, ...planTree(src, dest, srcWalk, walkDest()) };

      phase = 'remove-old-stamp';
      current = stampDest;
      if (lstatOrNull(stampDest)) { assertScriptsChild(stampDest); rm(stampDest); }

      phase = 'prune';
      for (const rel of [...plan.prune].sort((a, b) => b.split('/').length - a.split('/').length)) {
        // Path-traversal review (Snyk CWE-23, 2026-11-30): plan.prune holds only names from the walk of
        // `dest` (planTree), never file contents or argv. assertTreeChild refuses a path that is itself a
        // link, then realpaths its PARENT and requires it to be dest or strictly inside it, by path
        // component (isInside: rejects '..', '../x' and absolute). fs.rmSync does not follow the final
        // link. RESIDUAL RACE, not a taint path: a concurrent process with write access to this worktree
        // that swaps an ANCESTOR for a link between this check and rm could redirect the delete. Node has
        // no fd-relative unlink to close it; the hydrate lock and the sync-lock refusal stop the known
        // writers. Hydrate runs as the developer who owns the worktree, with no elevation, so it reaches
        // nothing that developer could not already delete. Never run it with more privilege than that.
        current = path.join(dest, rel);
        assertTreeChild(current);
        rm(current);
      }

      phase = 'create-tree';
      current = dest;
      if (!lstatOrNull(dest)) { assertScriptsChild(dest); fs.mkdirSync(dest); }
      if (!samePath(fs.realpathSync(dest), destRealExpected)) {
        throw new HydrateError('dest-link', `[hydrate] refusing: ${dest} does not resolve to ${destRealExpected}`, { path: dest, phase });
      }
      const dirs = [...srcWalk.entries].filter(([, t]) => t === 'dir').map(([r]) => r)
        .sort((a, b) => a.split('/').length - b.split('/').length);
      for (const rel of dirs) {
        current = path.join(dest, rel);
        if (!lstatOrNull(current)) { assertTreeChild(current); fs.mkdirSync(current); }
      }

      phase = 'write';
      for (const rel of [...plan.added, ...plan.updated]) {
        current = path.join(dest, rel);
        assertTreeChild(current);
        // Bytes and mode from ONE descriptor, so a source replaced mid-run can't pair one file's
        // bytes with another's permissions.
        const sfd = fs.openSync(path.join(src, rel), 'r');
        let bytes, mode;
        try { mode = fs.fstatSync(sfd).mode & 0o777; bytes = fs.readFileSync(sfd); } finally { fs.closeSync(sfd); }
        writeNew(current, bytes, mode);
      }

      const pause = env[PAUSE_ENV_VAR];
      if (pause) {
        fs.writeFileSync(`${pause}.ready`, '');
        const until = Date.now() + 10_000;
        const cell = new Int32Array(new SharedArrayBuffer(4));
        while (!fs.existsSync(pause) && Date.now() < until) Atomics.wait(cell, 0, 0, 25);
      }

      // The sync holds its lock for its whole write and rewrites the stamp (fresh generatedAt) on every
      // run, and an interrupted sync keeps its journal; so a sync overlapping this run is either still
      // busy here or has changed the stamp bytes. Either way no stamp is published.
      phase = 'verify-source';
      current = stampSrc;
      const now = lstatOrNull(stampSrc) ? fs.readFileSync(stampSrc) : null;
      if (!now || !now.equals(stampBytes) || sourceBusy()) {
        throw new HydrateError('source-changed', `[hydrate] the source changed while hydrating (${stampSrc} was rewritten, or a sync `
          + 'is running) - this tree is left WITHOUT a stamp; re-run once the sync finishes', { path: stampSrc, phase });
      }

      phase = 'write-stamp';
      current = stampDest;
      assertScriptsChild(stampDest);
      writeNew(stampDest, stampBytes);
    } catch (err) {
      if (err instanceof HydrateError) throw err;
      throw new HydrateError('io-error', `[hydrate] ${phase} failed at ${current}: ${err.code || err.message} - this tree is left `
        + 'WITHOUT a stamp; fix the cause and re-run', { phase, path: current });
    }
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
    try { rm(lockPath); } catch { /* best effort: a stale lock names itself on the next run */ }
  }
  return { code: 'hydrated', plan, from: base };
}

function listLines(verb, rels, all) {
  const shown = all ? rels : rels.slice(0, LIST_LIMIT);
  const lines = shown.map((r) => `[hydrate]   ${verb}: ${TOOLING_DIR}/${r}`);
  if (shown.length < rels.length) lines.push(`[hydrate]   ... and ${rels.length - shown.length} more (--json lists every one)`);
  return lines;
}

function report(res, opts) {
  if (!res.plan) return [res.message];
  const { plan } = res;
  const dry = res.code === 'dry-run';
  const lines = [
    `[hydrate] source: ${plan.base} (bundle ${short(plan.stamp.commitSha)})`,
    `[hydrate] ${TOOLING_DIR}: ${plan.files} files - ${plan.added.length} ${dry ? 'to add' : 'added'}, `
      + `${plan.updated.length} ${dry ? 'to update' : 'updated'}, ${plan.unchanged.length} unchanged, `
      + `${plan.prune.length} ${dry ? 'to prune' : 'pruned'}`,
    ...listLines(dry ? 'would prune' : 'pruned', plan.prune, dry),
    `[hydrate] ${STAMP_PATH}: stamp ${short(plan.stamp.commitSha)} ${dry ? 'would be copied' : 'copied'}`,
    dry
      ? `[hydrate] dry run - nothing written (2 items planned from ${plan.base})`
      : `[hydrate] hydrated 2/2 items from ${plan.base}`,
  ];
  if (!dry && !opts.json) {
    lines.push('[hydrate] keys are not copied: put them in ~/.audit-loop.env (per-user; every worktree reads it).');
  }
  return lines;
}

function toJson(res, opts) {
  if (res instanceof HydrateError) {
    return { ok: false, code: res.code, dryRun: opts.dryRun, message: res.message, phase: res.phase, path: res.path };
  }
  const out = { ok: true, code: res.code, dryRun: opts.dryRun, from: res.from ?? null, to: process.cwd() };
  if (!res.plan) return { ...out, message: res.message };
  const { plan } = res;
  return {
    ...out,
    stamp: { commitSha: plan.stamp.commitSha },
    items: [
      { rel: TOOLING_DIR, files: plan.files, added: plan.added, updated: plan.updated,
        unchanged: plan.unchanged.length, pruned: plan.prune },
      { rel: STAMP_PATH, commitSha: plan.stamp.commitSha, copied: res.code === 'hydrated' },
    ],
  };
}

function main() {
  let opts = { dryRun: false, json: process.argv.includes('--json') };
  try {
    opts = parseArgs(process.argv.slice(2));
    if (opts.help) { process.stdout.write(`${USAGE}\n`); return; }
    // The CLI smoke contract: proves the file loads and runs from wherever it was placed.
    if (opts.selfcheck) { process.stdout.write('OK\n'); return; }
    const res = hydrate(opts, process.env, process.cwd());
    if (opts.json) process.stdout.write(`${JSON.stringify(toJson(res, opts))}\n`);
    else process.stdout.write(`${report(res, opts).join('\n')}\n`);
  } catch (err) {
    const e = err instanceof HydrateError
      ? err
      : new HydrateError('io-error', `[hydrate] unexpected failure: ${err?.code || err?.message || err}`);
    if (opts.json) process.stdout.write(`${JSON.stringify(toJson(e, opts))}\n`);
    process.stderr.write(`${e.message}\n`);
    process.exitCode = e.exit;
  }
}

main();
