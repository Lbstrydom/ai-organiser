/**
 * Start, look at and stop a throwaway Obsidian that runs this checkout's build.
 * See .claude/skills/run-test-app/SKILL.md.
 *
 *   node scripts/test-app.mjs start            test vault + own user-data folder, plugin loaded
 *   node scripts/test-app.mjs shot [command] [note]   pictures at computer and phone width
 *   node scripts/test-app.mjs stop             closes only the instance `start` opened
 *
 * Everything lives in one folder under the OS temp folder, one per checkout. Nothing is read
 * from the user's own Obsidian except the app update file (obsidian-x.y.z.asar).
 */

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_ID = 'ai-organiser';
const BUILT = ['main.js', 'manifest.json', 'styles.css'];
const DEFAULT_COMMAND = `${PLUGIN_ID}:open-picker`;
export const SIZES = [['computer', 1280, 800], ['phone-width', 390, 844]];
export const LAUNCH_FLAGS = [
    // Without these, drawing crawls or stops while the screen is off or the window is covered.
    '--disable-features=CalculateNativeWinOcclusion',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
];
const NOTES = {
    'Welcome.md': '# Test vault\n\nEvery note here is made up.\n',
    'Projects/Garden shed.md': '# Garden shed\n\n- [ ] Measure the back wall\n- [ ] Ask about timber prices\n\nSee [[Welcome]].\n',
    'Inbox/Call with a supplier.md': '---\ntags: [idea]\n---\n\n# Call with a supplier\n\nThey can deliver in two weeks. Send the drawing first.\n',
};

export function runDir(root = ROOT) {
    const id = createHash('sha256').update(resolve(root).toLowerCase()).digest('hex').slice(0, 10);
    return join(tmpdir(), 'aio-test-app', id);
}

/** Highest obsidian-x.y.z.asar in a list of file names, or null. */
export function newestAsar(names) {
    const version = (n) => n.match(/^obsidian-(\d+)\.(\d+)\.(\d+)\.asar$/)?.slice(1).map(Number);
    const found = names.filter(version).sort((a, b) => {
        const [x, y] = [version(a), version(b)];
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    });
    return found.at(-1) ?? null;
}

export function vaultRegistry(vaultPath, now = Date.now()) {
    return { vaults: { a10a10a10a10a10a: { path: vaultPath, ts: now, open: true } }, updateDisabled: true };
}

/** Process ids whose command line names this exact user-data folder. */
export function ownProcessIds(processes, profile) {
    const mark = profile.toLowerCase();
    return processes
        .filter((p) => {
            const line = (p.commandLine || '').replaceAll('"', '').toLowerCase();
            const at = line.indexOf(`--user-data-dir=${mark}`);
            if (at < 0) return false;
            const next = line[at + '--user-data-dir='.length + mark.length];
            return next === undefined || /[\s\\/]/.test(next);
        })
        .map((p) => p.processId);
}

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function newestMtime(dir) {
    let newest = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        newest = Math.max(newest, entry.isDirectory() ? newestMtime(path) : statSync(path).mtimeMs);
    }
    return newest;
}

export function builtSha(root) {
    return BUILT.map((file) => sha(join(root, file))).join(':');
}

/** Why the build in `root` must not be tested, or null. */
export function buildProblem(root, loadedSha = null) {
    const main = join(root, 'main.js');
    if (!existsSync(main)) return 'There is no main.js. Run: npm run build:quick';
    if (newestMtime(join(root, 'src')) > statSync(main).mtimeMs) {
        return 'src/ is newer than main.js. Run: npm run build:quick';
    }
    if (loadedSha && builtSha(root) !== loadedSha) {
        return 'main.js, styles.css or manifest.json changed after the test app started, so it still runs the old copy. Run: stop, then start.';
    }
    return null;
}

function processes() {
    if (process.platform === 'win32') {
        const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
            "Get-CimInstance Win32_Process -Filter \"Name='Obsidian.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"],
        { encoding: 'utf8' }).trim();
        return out ? [JSON.parse(out)].flat().map((p) => ({ processId: p.ProcessId, commandLine: p.CommandLine })) : [];
    }
    return execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
        .map((l) => l.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean)
        .map((m) => ({ processId: Number(m[1]), commandLine: m[2] }));
}

function obsidianExe() {
    const exe = process.env.OBSIDIAN_EXE || {
        win32: 'C:\\Program Files\\Obsidian\\Obsidian.exe',
        darwin: '/Applications/Obsidian.app/Contents/MacOS/Obsidian',
    }[process.platform] || '/usr/bin/obsidian';
    const local = join(process.env.LOCALAPPDATA || '', 'Programs', 'Obsidian', 'Obsidian.exe');
    const found = [exe, local].find((p) => existsSync(p));
    if (!found) throw new Error('Obsidian was not found. Set OBSIDIAN_EXE to the program file.');
    return found;
}

/** The folder of the user's own Obsidian. Only the app update file is copied from it. */
function ownAppData() {
    if (process.platform === 'win32') return join(process.env.APPDATA, 'obsidian');
    if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'obsidian');
    return join(homedir(), '.config', 'obsidian');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(what, probe, timeoutMs = 90_000) {
    const end = Date.now() + timeoutMs;
    for (;;) {
        const value = await probe();
        if (value) return value;
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
        await sleep(500);
    }
}

async function connect(dir) {
    const { chromium } = await import('@playwright/test');
    // Obsidian writes the port it chose into ITS OWN user-data folder, so this cannot reach another copy.
    const portFile = join(dir, 'profile', 'DevToolsActivePort');
    const port = await waitFor('the debug port', () => existsSync(portFile) && readFileSync(portFile, 'utf8').split('\n')[0]);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const page = await waitFor('the Obsidian window', () => browser.contexts().flatMap((c) => c.pages())
        .find((p) => p.url().startsWith('app://obsidian.md/index.html')));
    return { browser, page };
}

