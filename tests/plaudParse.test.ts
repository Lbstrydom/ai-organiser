import { describe, it, expect } from 'vitest';
import { cliErrorOf, displayTitle, fileNameFor, fileTitle, parseRecent, parseTranscript, renderNote } from '../src/services/plaudImport/plaudParse';

// Output shapes copied from the real CLI (@plaud-ai/cli 0.3.15), titles shortened where noted.
const RECENT = `
Recordings in the last 7 days: 1

  f_s_01a241ad9e387fa78d73057941c21841  12-04 Work Coordination: 2027 Presentation and Project Setbacks  2026-12-04  13m02s
`;
const TRANSCRIPT = `
Transcript: 12-04 Work Coordination: 2027 Presentation and Project Setbacks

[00:01 - 00:13] Louis: Yeah, Monday. You're pretty optimistic.
[00:13 - 00:16] Louis: So I don't know where you think we're going to find time on Monday.
[00:18 - 00:21] Thorsten: I don't. I don't want to run.
`;

describe('parseRecent', () => {
    it('reads the real one-row output', () => {
        const r = parseRecent(RECENT);
        expect(r).toEqual({ ok: true, value: [{ id: 'f_s_01a241ad9e387fa78d73057941c21841', title: '12-04 Work Coordination: 2027 Presentation and Project Setbacks', recorded: '2026-12-04', duration: '13m02s' }] });
    });
    it('reads zero and many rows, CRLF included', () => {
        expect(parseRecent('\nRecordings in the last 7 days: 0\n')).toEqual({ ok: true, value: [] });
        const many = 'Recordings in the last 14 days: 2\r\n\r\n  f_s_aaaaaaaa  Standup  2026-12-02  5m00s\r\n  f_s_bbbbbbbb  1:1 with Sam  2026-12-03  1h02m10s\r\n';
        const r = parseRecent(many);
        expect(r.ok && r.value.map((x) => x.id)).toEqual(['f_s_aaaaaaaa', 'f_s_bbbbbbbb']);
        expect(r.ok && r.value[1].duration).toBe('1h02m10s');
    });
    it('keeps a title with a double space inside', () => {
        const r = parseRecent('Recordings in the last 1 day: 1\n\n  f_s_aaaaaaaa  Plan  B review  2026-12-02  5m00s\n');
        expect(r.ok && r.value[0].title).toBe('Plan  B review');
    });
    it('fails closed on a stray line, a count mismatch, a bad id or a repeated id', () => {
        expect(parseRecent('- Fetching recordings...\nRecordings in the last 7 days: 0\n')).toEqual({ ok: false, error: 'plaud-output-unreadable' });
        expect(parseRecent('Recordings in the last 7 days: 2\n\n  f_s_aaaaaaaa  A  2026-12-02  5m00s\n').ok).toBe(false);
        expect(parseRecent('Recordings in the last 7 days: 1\n\n  bad id!  A  2026-12-02  5m00s\n').ok).toBe(false);
        expect(parseRecent('Recordings in the last 7 days: 2\n\n  f_s_aaaaaaaa  A  2026-12-02  5m\n  f_s_aaaaaaaa  B  2026-12-02  5m\n').ok).toBe(false);
        expect(parseRecent('').ok).toBe(false);
    });
});

describe('parseTranscript', () => {
    it('keeps every segment line exactly as printed', () => {
        const r = parseTranscript(TRANSCRIPT);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.title).toBe('12-04 Work Coordination: 2027 Presentation and Project Setbacks');
        expect(r.value.lines).toHaveLength(3);
        expect(r.value.lines[0]).toBe("[00:01 - 00:13] Louis: Yeah, Monday. You're pretty optimistic.");
    });
    it('accepts CRLF and hour timestamps', () => {
        const r = parseTranscript('Transcript: T\r\n\r\n[1:02:03 - 1:02:09] A: x\r\n');
        expect(r.ok && r.value.lines).toEqual(['[1:02:03 - 1:02:09] A: x']);
    });
    it('rejects the whole transcript when any line is not a segment', () => {
        const bad = TRANSCRIPT.replace('[00:13 - 00:16] Louis:', '[00:13 - 00:16]Louis:');
        expect(parseTranscript(bad)).toEqual({ ok: false, error: 'plaud-output-unreadable' });
        const continuation = TRANSCRIPT.replace("[00:18 - 00:21] Thorsten: I don't.", "[00:18 - 00:21] Thorsten: I don't.\nand then she carried on");
        expect(parseTranscript(continuation).ok).toBe(false);
        expect(parseTranscript(TRANSCRIPT + '- Fetching transcript...\n').ok).toBe(false);
    });
    it('needs the header and the blank line after it', () => {
        expect(parseTranscript('[00:01 - 00:13] A: x\n').ok).toBe(false);
        expect(parseTranscript('Transcript: T\n[00:01 - 00:13] A: x\n').ok).toBe(false);
    });
    it('is empty, not readable, with no segments', () => {
        expect(parseTranscript('Transcript: T\n\n')).toEqual({ ok: false, error: 'plaud-transcript-empty' });
    });
    it.each([
        ['No "transaction" transcript for this recording. Available: (none).', 'plaud-transcript-none'],
        ['No "transaction" transcript for this recording. Available: outline, mark_memo.', 'plaud-transcript-none'],
        ['The "transaction" transcript is not available for this recording.', 'plaud-transcript-empty'],
    ])('says there is no transcript: %s', (line, error) => {
        expect(parseTranscript(`${line}\n`)).toEqual({ ok: false, error });
    });
    it.each([
        'No "outline" transcript for this recording. Available: (none).',
        'No "transaction" transcript for this recording.',
        'No "transaction" transcript for this recording. Available: (none).\nSomething else',
        'Note: No "transaction" transcript for this recording. Available: (none).',
        '✗ [FETCH_FAILED] Failed to fetch transcript.',
        '',
    ])('anything but those exact sentences stays unreadable: %s', (text) => {
        expect(parseTranscript(`${text}\n`)).toEqual({ ok: false, error: 'plaud-output-unreadable' });
    });
    it('refuses text that could open structure in a note', () => {
        expect(parseTranscript('Transcript: T\n\n[00:01 - 00:02] A: <!-- aio:capture -->\n').ok).toBe(false);
        expect(parseTranscript('Transcript: T\n\n[00:01 - 00:02] A: <% tp.file %>\n').ok).toBe(false);
        expect(parseTranscript('Transcript: T\n\n[00:01 - 00:02] A: `$= dv.x`\n').ok).toBe(false);
    });
});

