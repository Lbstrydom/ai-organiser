/**
 * How the menu's rules read the notes of a vault, in counts only. Read-only: it writes nothing, and prints no path, title or text, also
 * not in an error. It uses the plugin's own rules (`menuFactsOf`, `noteKind`, `readTextMarks`), bundled when it runs.
 *
 *   node scripts/menu-kind-counts.mjs --vault <folder> [--inbox "Inbox;Captures"] [--people "People"] [--protected "Folder A;Folder B"]
 *
 * Folders given with --protected are not opened. Not known outside Obsidian: whether speakers still have to be named, and whether a
 * feature is on. So it says what kind of note each one is, not which of its rows can run.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import yaml from 'js-yaml';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const STEPS = [50, 100, 200, 400, 600, 800, 1200, 2000, 5000];

/** The plugin's own rules. */
async function loadRules() {
    const out = await build({
        stdin: {
            resolveDir: ROOT, loader: 'ts',
            contents: `export { menuFactsOf } from './src/ui/menuPorts';
                export { noteKind } from './src/core/noteKind';
                export { readTextMarks, textBesideLinks, LINK_NOTE_MAX_TEXT } from './src/services/textMarks';
                export { resolveRoles } from './src/core/contextResolver';
                export { isPeopleFile } from './src/core/peopleFiles';
                export { DEFAULT_SETTINGS } from './src/core/settings';`,
        },
        bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
        plugins: [{
            // Obsidian itself is not there. Any name asked of it is an empty class, on the prototype, where the bundler's copy finds it.
            name: 'no-obsidian',
            setup(b) {
                b.onResolve({ filter: /^(obsidian|electron)$/ }, (a) => ({ path: a.path, namespace: 'none' }));
                b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ loader: 'js', contents: 'module.exports = Object.create(new Proxy({}, { get: (_t, k) => (k === "__esModule" ? undefined : class {}) }));' }));
            },
        }],
    });
    const module = { exports: {} };
    // The bundle is made from this repository's own source, a moment ago
    new Function('module', 'exports', 'require', out.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url));
    return module.exports;
}