function readState(dir) {
    const file = join(dir, 'state.json');
    if (!existsSync(file)) throw new Error('No test app is running for this checkout. Run: node scripts/test-app.mjs start');
    return JSON.parse(readFileSync(file, 'utf8'));
}

async function start() {
    const dir = runDir();
    const profile = join(dir, 'profile');
    const vault = join(dir, 'vault');
    const problem = buildProblem(ROOT);
    if (problem) throw new Error(problem);
    if (ownProcessIds(processes(), profile).length > 0) {
        throw new Error('The test app of this checkout is already running. Run: stop, then start.');
    }
    for (const old of [profile, vault]) rmSync(old, { recursive: true, force: true }); // screenshots are kept

    const plugin = join(vault, '.obsidian', 'plugins', PLUGIN_ID);
    mkdirSync(plugin, { recursive: true });
    mkdirSync(profile, { recursive: true });
    for (const [path, text] of Object.entries(NOTES)) {
        mkdirSync(dirname(join(vault, path)), { recursive: true });
        writeFileSync(join(vault, path), text);
    }
    for (const file of BUILT) copyFileSync(join(ROOT, file), join(plugin, file));
    writeFileSync(join(plugin, 'data.json'), JSON.stringify({ welcomeSeen: true }));
    writeFileSync(join(vault, '.obsidian', 'community-plugins.json'), JSON.stringify([PLUGIN_ID]));
    writeFileSync(join(profile, 'obsidian.json'), JSON.stringify(vaultRegistry(vault)));
    // A new profile otherwise runs the installer's older app, which may be below minAppVersion.
    const asar = existsSync(ownAppData()) ? newestAsar(readdirSync(ownAppData())) : null;
    if (asar) copyFileSync(join(ownAppData(), asar), join(profile, asar));

    spawn(obsidianExe(), [`--user-data-dir=${profile}`, '--remote-debugging-port=0', ...LAUNCH_FLAGS],
        { detached: true, stdio: 'ignore' }).unref();
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ builtSha: builtSha(ROOT) }));

    const { browser, page } = await connect(dir);
    try {
        await page.waitForFunction(() => Boolean(globalThis.app?.plugins && globalThis.app.workspace?.layoutReady), null, { timeout: 90_000 });
        const seen = await page.evaluate(async (id) => {
            const app = globalThis.app;
            await app.plugins.setEnable(true); // leaves restricted mode, in this test profile only
            await app.plugins.loadManifests();
            await app.plugins.enablePluginAndSave(id);
            for (const close of document.querySelectorAll('.modal-close-button')) close.click();
            return {
                vault: app.vault.adapter.basePath,
                loaded: Boolean(app.plugins.plugins[id]),
                commands: Object.keys(app.commands.commands).filter((c) => c.startsWith(`${id}:`)).length,
                appVersion: /Obsidian v?([\d.]+)/.exec(document.title)?.[1] ?? null,
            };
        }, PLUGIN_ID);
        if (resolve(seen.vault) !== resolve(vault)) throw new Error('Obsidian opened another vault. Run: stop.');
        if (!seen.loaded) throw new Error(`The plugin did not load (app version ${seen.appVersion}). Run: stop.`);
        console.log(`Started. Plugin loaded with ${seen.commands} commands.\nVault: ${vault}`);
    } finally {
        await browser.close(); // only disconnects; Obsidian keeps running
    }
}

async function shot(command = DEFAULT_COMMAND, note = null) {
    const dir = runDir();
    const problem = buildProblem(ROOT, readState(dir).builtSha);
    if (problem) throw new Error(problem);
    const shots = join(dir, 'shots');
    mkdirSync(shots, { recursive: true });

    const { browser, page } = await connect(dir);
    try {
        const cdp = await page.context().newCDPSession(page);
        if (note) {
            const opened = await page.evaluate(async (path) => {
                const file = globalThis.app.vault.getAbstractFileByPath(path);
                if (file) await globalThis.app.workspace.getLeaf(false).openFile(file);
                return Boolean(file);
            }, note);
            if (!opened) throw new Error(`No such note in the test vault: ${note}`);
        }
        for (const [label, width, height] of SIZES) {
            await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
            const ran = await page.evaluate((id) => Boolean(globalThis.app.commands.executeCommandById(id)), command);
            if (!ran) throw new Error(`Command did not run: ${command}`);
            await sleep(1500);
            const file = join(shots, `${command.split(':').pop()}-${label}.png`);
            await page.screenshot({ path: file });
            console.log(file);
        }
        await cdp.send('Emulation.clearDeviceMetricsOverride');
    } finally {
        await browser.close();
    }
}

async function stop() {
    const dir = runDir();
    const profile = join(dir, 'profile');
    const mine = () => ownProcessIds(processes(), profile);
    if (mine().length === 0) return console.log('Nothing to stop: no test app of this checkout is running.');
    // Ended, not asked to close: the vault is throwaway, and a "leave?" dialog would block a polite close.
    for (const pid of mine()) {
        try { process.kill(pid); } catch { /* already gone */ }
    }
    await waitFor('the test app to close', () => mine().length === 0, 20_000);
    rmSync(join(dir, 'state.json'), { force: true });
    console.log(`Stopped. Screenshots are kept in ${join(dir, 'shots')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const [verb, ...args] = process.argv.slice(2);
    const run = { start, shot: () => shot(...args), stop }[verb];
    if (!run) {
        console.error('Usage: node scripts/test-app.mjs start | shot [command-id] [note] | stop');
        process.exit(2);
    }
    run().then(() => process.exit(0), (err) => {
        console.error(err.message);
        process.exit(1);
    });
}
