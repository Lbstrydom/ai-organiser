/** The rules for a folder that does not exist yet: what is cleaned, where it may lie, and why a path is refused. */
import { describe, it, expect } from 'vitest';
import { planNewFolder, cleanTypedPath, type NewFolderRules } from '../src/services/filing/newFolder';

const ENTRIES = new Map<string, { path: string; folder: boolean }>([
    ...['1 Projects', '1 Projects/Scoring', '2 Areas', '2 Areas/Review', '0 Inbox', 'Feeds', '1 Projects/Secret'].map((p) => [p.toLowerCase(), { path: p, folder: true }] as const),
    ['1 projects/notes.md', { path: '1 Projects/Notes.md', folder: false }],
    ['9 file root', { path: '9 File root', folder: false }],
]);
const rules = (over: Partial<NewFolderRules> = {}): NewFolderRules => ({
    roots: ['1 Projects', '2 Areas', '0 Inbox'],
    protectedFolders: ['1 Projects/Secret'],
    inbox: ['0 Inbox'],
    later: '2 Areas/Later',
    feeds: ['2 Areas/Feeds', '2 Areas/Feeds/News'],
    resolve: (p) => ENTRIES.get(p.toLowerCase()) ?? null,
    ...over,
});
const refusal = (typed: string, over: Partial<NewFolderRules> = {}) => { const r = planNewFolder(typed, rules(over)); return r.ok ? 'ok' : r.reason; };

describe('cleanTypedPath', () => {
    it('trims, normalises slashes and drops empty segments', () => {
        expect(cleanTypedPath('  1 Projects\\\\Acme//Plan  ')).toBe('1 Projects/Acme/Plan');
    });
    it('removes characters a folder cannot hold, and spaces and dots at the ends of a segment', () => {
        expect(cleanTypedPath('1 Projects/ .Q3: plan? #1 [draft]^|<> ./x*"')).toBe('1 Projects/Q3 plan 1 draft/x');
        expect(cleanTypedPath('1 Projects/.../a')).toBe('1 Projects/a');
    });
    it('refuses a climb, a leading slash and a drive', () => {
        expect(cleanTypedPath('1 Projects/../x')).toBeNull();
        expect(cleanTypedPath('/1 Projects/x')).toBeNull();
        expect(cleanTypedPath('C:/x')).toBeNull();
        expect(cleanTypedPath('c:x')).toBeNull();
    });
});

describe('planNewFolder', () => {
    it('plans a new level under an existing folder, marking what is new', () => {
        const r = planNewFolder('1 Projects/Scoring/Phase two/Notes', rules());
        expect(r).toEqual({ ok: true, plan: { path: '1 Projects/Scoring/Phase two/Notes', existing: '1 Projects/Scoring', fresh: 'Phase two/Notes', missing: ['1 Projects/Scoring/Phase two', '1 Projects/Scoring/Phase two/Notes'] } });
    });
    it('existing levels take the vault’s own spelling, so a typed case never makes a second folder', () => {
        const r = planNewFolder('1 projects/SCORING/Fresh/deeper', rules());
        expect(r).toEqual({ ok: true, plan: { path: '1 Projects/Scoring/Fresh/deeper', existing: '1 Projects/Scoring', fresh: 'Fresh/deeper', missing: ['1 Projects/Scoring/Fresh', '1 Projects/Scoring/Fresh/deeper'] } });
        expect(planNewFolder('1 projects/scoring', rules())).toEqual({ ok: false, reason: 'new-folder-exists' });
    });
    it('says nothing to make for empty text, or text that is only forbidden characters', () => {
        expect(refusal('')).toBe('new-folder-empty');
        expect(refusal('  ')).toBe('new-folder-empty');
        expect(refusal('?? ::')).toBe('new-folder-empty');
    });
    it('refuses `..`, a leading slash and a drive letter', () => {
        for (const t of ['1 Projects/../Elsewhere', '/1 Projects/x', 'D:\\1 Projects\\x']) expect(refusal(t)).toBe('new-folder-invalid');
    });
    it('refuses when no PARA root is set, or none of them exists', () => {
        expect(refusal('1 Projects/x', { roots: [] })).toBe('new-folder-no-roots');
        expect(refusal('1 Projects/x', { roots: ['9 Missing'] })).toBe('new-folder-no-roots');
    });
    it('refuses a path outside every root, and a path that is a root’s prefix', () => {
        expect(refusal('Elsewhere/x')).toBe('new-folder-outside-roots');
        expect(refusal('1 Projects extra/x')).toBe('new-folder-outside-roots');
    });
    it('refuses a protected, inbox, Later or Feeds folder and anything inside them', () => {
        expect(refusal('1 Projects/Secret/Deep')).toBe('new-folder-off-limits');
        expect(refusal('0 Inbox/Sub')).toBe('new-folder-off-limits');
        expect(refusal('2 Areas/Later')).toBe('new-folder-off-limits');
        expect(refusal('2 Areas/Later/Sub')).toBe('new-folder-off-limits');
        expect(refusal('2 Areas/Feeds/News/Today')).toBe('new-folder-off-limits');
    });
    it('refuses a path that would hold a guarded folder, not only one inside it', () => {
        expect(refusal('2 Areas/Review', { later: '2 Areas/Review/Later' })).toBe('new-folder-off-limits');
        expect(refusal('2 Areas/Feeds', { feeds: ['2 Areas/Feeds/News'] })).toBe('new-folder-off-limits');
        expect(refusal('1 Projects/Fresh', { protectedFolders: ['1 Projects/Fresh/Deep'] })).toBe('new-folder-off-limits');
        expect(refusal('1 Projects/Fresh', { inbox: ['1 Projects/Fresh/In'] })).toBe('new-folder-off-limits');
    });
    it('refuses a file as a parent level, as the full path, or as the only root', () => {
        expect(refusal('1 Projects/Notes.md/inner')).toBe('new-folder-invalid');
        expect(refusal('1 Projects/Notes.md')).toBe('new-folder-invalid');
        expect(refusal('9 File root/x', { roots: ['9 File root'] })).toBe('new-folder-no-roots');
    });
    it('caps the typed path: 12 segments, 400 characters, 120 per segment', () => {
        const seg = (n: number): string => 'a'.repeat(n);
        const twelve = ['1 Projects', ...Array.from({ length: 11 }, (_, i) => `s${i}`)].join('/');
        expect(refusal(twelve)).toBe('ok');
        expect(refusal(`${twelve}/s12`)).toBe('new-folder-invalid');
        expect(refusal(`1 Projects/${seg(120)}`)).toBe('ok');
        expect(refusal(`1 Projects/${seg(121)}`)).toBe('new-folder-invalid');
        expect(refusal(`1 Projects/${Array.from({ length: 5 }, () => seg(100)).join('/')}`)).toBe('new-folder-invalid');
        expect(refusal('1 Projects/' + '?'.repeat(500))).toBe('new-folder-invalid');
    });
    it('refuses a folder that exists already', () => {
        expect(refusal('1 Projects/Scoring')).toBe('new-folder-exists');
    });
    it('an empty Later folder setting limits nothing', () => {
        expect(refusal('2 Areas/Anything', { later: '', feeds: [] })).toBe('ok');
    });
});
