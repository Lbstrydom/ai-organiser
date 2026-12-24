/** The counting script prints counts and nothing of the notes (scripts/menu-kind-counts.mjs). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { countKinds, CountFailed } from '../scripts/menu-kind-counts.mjs';

const LINK = 'https://example.com/zebrafish-page';
const NOTES: Record<string, string> = {
    'Inbox/Marigold.md': 'zebrafish',
    'Inbox/Meeting.md': '---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\n---\nzebrafish',
    'Projects/Lighthouse.md': `---\naio-role: project\n---\n${LINK}`,
    'Projects/Article.md': `${'zebrafish '.repeat(300)}${LINK}`,
    'People/Marigold Person.md': 'zebrafish',
    'Broken.md': '---\na: [zebrafish\n---\nzebrafish',
    'Empty.md': '# Marigold\n',
    'People/aio-people-0123456789ab.md': 'zebrafish',
    'Private/Secret.md': 'zebrafish',
    '.obsidian/hidden.md': 'zebrafish',
};
let vault = '';
let out = '';
beforeAll(async () => {
    vault = mkdtempSync(join(tmpdir(), 'aio-kinds-'));
    for (const [path, text] of Object.entries(NOTES)) { mkdirSync(dirname(join(vault, path)), { recursive: true }); writeFileSync(join(vault, path), text); }
    out = await countKinds({ vault, inbox: ['Inbox'], people: 'People', skip: ['Private'] });
}, 60_000);
afterAll(() => rmSync(vault, { recursive: true, force: true }));

describe('menu-kind-counts', () => {
    it('counts each kind with the rules of the plugin', () => {
        const kinds = Object.fromEntries([...out.split('Kind of note:')[1].split('\n\n')[0].matchAll(/(\d+) {2}(\S+)/g)].map((m) => [m[2], Number(m[1])]));
        expect(kinds).toEqual({ note: 2, 'inbox-note': 1, meeting: 1, link: 1, person: 1, empty: 1 });
        expect(out).toContain('Notes: 7. Not readable: 0. Properties not readable: 1.');
        expect(out).toMatch(/1 {2}meeting \+ inbox/);
        expect(out).toContain('Another kind until the note is opened once: 1.');
    });
    it('names no note, folder, address or word of a note', () => {
        expect(out).not.toMatch(/zebrafish|marigold|lighthouse|article|secret|example\.com|projects|private|\.md/i);
        expect(out).not.toContain(vault);
    });
    it('stops when a rule fails, and says nothing of the note', async () => {
        const secret = () => { throw new Error('zebrafish in Marigold.md'); };
        const rules = { DEFAULT_SETTINGS: {}, resolveRoles: secret, readTextMarks: () => ({}), isPeopleFile: () => false };
        const said = async (at: string, load: () => Promise<unknown>) => countKinds({ vault: at }, load).catch((x: unknown) => x);
        const all = [await said(vault, async () => rules), await said(vault, async () => secret()), await said(join(vault, 'Marigold gone'), async () => rules)];
        expect(all.map((e) => (e as Error).message)).toEqual([
            'The rules failed on a note, so there are no counts.', 'The rules could not be loaded, so there are no counts.', 'A folder of the vault could not be read, so there are no counts.',
        ]);
        for (const e of all) expect(e).toBeInstanceOf(CountFailed);
    });
    it('leaves the vault as it was', () => {
        expect(readdirSync(vault, { recursive: true }).filter((f) => String(f).endsWith('.md')).length).toBe(Object.keys(NOTES).length);
    });
});
