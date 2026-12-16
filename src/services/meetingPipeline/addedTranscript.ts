/**
 * What a person added to a meeting from the transcript Teams, Zoom or Meet made of the same call: the spellings, lines and speakers they
 * ticked, and the transcripts themselves. It lies in one readable file beside the recording's own transcript, which is never changed.
 *
 * The reader is strict: a file it does not fully understand is not used at all, because half of it would give a summary nobody asked for.
 * It belongs to one transcript, by a hash of all its lines; for another one the person confirms again. Pure.
 */
import type { Applied } from './confirmPlan';
import { correctText, type CorrectionRule } from './transcriptCorrections';
import type { LineRef, SpellingFix, SplitLine, Where } from './transcriptDiff';
import type { TranscriptPlatform } from './meetingTranscriptParse';
import { cleanSpeakerName, isGenericSpeaker, transcriptPeople } from './speakerLabels';
import { formatClock, parseClock, readLine, renderLines, type TranscriptLine } from './transcriptFile';

export interface AddedSource {
    /** Its file name, or what the window calls a pasted one */
    label: string;
    /** By content, as the journal keys an imported transcript */
    key: string;
    platform: TranscriptPlatform;
    lines: TranscriptLine[];
}
export interface AddedTranscript {
    meetingId: string;
    /** The transcript it was made for */
    transcriptSha256: string;
    fixes: SpellingFix[];
    splits: SplitLine[];
    lines: { where: Where; lines: TranscriptLine[] }[];
    sources: AddedSource[];
    /** What the note was last made with; absent: not known */
    applied?: Applied;
}

export const ADDED_PROPERTY = 'aio-added-transcript-of';
export const ADDED_KEYS_PROPERTY = 'aio-added-keys';
const APPLIED = 'aio-added-applied';
const VERSION = '1';
const PLATFORMS: readonly TranscriptPlatform[] = ['teams', 'zoom', 'meet', 'transcript'];
const HEADING: Record<Where, string> = { during: 'Lines added during the recording', before: 'Lines added before the recording', after: 'Lines added after the recording' };
const SPELLINGS = 'Use these spellings';
const WHO = 'Who said it';

export const addedPath = (transcriptPath: string): string => transcriptPath.replace(/(?:\.md)?$/i, ' (added).md');

/** The lines as the file holds them. Everything is worked out from these, so it comes out the same when the file is read again. */
export const asStored = (lines: readonly TranscriptLine[]): TranscriptLine[] => renderLines(lines).flatMap((l) => readLine(l) ?? []);

/** Hashed to say which transcript something was made for: every line's time, speaker and words, before any correction. */
export const transcriptText = (lines: readonly TranscriptLine[]): string => JSON.stringify(lines.map((l) => [Math.floor(l.at), l.speaker ?? '', l.text]));