/** What Obsidian's cache would say of a note, as far as the rules ask. */
function cacheOf(text) {
    const m = FRONTMATTER.exec(text);
    let frontmatter;
    let broken = false;
    if (m) {
        try { const v = yaml.load(m[1]); if (v && typeof v === 'object') frontmatter = v; } catch { broken = true; }
    }
    const headings = [];
    const sections = m ? [{ type: 'yaml' }] : [];
    let fence = false;
    for (const line of (m ? text.slice(m[0].length) : text).split(/\r?\n/)) {
        if (/^\s*(```|~~~)/.test(line)) fence = !fence;
        const h = fence ? null : /^(#{1,6})[ \t]+(.*)$/.exec(line);
        if (h) headings.push({ level: h[1].length, heading: h[2].trim() });
        if (line.trim() !== '') sections.push({ type: h ? 'heading' : 'paragraph' });
    }
    return { cache: { frontmatter, headings, sections }, broken };
}

function* notes(root, skip, dir = '') {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        const path = dir ? `${dir}/${e.name}` : e.name;
        if (e.name.startsWith('.') || skip.some((s) => path.toLowerCase() === s.toLowerCase())) continue;
        if (e.isDirectory()) yield* notes(root, skip, path);
        else if (e.isFile() && extname(e.name).toLowerCase() === '.md') yield path;
    }
}

/** Why there are no counts, in fixed words: never a path or a message of the system. */
export class CountFailed extends Error {}
const failed = (why) => new CountFailed(`${why}, so there are no counts.`);

const add = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const listed = (map) => [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).map(([k, n]) => `  ${String(n).padStart(6)}  ${k}`);

export async function countKinds({ vault, inbox = [], people = '', skip = [] }, load = loadRules) {
    let r;
    let paths;
    try { r = await load(); } catch { throw failed('The rules could not be loaded'); }
    // The plugin's own people files are no notes of the person
    try { paths = [...notes(vault, skip)].filter((p) => !r.isPeopleFile(p)); } catch { throw failed('A folder of the vault could not be read'); }
    const settings = { ...r.DEFAULT_SETTINGS, sweepInboxFolders: inbox, peopleNotesFolder: people, weeklyRhythm: true, featureFlags: { ...r.DEFAULT_SETTINGS.featureFlags, 'capture-inbox': true, newsletter: true } };
    const [kinds, pairs, beside] = [new Map(), new Map(), new Map()];
    const count = { notes: 0, unread: 0, properties: 0, inbox: 0, large: 0, links: 0, differ: 0 };
    const MARKS = ['meeting', 'coming-meeting', 'handback', 'empty', 'mostly-link', 'person', 'project', 'inbox', 'minutes', 'brief', 'episode'];
    for (const path of paths) {
        count.notes++;
        let text;
        let size;
        try {
            text = readFileSync(join(vault, path), 'utf8');
            size = statSync(join(vault, path)).size;
        } catch { count.unread++; continue; }
        // A rule that fails makes every count worthless, so it ends the run instead of passing for a file that could not be read
        try {
            const { cache, broken } = cacheOf(text);
            if (broken) count.properties++;
            if (size > 1_000_000) count.large++;
            const file = { path, name: path.split('/').pop(), extension: 'md', stat: { size } };
            const roles = r.resolveRoles({ kind: 'file', path, extension: 'md', frontmatter: cache.frontmatter ?? null }, settings);
            const facts = (marks) => r.menuFactsOf({ metadataCache: { getFileCache: () => cache } }, settings, file, roles, { marks, namesWaiting: false });
            const kindOf = (f) => r.noteKind({ target: 'file', facts: f, marked: false, touch: false });
            const marks = r.readTextMarks(text);
            const seen = facts(marks);
            const kind = kindOf(seen);
            add(kinds, kind);
            // The same note before it was opened once in a session
            if (kindOf(facts(null)) !== kind) count.differ++;
            if (seen.has('inbox')) count.inbox++;
            const has = MARKS.filter((x) => seen.has(x));
            if (has.length > 1) add(pairs, has.join(' + '));
            if (marks.webLinks) {
                count.links++;
                const n = r.textBesideLinks(text);
                add(beside, STEPS.find((s) => n <= s) ?? Infinity);
            }
        } catch { throw failed('The rules failed on a note'); }
    }
    const steps = [...STEPS, Infinity].filter((s) => beside.has(s)).map((s) => `  ${String(beside.get(s)).padStart(6)}  ${s === Infinity ? `more than ${STEPS[STEPS.length - 1]}` : `at most ${s}`}`);
    return [
        `Notes: ${count.notes}. Not readable: ${count.unread}. Properties not readable: ${count.properties}. Larger than 1 MB: ${count.large}. In an inbox folder: ${count.inbox}.`,
        '', 'Kind of note:', ...listed(kinds),
        '', 'Notes with more than one mark:', ...(pairs.size ? listed(pairs) : ['  none']),
        '', `Notes with a web address: ${count.links}. Characters of other text beside it (the limit is ${r.LINK_NOTE_MAX_TEXT}):`, ...steps,
        '', `Another kind until the note is opened once: ${count.differ}.`,
    ].join('\n');
}

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? '' : process.argv[i + 1] ?? ''; };
const many = (v) => v.split(';').map((x) => x.trim().replace(/[\\/]+$/, '').replace(/\\/g, '/')).filter(Boolean);
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const vault = arg('vault');
    try {
        if (!vault || !statSync(vault).isDirectory()) throw new Error('vault');
        console.log(await countKinds({ vault, inbox: many(arg('inbox')), people: many(arg('people'))[0] ?? '', skip: many(arg('protected')) }));
    } catch (e) {
        // No message of the system here: it would name a path
        console.error(e instanceof CountFailed ? e.message : 'Could not count. Give an existing vault folder: --vault <folder>');
        process.exitCode = 1;
    }
}
