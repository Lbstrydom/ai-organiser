import { describe, it, expect } from 'vitest';
import { buildNoteLink, parseNoteLink, resolveNoteLink } from '../src/services/filing/noteLink';

const ID = '3f2b8a4e-1c6d-4e5f-9a7b-0c1d2e3f4a5b';

describe('the link a meeting task carries', () => {
    it('is the plugin\'s own address with the vault and the id only, so it stays short', () => {
        const link = buildNoteLink('My Vault', ID);
        expect(link).toBe(`obsidian://ai-organiser-note?vault=My%20Vault&id=${ID}`);
        expect(parseNoteLink(Object.fromEntries(new URL(link).searchParams))).toEqual({ id: ID, file: '' });
    });

    it('a link made before, with the path, is still read', () => {
        const old = `obsidian://ai-organiser-note?vault=My%20Vault&id=${ID}&file=0%20Inbox%2F2026-12-15%20Scoring.md`;
        expect(parseNoteLink(Object.fromEntries(new URL(old).searchParams))).toEqual({ id: ID, file: '0 Inbox/2026-12-15 Scoring.md' });
    });

    it('only a well-formed id is accepted', () => {
        expect(parseNoteLink({ id: 'not-an-id', file: 'a.md' })).toBeNull();
        expect(parseNoteLink({ id: `${ID};drop`, file: 'a.md' })).toBeNull();
        expect(parseNoteLink({ file: 'a.md' })).toBeNull();
        expect(parseNoteLink({ id: ID.toUpperCase() })).toEqual({ id: ID, file: '' });
    });

    it('opens the one note with that id, wherever it is now', () => {
        expect(resolveNoteLink({ id: ID, file: 'old/a.md' }, [{ path: 'new/a.md', meetingId: ID }], () => true)).toEqual({ kind: 'open', path: 'new/a.md' });
    });

    it('none with the id: the path is tried, and only a note that exists', () => {
        expect(resolveNoteLink({ id: ID, file: 'old/a.md' }, [], (p) => p === 'old/a.md')).toEqual({ kind: 'open', path: 'old/a.md' });
        expect(resolveNoteLink({ id: ID, file: 'old/a.md' }, [], () => false)).toEqual({ kind: 'missing' });
        expect(resolveNoteLink({ id: ID, file: '' }, [], () => true)).toEqual({ kind: 'missing' });
    });

    it('several with the id: nothing opens', () => {
        expect(resolveNoteLink({ id: ID, file: 'a.md' }, [{ path: 'a.md', meetingId: ID }, { path: 'b.md', meetingId: ID }], () => true)).toEqual({ kind: 'several' });
    });
});

import { taskNoteLink } from '../src/services/filing/noteLink';

describe('the link a new task carries', () => {
    const o = { linkOn: true, filingOn: false, vaultName: 'My Vault', meetingId: ID, path: '0 Inbox/a b.md' };
    it('with filing off the bytes are what they always were', () => {
        expect(taskNoteLink(o)).toBe('obsidian://open?vault=My%20Vault&file=0%20Inbox%2Fa%20b.md');
    });
    it('with filing on it finds the note by its id', () => {
        expect(taskNoteLink({ ...o, filingOn: true })).toBe(`obsidian://ai-organiser-note?vault=My%20Vault&id=${ID}`);
    });
    it('with links off there is none, whatever filing says', () => {
        expect(taskNoteLink({ ...o, linkOn: false, filingOn: true })).toBeNull();
    });
});