const refText = (r: LineRef): string => `[${formatClock(r.at)}${r.nth === undefined ? '' : ` #${r.nth}`}]`;
const readRef = (clock: string, nth: string | undefined): LineRef | null => {
    const at = parseClock(clock);
    const n = nth === undefined ? undefined : Number(nth);
    return at === null || (n !== undefined && n < 2) ? null : { at, ...(n === undefined ? {} : { nth: n }) };
};
const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim();
const ARROW = ' -> ';
/** What the file can carry, and what can be read back from it */
export const usableFix = (f: SpellingFix): boolean => [f.from, f.to].every((t) => oneLine(t) !== '' && !t.includes(ARROW.trim()) && !/^\[/.test(oneLine(t)));

/** Encoded, so that no word in it can be read as a property */
const appliedLine = (a: Applied): string => `${APPLIED}: ${a.namesSha256} ${a.restSha256} ${encodeURIComponent(JSON.stringify(a.fixes.map((f) => [f.from, f.to])))}\n`;
/** Undefined for anything that is not as it was written: then it is not known, which costs a summary and nothing else. */
function readApplied(value: string | undefined): Applied | undefined {
    const m = /^([0-9a-f]{64}) ([0-9a-f]{64}) (\S+)$/.exec(value ?? '');
    if (!m) return undefined;
    try {
        const fixes = JSON.parse(decodeURIComponent(m[3])) as unknown;
        const pairs = Array.isArray(fixes) && fixes.every((f): f is [string, string] => Array.isArray(f) && f.length === 2 && f.every((x) => typeof x === 'string')) ? fixes : null;
        return pairs ? { namesSha256: m[1], restSha256: m[2], fixes: pairs.map(([from, to]) => ({ from, to })) } : undefined;
    } catch { return undefined; }
}
/** The file without it: what a summary is made from does not change when only this does. */
/** The same file with only that property set. Everything else stays as it is written, also when the file was put in another form. */
export function withApplied(text: string, applied: Applied): string {
    const bare = withoutApplied(text);
    const head = /^---(\r?\n)(?:(?!---).*\r?\n)*(?=---)/.exec(bare);
    return head ? `${head[0]}${appliedLine(applied).trimEnd()}${head[1]}${bare.slice(head[0].length)}` : text;
}
export const withoutApplied = (text: string): string => text.replace(new RegExp(`^(---\\r?\\n(?:(?!---).*\\r?\\n)*?)${APPLIED}:.*\\r?\\n`), '$1');

export function renderAdded(a: AddedTranscript): string {
    const part = (heading: string, lines: readonly string[]): string => (lines.length > 0 ? `## ${heading}\n${lines.join('\n')}\n` : '');
    const parts = [
        part(SPELLINGS, a.fixes.filter(usableFix).map((f) => `- ${f.in ? `${refText(f.in)} ` : ''}${oneLine(f.from)}${ARROW}${oneLine(f.to)}`)),
        part(WHO, a.splits.map((s) => `- ${refText(s.in)} ${cleanSpeakerName(s.label)} = ${cleanSpeakerName(s.speaker)}`)),
        ...a.lines.map((g) => part(HEADING[g.where], renderLines(g.lines))),
        ...a.sources.map((s, i) => `## Transcript ${i + 1} (${s.platform}): ${oneLine(s.label) || s.platform}\n${renderLines(s.lines).join('\n')}\n`),
    ];
    return `---\n${ADDED_PROPERTY}: ${a.meetingId}\n${ADDED_KEYS_PROPERTY}: ${a.sources.map((s) => s.key).join(' ')}\naio-added-for: ${a.transcriptSha256}\naio-added-version: ${VERSION}\n${a.applied ? appliedLine(a.applied) : ''}---\n\n${parts.filter((p) => p !== '').join('\n')}`;
}

/** Null: it is not one, or not as it was written. */
export function parseAdded(text: string): AddedTranscript | null {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    const property = (name: string): string | undefined => new RegExp(`^${name}:[ \\t]*(.*?)[ \\t]*\\r?$`, 'm').exec(fm?.[1] ?? '')?.[1].replace(/^(["'])(.*)\1$/, '$2');
    const meetingId = property(ADDED_PROPERTY);
    const transcriptSha256 = property('aio-added-for');
    const keys = (property(ADDED_KEYS_PROPERTY) ?? '').split(/\s+/).filter((k) => k !== '');
    if (!fm || !meetingId || !/^[0-9a-f]{64}$/.test(transcriptSha256 ?? '') || property('aio-added-version') !== VERSION) return null;
    const out: AddedTranscript = { meetingId, transcriptSha256: transcriptSha256!, fixes: [], splits: [], lines: [], sources: [] };
    const applied = readApplied(property(APPLIED));
    if (applied) out.applied = applied;
    let take: ((line: string) => boolean) | null = null;
    const seen = new Set<string>();
    for (const raw of text.slice(fm[0].length).split(/\r?\n/)) {
        if (raw.trim() === '') continue;
        const heading = /^## (.*)$/.exec(raw)?.[1].trimEnd();
        if (heading === undefined) { if (!take?.(raw.trimEnd())) return null; continue; }
        if (seen.has(heading)) return null;
        seen.add(heading);
        const source = /^Transcript (\d+) \((\w+)\): (.+)$/.exec(heading);
        const where = (Object.keys(HEADING) as Where[]).find((w) => HEADING[w] === heading);
        if (heading === SPELLINGS) take = (l) => {
            const m = /^- (?:\[([\d:]+)(?: #(\d+))?\] )?(.+?) -> (.+)$/.exec(l);
            const ref = m?.[1] === undefined ? undefined : readRef(m[1], m[2]);
            if (!m || ref === null) return false;
            const fix: SpellingFix = { from: m[3], to: m[4], ...(ref ? { in: ref } : {}) };
            if (!usableFix(fix)) return false;
            out.fixes.push(fix);
            return true;
        }; else if (heading === WHO) take = (l) => {
            const m = /^- \[([\d:]+)(?: #(\d+))?\] (.+?) = (.+)$/.exec(l);
            const ref = m ? readRef(m[1], m[2]) : null;
            if (!m || !ref) return false;
            out.splits.push({ in: ref, label: m[3], speaker: m[4] });
            return true;
        }; else if (where || source) {
            const lines: TranscriptLine[] = [];
            if (where) out.lines.push({ where, lines });
            else {
                const platform = PLATFORMS.find((p) => p === source![2]);
                if (!platform || Number(source![1]) !== out.sources.length + 1 || keys[out.sources.length] === undefined) return null;
                out.sources.push({ label: source![3], key: keys[out.sources.length], platform, lines });
            }
            take = (l) => { const line = readLine(l); if (line) lines.push(line); return line !== null; };
        } else return null;
    }
    // Two fixes for the same words at the same place: which one counts cannot be said.
    const fixed = out.fixes.map((f) => JSON.stringify([f.from.toLowerCase(), f.in ?? null]));
    return out.sources.length > 0 && keys.length === out.sources.length && new Set(fixed).size === fixed.length ? out : null;
}

/** Every text in it, for the keep-out rules. */
export const addedText = (a: AddedTranscript): string => [...a.fixes.map((f) => f.to), ...a.splits.map((s) => s.speaker), ...a.lines.flatMap((g) => renderLines(g.lines))].join('\n');

/**
 * The lines a summary is made from, with what the person ticked. `raw`: the stored transcript; `lines`: the same lines with the person's
 * corrections and the names, one for one.
 */
export function applyAdded(a: AddedTranscript, raw: readonly TranscriptLine[], lines: readonly TranscriptLine[]): TranscriptLine[] {
    const names = new Map<string, string>();
    raw.forEach((l, i) => { const now = lines[i]?.speaker; if (l.speaker && now) names.set(l.speaker, now); });
    const called = (speaker: string | undefined): { speaker?: string } => (speaker ? { speaker: names.get(speaker) ?? speaker } : {});

    const index = new Map<string, number>();
    let nth = 1;
    raw.forEach((l, i) => {
        const at = Math.floor(l.at);
        nth = i > 0 && Math.floor(raw[i - 1].at) === at ? nth + 1 : 1;
        if (!index.has(`${at}/${nth}`)) index.set(`${at}/${nth}`, i);
    });
    const lineOf = (r: LineRef): number | undefined => index.get(`${r.at}/${r.nth ?? 1}`);
    const whole: CorrectionRule[] = a.fixes.filter((f) => !f.in);
    const here = new Map<number, CorrectionRule[]>();
    for (const f of a.fixes) { const i = f.in ? lineOf(f.in) : undefined; if (i !== undefined) here.set(i, [...(here.get(i) ?? []), f]); }
    const said = new Map<number, string>();
    for (const s of a.splits) { const i = lineOf(s.in); if (i !== undefined && raw[i].speaker === s.label) said.set(i, s.speaker); }

    // A fix for one line goes before one for the whole meeting.
    const own = lines.map((l, i): TranscriptLine => {
        const rules = [...(here.get(i) ?? []), ...whole.filter((w) => !here.get(i)?.some((h) => h.from.toLowerCase() === w.from.toLowerCase()))];
        const who = said.get(i);
        return { ...l, text: rules.length > 0 ? correctText(l.text, rules) : l.text, ...(who === undefined ? {} : called(who)) };
    });
    const group = (where: Where): TranscriptLine[] => a.lines.filter((g) => g.where === where).flatMap((g) => g.lines).map((l) => ({ ...l, ...called(l.speaker) }));
    const out: TranscriptLine[] = [...group('before')];
    const during = group('during').sort((x, y) => x.at - y.at);
    let next = 0;
    for (const l of own) {
        while (next < during.length && during[next].at <= l.at) out.push(during[next++]);
        out.push(l);
    }
    return [...out, ...during.slice(next), ...group('after')];
}

// ---- the names of an added transcript --------------------------------------------------------------------------------------------

const SUFFIX = /^(?:jr|sr|ii|iii|iv|phd|md|msc|bsc|mba|esq|cpa)\.?$/i;

/** The name to show for a label of Teams, Zoom or Meet; null when it names nobody (`Speaker 2`, an address, a phone). */
export function displayName(label: string): string | null {
    if (transcriptPeople([label]).length === 0) return null;
    let name = label.replace(/(?:\s*(?:\[[^\]]*\]|\([^)]*\)))+\s*$/, '').replace(/\s*\|.*$/, '').replace(/\s+[-–]\s+.*$/, '').trim();
    const parts = name.split(',').map((p) => p.trim());
    if (parts.length === 2 && parts[0] !== '' && parts[1] !== '') name = SUFFIX.test(parts[1]) ? parts[0] : `${parts[1]} ${parts[0]}`;
    const clean = cleanSpeakerName(name);
    return clean === '' || isGenericSpeaker(clean) ? null : clean;
}