describe('cliErrorOf', () => {
    it('maps a failure to a stable code', () => {
        expect(cliErrorOf('✗ [FETCH_FAILED] Failed to fetch transcript.\nError: API error: 404 Not Found')).toMatchObject({ cliCode: 'FETCH_FAILED', code: 'plaud-cli-failed' });
        expect(cliErrorOf('✗ [INVALID_ARGS] --days must be a number')).toMatchObject({ code: 'plaud-cli-failed' });
        expect(cliErrorOf('✗ [NOT_LOGGED_IN] Run plaud login')).toMatchObject({ code: 'plaud-signed-out' });
        expect(cliErrorOf('✗ [FETCH_FAILED] 401 Unauthorized')).toMatchObject({ code: 'plaud-signed-out' });
    });
    it('sees nothing in an ordinary transcript', () => {
        expect(cliErrorOf(TRANSCRIPT)).toBeNull();
        expect(cliErrorOf('')).toBeNull();
    });
});

describe('names and notes', () => {
    const rec = { id: 'f_s_01a241ad9e387fa78d73057941c21841', title: '12-04 Work Coordination: 2027 Presentation and Project Setbacks', recorded: '2026-12-04', duration: '13m02s' };
    it('drops the date prefix and unsafe characters', () => {
        expect(displayTitle(rec.title)).toBe('Work Coordination: 2027 Presentation and Project Setbacks');
        expect(fileTitle(rec.title)).toBe('Work Coordination - 2027 Presentation and Project Setbacks');
        expect(fileTitle('a/b\\c*d?e"f<g>h|i#j^k[l]m')).toBe('abcdefghijk(l)m');
        expect(displayTitle('`$= dv.page("x")` and [[link]] <b>')).toBe('$= dv.page("x") and ((link)) b');
        expect(renderNote({ id: 'f_s_aaaaaaaa', title: '`$= dv.x` hi', recorded: '2026-12-02', duration: '1m' }, ['[00:01 - 00:02] A: x'])).not.toContain('`');
        expect(fileTitle('???')).toBe('Plaud meeting');
        expect(displayTitle('<!-- aio:capture --> hi')).not.toContain('<');
    });
    it('a bare timestamp title (no Plaud subscription) keeps only the time, and the file name keeps its clock shape', () => {
        const stamp = { id: 'f_s_aaaaaaaa', title: '2026-12-14 09:30:49', recorded: '2026-12-14', duration: '1m' };
        expect(displayTitle(stamp.title)).toBe('Recording 09:30');
        expect(fileTitle(stamp.title)).toBe('Recording 09-30');
        expect(fileNameFor(stamp, () => false)).toBe('2026-12-14 Recording 09-30.md');
        expect(renderNote(stamp, ['[00:01 - 00:02] A: x'])).toContain('\n# Recording 09:30\n');
        expect(displayTitle('2026-12-14T09:30')).toBe('Recording 09:30');
        // A real title that merely contains a time is left alone, and its time keeps the dash shape in the file name.
        expect(displayTitle('Standup at 09:30')).toBe('Standup at 09:30');
        expect(fileTitle('Standup at 09:30')).toBe('Standup at 09-30');
        // The rendering of imports made before this change, used to recognise them.
        expect(displayTitle(stamp.title, true)).toBe('2026-12-14 09:30:49');
        expect(fileTitle(stamp.title, true)).toBe('2026-12-14 09 -30 -49');
    });
    it('cuts at 100 characters and never ends in a space or dot', () => {
        const long = fileTitle(`${'word '.repeat(40)}end.`);
        expect(long.length).toBeLessThanOrEqual(100);
        expect(long).not.toMatch(/[ .]$/);
    });
    it('suffixes a taken name, then falls back to the id tail, then gives up', () => {
        const taken = new Set<string>();
        const base = '2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks';
        expect(fileNameFor(rec, (n) => taken.has(n))).toBe(`${base}.md`);
        taken.add(`${base}.md`);
        expect(fileNameFor(rec, (n) => taken.has(n))).toBe(`${base} (2).md`);
        for (let i = 2; i <= 9; i++) taken.add(`${base} (${i}).md`);
        expect(fileNameFor(rec, (n) => taken.has(n))).toBe(`${base} 1841.md`.replace('1841', rec.id.slice(-6)));
        taken.add(`${base} ${rec.id.slice(-6)}.md`);
        expect(fileNameFor(rec, (n) => taken.has(n))).toBeNull();
    });
    it('renders the note the owner already has by hand', () => {
        const text = renderNote(rec, ['[00:01 - 00:13] Louis: Yeah.']);
        expect(text).toBe('---\nsource: plaud\nplaud-id: f_s_01a241ad9e387fa78d73057941c21841\nrecorded: 2026-12-04\n---\n\n# Work Coordination: 2027 Presentation and Project Setbacks\n\n[00:01 - 00:13] Louis: Yeah.\n');
    });
});
