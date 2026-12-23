/**
 * Which heading holds a meeting note's actions is decided in one place: `actionsHeadingOf` / `actionsHeadingFor` in
 * `src/services/meetingPipeline/meetingActions.ts`, from the note's `aio-layout` property. A reader that matches `## Actions` (or the
 * brief layout's `## Next steps`) on its own would read a brief note as having no actions, silently. So every code reference to the
 * actions headings under `src/` is in this manifest, with the reason it may stand outside the seam. A new one fails here until it goes
 * through the seam or is added with a reason.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SRC = join(ROOT, 'src');

/** A code reference to an actions heading: either constant, or the heading written out in a string. */
const HEADING_REF = /\bACTIONS_HEADING\b|\bNEXT_STEPS_HEADING\b|\bASKED_HEADING\b|['"`]## (?:Actions|Next steps|Asked of you)\b/;
/**
 * The heading matched by a regex literal: `/^##\s+Actions$/m`, `/^#{2} Next\s+steps/`, `/^## (Decisions|Actions)/`. A slash, an optional
 * anchor, two hashes (or `#{2}`), a space or a whitespace class, then Actions or Next steps before the literal ends.
 */
const HEADING_REGEX = /\/\^?(?:##|#\{2\})(?: |\\s|\[)[^/\n]*?(?:Actions|Next(?: |\\s[+*]?)steps)/;
/** Doc and line comments say the heading's name; they are not code. */
const COMMENT = /^\s*(?:\*|\/\/|\/\*)/;

/** file (relative to the repo, forward slashes) -> number of lines that refer to an actions heading, and why they may */
const MANIFEST: Record<string, { lines: number; reason: string }> = {
    'src/services/meetingPipeline/meetingNoteFormat.ts': { lines: 4, reason: 'passes both headings on to its importers; renderActions and lintMeetingNote default to the classic heading when the caller names none' },
    'src/services/meetingPipeline/noteHeadings.ts': { lines: 3, reason: 'the definitions of the headings, in a module that imports nothing' },
    'src/services/meetingPipeline/meetingActions.ts': { lines: 3, reason: 'the seam itself: actionsHeadingFor maps a layout to its heading' },
    'src/services/meetingPipeline/meetingNoteOrder.ts': { lines: 4, reason: 'turns a note with its actions in three areas into the one section and back; every other reader and writer goes through the seam' },
    'src/services/meetingPipeline/levelsRender.ts': { lines: 4, reason: 'the render of the layouts in levels and its heading order; a reader goes through the seam' },
    'src/utils/minutesUtils.ts': { lines: 4, reason: 'the Minutes window\'s own markdown, not a meeting note: never read back as a note\'s actions section' },
    'src/services/meetingPipeline/execBriefShape.ts': { lines: 2, reason: 'the brief layout\'s heading table names the constant of noteHeadings.ts that the seam maps the brief layout to' },
};

function tsFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const p = join(dir, name);
        return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : [];
    });
}

function headingRefs(text: string): number {
    return text.split(/\r?\n/).filter((l) => !COMMENT.test(l) && (HEADING_REF.test(l) || HEADING_REGEX.test(l))).length;
}

describe('the actions heading is matched only through the layout seam', () => {
    it('finds a planted reference, and passes over comments (the instrument works)', () => {
        expect(headingRefs("if (l.trim() === '## Actions') return;")).toBe(1);
        expect(headingRefs('const h = `## Next steps`;')).toBe(1);
        expect(headingRefs('x === ACTIONS_HEADING')).toBe(1);
        expect(headingRefs('if (/^##\\s+Actions$/m.test(note)) return;')).toBe(1);
        expect(headingRefs('const r = /^#{2} Next\\s+steps/;')).toBe(1);
        expect(headingRefs('const r = /^## (Decisions|Actions)/m;')).toBe(1);
        expect(headingRefs('const r = /^## Next steps$/;')).toBe(1);
        expect(headingRefs("const half = '/'; const a = 'Actions';")).toBe(0);
        expect(headingRefs(' * the `## Actions` section\n// ## Actions\nconst y = 1;')).toBe(0);
    });

    it('has exactly the references the manifest lists, file by file', () => {
        const found: Record<string, number> = {};
        for (const file of tsFiles(SRC)) {
            const n = headingRefs(readFileSync(file, 'utf8'));
            if (n > 0) found[relative(ROOT, file).replace(/\\/g, '/')] = n;
        }
        expect(found).toEqual(Object.fromEntries(Object.entries(MANIFEST).map(([f, m]) => [f, m.lines])));
    });
});
