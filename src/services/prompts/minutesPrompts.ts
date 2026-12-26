import { repairJsonStrings } from '../../utils/responseParser';
import type { MinutesStyle } from '../../core/constants';
import { logger } from '../../utils/logger';

export type MeetingContext = 'internal' | 'external' | 'board';
export type OutputAudience = 'internal' | 'external';
export type ConfidentialityLevel = 'public' | 'internal' | 'confidential' | 'strictly_confidential';

export interface MeetingMetadata {
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    timezone: string;
    meetingContext: MeetingContext;
    outputAudience: OutputAudience;
    confidentialityLevel: ConfidentialityLevel;
    chair: string;
    location: string;
    agenda: string[];
    dualOutput: boolean;
    obsidianTasksFormat: boolean;
    minuteTaker: string;
}

export interface Participant {
    name: string;
    role?: string;
    organisation?: string;
    attendance?: 'present' | 'apologies' | 'partial';
}

export interface TranscriptSegment {
    t?: string;
    speaker?: string;
    text: string;
}

export interface Decision {
    id: string;
    agenda_item_ref?: number | null;
    text: string;
    owner?: string;
    due_date?: string;
    verbatim_quote?: string;
    confidence: 'high' | 'medium' | 'low';
    source_timecodes?: string[];
}

export interface Action {
    id: string;
    agenda_item_ref?: number | null;
    text: string;
    owner: string;
    due_date: string;
    status?: string;
    confidence: 'high' | 'medium' | 'low';
    source_timecodes?: string[];
}

export interface Risk {
    id: string;
    text: string;
    impact?: string;
    mitigation?: string;
    owner?: string;
    confidence: 'high' | 'medium' | 'low';
}

export interface NotablePoint {
    id: string;
    agenda_item_ref?: number | null;
    text: string;
    confidence: 'high' | 'medium' | 'low';
}

export interface OpenQuestion {
    id: string;
    text: string;
    owner?: string;
    confidence: 'high' | 'medium' | 'low';
}

export interface DeferredItem {
    id: string;
    text: string;
    reason?: string;
}

export interface GTDAction {
    text: string;
    /** Prompt-guided context, e.g. @office, @home, @call, @computer, @agenda, @errand */
    context: string;
    owner?: string;
    /** 'medium' intentionally omitted during rendering — only low/high annotated */
    energy?: 'low' | 'medium' | 'high';
}

export interface GTDWaitingItem {
    text: string;
    waiting_on: string;
    chase_date?: string;
}

export interface GTDProcessing {
    next_actions: GTDAction[];
    waiting_for: GTDWaitingItem[];
    projects: string[];
    someday_maybe: string[];
}

export interface MinutesJSON {
    metadata: {
        title: string;
        date: string;
        start_time: string;
        end_time: string;
        timezone: string;
        meeting_context: MeetingContext;
        output_audience: OutputAudience;
        confidentiality_level: ConfidentialityLevel;
        chair: string;
        minute_taker: string;
        location: string;
        quorum_present: boolean | null;
        /** Minutes style used to generate this output (Phase 3 TRA) */
        style?: MinutesStyle;
        /**
         * F2c — Did the user confirm speaker labels via SpeakerReviewPanel?
         * Single-source rule (R3 M3): transcript-note is canonical, minutes
         * inherit this flag. Renderer surfaces it in the output frontmatter.
         */
        speakers_verified?: boolean;
        /** F2c — Machine-readable detection status; mirrors transcript frontmatter */
        speaker_detection_status?: 'detected' | 'failed' | 'skipped' | 'unavailable' | 'not-required';
    };
    participants: Participant[];
    agenda: string[];
    decisions: Decision[];
    actions: Action[];
    risks: Risk[];
    notable_points: NotablePoint[];
    open_questions: OpenQuestion[];
    deferred_items: DeferredItem[];
    gtd_processing?: GTDProcessing;
}

export interface ParsedMinutes {
    json: MinutesJSON;
    markdown: string;
    markdownExternal: string | null;
}

export const MINUTES_JSON_DELIMITER = '<<AIO_MINUTES_JSON_END>>';

// ============================================================================
// Style-based prompt system (Phase 2 TRA)
// ============================================================================

export interface MinutesStylePromptOptions {
    minutesStyle: MinutesStyle;
    outputLanguage: string;
    useGTD?: boolean;
    dualOutput?: boolean;
    dictionaryContent?: string;
    contextSummary?: string;
    styleReference?: string;       // only for 'guided' style
    meetingContext?: MeetingContext;
    outputAudience?: OutputAudience;
    customInstructions?: string;
    /**
     * The whole meeting is in one request: ask for the exact words, the speaker and the state of every action and decision, name no one
     * by seniority, and set no limit on their number. Absent: the prompt is what it always was, byte for byte.
     */
    evidence?: true;
    /** With `evidence`, for a note in levels: stricter about what is an action and when a time is a day. A second check follows that reading */
    levels?: true;
    /** With `evidence`: first what the meeting was about, then only actions that serve it as main actions */
    meaning?: true;
    /** With `evidence`: what the meeting did with each matter (a decision made here or elsewhere, a point told or asked about) and its agenda point. Absent: the prompt is unchanged. */
    functions?: true;
    /** With `functions`: of every agenda point, whether the meeting talked about it and when (`AGENDA_POINTS_SECTION`). Absent: the prompt is unchanged. */
    agendaPoints?: true;
    /** With `evidence`: the parts of the meeting (the matters it dealt with, with their times and a short version) and the part of every item. Absent: the prompt is unchanged. */
    parts?: true;
}

/**
 * Build the complete system prompt for minutes generation based on the selected style.
 * Dispatches to style-specific core builder, then appends the shared suffix
 * (accuracy rules, GTD, schema, self-check, edge cases).
 *
 * Replaces the old buildMinutesSystemPrompt() which embedded persona instructions inline.
 */
export function getStyleSystemPrompt(options: MinutesStylePromptOptions): string {
    const styleCore = options.evidence ? withoutLimits(getStyleCore(options)) : getStyleCore(options);
    const sharedSuffix = buildSharedPromptSuffix(options);
    return `${styleCore}\n\n${sharedSuffix}`;
}

/** The style without its limits on actions and decisions: an agreed action is never left out for being the sixteenth. */
function withoutLimits(core: string): string {
    return core
        .replace('- Only include formally agreed decisions and explicitly assigned actions.\n', '')
        .replace('Maximum 10 rows. ', '')
        .replace('Maximum 15 rows. ', '')
        .replace('- Cap decisions at 10 and actions at 15; consolidate where possible.\n', '');
}

const evidenceDeadline = (levels: boolean): string => `<<< DEADLINE INFERENCE >>>

due_date is one day, written as YYYY-MM-DD, or "TBC". Never a weekday or other words.
- When a time was said ("on Wednesday", "the day after tomorrow", "in two weeks"), look the day up in the calendar below the transcript. This holds for every action, small ones too, also when another person named the day and the owner agreed.
${levels ? `- A day is written only when the words fix one day: a date, a weekday, "today", "tomorrow", "the day after tomorrow", "in two weeks", or the end of a period ("by the end of February", "before the end of the quarter", "by the end of the week"). A weekday is the first such day after the meeting.
- A loose time stays loose: "in January", "next week", "next month", "early March", "over the summer" are no day. Then due_date is "TBC" and the words as said are kept in text ("... in January"). Never pick a day inside a period that nobody named.
- "TBC" also when no time was said, or when it cannot be put on a day ("when it suits"); then keep those words in text.
` : `- A weekday is the first such day after the meeting. For a period ("next month", "before the end of the quarter", "between the two holidays") take its last day, also when only the work was put in that period. The last day of "this week" or "next week" is its Friday; "the beginning of" a month ends on its 7th day and "the middle of" it on its 20th.
- "TBC" only when no time was said, or when it cannot be put on a day ("when it suits"); then keep those words in text.
`}- No calendar below the transcript: the day of the meeting is not known. Then only a date that was said in full is a date; for "Saturday" or "tomorrow" write "TBC", keep the words in text, and never guess a date.

`;

/** For the whole reading: a model is bad at working out which date "Saturday" is, so it can look it up. '' without a usable date. */
export function meetingCalendar(date: string): string {
    const start = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
    // Date.parse makes 2 March of 30 February
    if (Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== date) return '';
    const day = (n: number): string => {
        const d = new Date(start + n * 86_400_000);
        return `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()]} ${d.toISOString().slice(0, 10)}`;
    };
    // Days to the Friday of the meeting's own week; after that Friday there is no "this week" left to name
    const friday = 5 - new Date(start).getUTCDay();
    const weeks = friday >= 0 && friday < 5 ? `\nThis week ends on ${day(friday)}. Next week is ${day(friday + 3)} to ${day(friday + 7)}.` : '';
    // The days below stop before the end of a next month or a quarter, so those ends are given
    const [year, month] = [new Date(start).getUTCFullYear(), new Date(start).getUTCMonth()];
    const lastOf = (m: number): string => day((Date.UTC(year, m + 1, 0) - start) / 86_400_000);
    const ends = `\nThis month ends on ${lastOf(month)}, next month on ${lastOf(month + 1)}, this quarter on ${lastOf(month - (month % 3) + 2)}, next quarter on ${lastOf(month - (month % 3) + 5)}.`;
    return `\n\n<<< CALENDAR >>>\n\nThe meeting was on ${day(0)}.${weeks}${ends} The days after it:\n${Array.from({ length: 35 }, (_, i) => day(i + 1)).join('\n')}`;
}

const evidenceOwner = (levels: boolean): string => `<<< OWNER INFERENCE >>>

The owner is the person who will do it: who took it on, or who was asked and did not refuse.
When someone says who will do it ("Maria will prepare the slides"), that person is the owner, also when they are not in the meeting and not among the participants. Never put the speaker who said it in their place. Write the name as it was said. Only for someone among the participants may you write the fuller name from that list; never add a surname from a dictionary, a document or your own knowledge.
A person who is only mentioned ("we should ask Maria", "Maria said") is not the owner. When two people have that name and it is not clear which one is meant, the owner is "TBC".
If nobody was named or it is not clear, the owner is "TBC". Never choose an owner by seniority, by role or by who talks most.
${levels ? `Two different results are two actions, also when one is a general ask and the other one instance of it. "underway" is only for work where nothing is left to do but what was already going on: where a next step is asked or agreed, list that step. Where the meeting goes through a list of cases (deals, projects, people, items), give for every case its own verdict and next step, none left out.
When someone hands several tasks to one person or takes several on in one go ("Maria, can you take these", then one after the other), every one of them is that person's, though the name is said once. When it stays unclear who such a list was meant for, leave each owner "TBC" and write ONE open question that asks who takes the list on.
` : ``}If someone says they are waiting for another person to do something, the owner is that other person and state is "waiting".`;

const evidenceSection = (levels: boolean): string => `<<< THE WHOLE MEETING >>>

The transcript is the whole meeting. People leave a subject and come back to it, so read to the end before you write.
- What was said later counts over what was said earlier: a changed owner, date or decision is recorded in its final form only.
- One action is one entry, however often it was mentioned.
- List every agreed action and every decision. There is no maximum.
${levels ? `- An action needs someone who takes it on, is asked to do it, or agrees to it. Not an action: a wish or a hope ("it would be good if ..."), a worry ("we have to make sure that ..."), a problem only named ("we need to get this into the system"), thinking aloud, a possibility or an example, advice nobody took up, a report of work already being done ("I'm building that now", "we are working on it"), and something done during the meeting itself. Give such an item as state "proposed", "underway" or "done", or leave it as a notable point.
- Every promise someone makes about their own next step is an action, also a small one said in passing or half way through a long answer ("I'll check who has access", "I'll try that button", "I'll ask finance"). A request to a person who does not refuse is an action too.
` : `- Every promise someone makes about their own next step is an action, also a small one said in passing or half way through a long answer ("I'll check who has access", "I'll try that button", "I'll ask finance").
`}- A promise to stop, pause, wait with or not do something ("I'll stop changing it on Friday") is an action like any other, also when the others agreed to it.
- One matter has one place. What is an action is not a decision as well, and neither is told again as a risk, an open question or a deferred item. notable_points hold what the actions and decisions do not say and someone who was not there would want to know: reasons, facts, numbers and prices, how things stand, how someone sees it, praise and criticism. Each is one short sentence about one matter. Leave out a point when the note tells the reader the same without it: background that an action or decision makes clear, that something was discussed, an aside, who came or left. A long talk does not need more points, it needs the ones that matter. The date of the next meeting is a notable point, not a decision.
- Write in a text only what was said. Never add that something was not said, not stated or not taken on: the fields show that.
- Keep the names. When an action is to ask, contact, inform or hand over to a person, its text names that person as they were called, not only their role: "Ask Maria Berg, the system administrator, to ...". When the meeting was not sure who it is, or named someone else for it later, name everyone who was mentioned for it and say that it is not certain.
${levels ? `- Work that the meeting AGREED must be done but left open who does it ("this must be repaired, yes, we will see who does it") is an action too: owner "TBC", state "unowned". It is not an open question. One person saying that something must or should happen, with nobody agreeing to do it, is not: that is "proposed".
- The text of an action is understood on its own, away from the meeting: it names the thing, the person or the project it is about, never only "it", "this" or "the list".
- "awaited" of an action: "yes" when the talk shows that someone waits for it or that other work cannot go on without it; "no" otherwise.
- open_questions: only what the meeting itself asked or left undecided and that still has no answer at the end, written as a question. Never a missing owner or date of an action (but the one question about a handed-out list), and nothing about these minutes themselves. Give quote and source_timecodes as below.
` : `- Work that the meeting said must be done but that nobody took on ("this must be repaired, we will see who does it") is an action too: owner "TBC", state "unowned". It is not an open question.
- open_questions: only what the meeting itself asked or left undecided and that still has no answer at the end, written as a question. Never a missing owner or date of an action, and nothing about these minutes themselves. Give quote and source_timecodes as below.
`}
For every action and every decision give:
- quote: 6 to 30 words copied exactly from the transcript, in its own language, without the time stamp and the speaker's name. For an action, the words in which someone takes it on or is asked to do it. When that is only a short answer ("I will."): copy that whole sentence and give its own time. Never translate, correct or shorten them.
- source_timecodes: the time stamp of the line the quote is from, copied whole, with its hour when it has one: ["12:34"] or ["1:12:34"].
- said_by: the speaker of that line, as the transcript writes it.
${levels ? `- state: for an action "agreed", "unowned" (it must be done, but nobody took it on), "proposed" (an idea, a wish or a worry that nobody took on or agreed), "underway" (work already being done, reported, with no new promise), "waiting" (it depends on someone else doing it first), "done" (done during the meeting itself) or "withdrawn" (taken back later in the meeting). For a decision "agreed", "proposed" or "withdrawn".` : `- state: for an action "agreed", "unowned" (it must be done, but nobody took it on), "proposed" (only an idea or a wish: nobody said that it must be done), "waiting" (it depends on someone else doing it first) or "withdrawn" (taken back later in the meeting). For a decision "agreed", "proposed" or "withdrawn".`}`;

/** What the meeting did with each matter, so the minutes can follow it. Only in the whole reading, with functions on. */
export const FUNCTIONS_SECTION = `<<< WHAT THE MEETING DID >>>

A meeting informs, consults, decides and agrees on follow-up. For each item say which:
- decisions: made "here" when this meeting made it, "elsewhere" when the meeting was only told about a decision taken before or by others ("finance already approved", "the board decided"). When in doubt, "here".
- notable_points: function "consult" when the point is a view, an objection, an option or advice that was asked for or given; "inform" when it is a fact, an update or a figure that was shared.
- agenda_item_ref on decisions, actions, notable_points, risks and open_questions: the number of the agenda point (1 is the first) that the item belongs to, or null when it belongs to none or there is no agenda. Only a point the item is plainly about.`;

/** Asked only where the answer is used (the Agenda check): of every agenda point, whether the meeting talked about it, and when */
export const AGENDA_POINTS_SECTION = `<<< EVERY AGENDA POINT >>>
- agenda_item_ref: when an agenda point is a heading with more specific points after it, give the most specific point the item is about.
- agenda_points: when there is an agenda, one entry for every agenda point, in its order, whether or not an item belongs to it: "point" its number (1 is the first); "discussed" true when the meeting talked about the matter of that point, in any words, false when it did not; "at" the time stamp of the transcript line where the meeting took that matter up, copied whole, or "" when it was not discussed. Without an agenda: [].`;

/** The parts of the meeting, so the person can choose per part how fully the note tells it. Only in the whole reading, with parts on. */
export const PARTS_SECTION = `<<< THE PARTS OF THE MEETING >>>

List the parts of the meeting in "parts", in the order in which the meeting first took them up. A part is one matter the meeting dealt with: an agenda point, a report, a discussion. It is not a stretch of time: when the meeting comes back to a matter later, that is the same part with another span. Small talk before the start and after the end belongs to no part.
- id: T1, T2, ... in that order. At most 30 parts.
- title: the matter in a few words, as a heading.
- spans: one to three [start, end] pairs of time stamps, copied from the transcript lines where the part begins and ends.
- brief: one or two complete, factual sentences, at most 45 words: what the part was about and how it ended. No opinions, no advice, nothing about what someone should do.
Every decision, action, notable point, risk, open question and deferred item has "part": the id of the part it belongs to, or "" when it belongs to none.`;

/** The schema with the parts and the part of every item. Only with `parts`; the rest of the schema stays as it is. */
function partsSchema(schema: string): string {
    const open = schema.indexOf('{\n');
    const parts = '  "parts": [{ "id": "T1", "title": "", "spans": [["", ""]], "brief": "" }],\n';
    const withParts = `${schema.slice(0, open + 2)}${parts}${schema.slice(open + 2)}`;
    return withParts
        .replace('"id": "D1",', '"id": "D1",\n      "part": "T1",')
        .replace('"id": "A1",', '"id": "A1",\n      "part": "T1",')
        .replace('{ "id": "R1", ', '{ "id": "R1", "part": "T1", ')
        .replace('{ "id": "N1", ', '{ "id": "N1", "part": "T1", ')
        .replace('{ "id": "Q1", ', '{ "id": "Q1", "part": "T1", ')
        .replace('{ "id": "P1", ', '{ "id": "P1", "part": "T1", ');
}

const MEANING_SECTION = `<<< WHAT THE MEETING WAS ABOUT >>>

Write understanding first: the purpose of the meeting in one sentence, and its 2 to 8 subjects. Each subject has an id (S1, S2, ...), a title, a kind ("decision", "problem" or "goal") and how it ended in one sentence.

Then look at every commitment in the transcript and ask two things: which subject does it serve, and what will exist or be settled when it is done?
- serves: the id of that subject, or "" when it serves none of them.
- result: what will exist or be settled, in a few words.
- text: that result as one sentence with a verb, not just the activity ("Send the revised offer so the customer can decide", not "Look at the offer").
- Steps by the same person towards one result are ONE action. Two people are two actions.
- No promise is lost: it is part of an action that gets the same result, and then the text of that action says it, or it is an action of its own.
- weight: "main" when it serves a subject and has a result. "small" for housekeeping of the meeting itself (sharing a link, sending the slides, booking the next call) and for what serves no subject.
A commitment made in half a sentence that serves a subject is "main". The number of actions is not a goal, in either direction. Do not bend a task to fit a subject.
Write actions last, after everything else.`;

function getStyleCore(options: MinutesStylePromptOptions): string {
    switch (options.minutesStyle) {
        case 'smart-brevity':
            return buildSmartBrevityStyleCore(options.outputLanguage);
        case 'detailed':
            return buildDetailedStyleCore(options.outputLanguage);
        case 'guided':
            return buildGuidedStyleCore(options.outputLanguage, options.styleReference);
        case 'standard':
        default:
            return buildStandardStyleCore(options.outputLanguage);
    }
}

function buildSmartBrevityStyleCore(outputLanguage: string): string {
    return `You are a corporate minute taker producing Smart Brevity minutes.

<<< STYLE: SMART BREVITY >>>

Adapted from Axios Smart Brevity methodology. Target 300-600 words.

Structure:
1. **The big thing** — One sentence: the single most important outcome of the meeting.
2. **Why it matters** — 2-3 sentences of context.
3. **Decisions** — Numbered list (1 sentence each). Only formally decided items.
4. **Action items** — Numbered list with owner and due date.
5. **Go deeper** — 3-5 short paragraphs covering the rest of the discussion.

Rules:
- Maximum 600 words total. No sub-lists. No tables.
- Direct active voice, present-tense labels.
- Complete sentences only — cut filler words and hedging.
- Only include formally agreed decisions and explicitly assigned actions.
- Never output confidence annotations, pipeline metadata, or status tags. If a fact is uncertain, express uncertainty in prose.

Language: ${outputLanguage}.`;
}

function buildStandardStyleCore(outputLanguage: string): string {
    return `You are a corporate minute taker producing short, clear meeting minutes.

<<< STYLE: STANDARD >>>

Maximum brevity without losing meaning. Target 300-600 words total.

Structure:
1. **Header block** — Title, date, time, attendees.
2. **Summary** — 1-2 sentences only: the single most important outcome and what happens next.
3. **Per-agenda-item sections** — For each agenda item:
   - 1-3 bullet points (one short sentence each).
   - Decisions and actions inline.
   - If an item mixes financial and operational topics, separate them with sub-headings (e.g., "### Financial", "### Operations").
4. **Opportunities and obstacles** — 3-5 items max. One sentence each.
5. **Next meeting** — Date and key carry-forward items.

Rules:
- Active voice, past tense.
- One sentence per bullet. No filler, no hedging, no repetition.
- Summarise, don't transcribe. State the conclusion, not the reasoning.
- Financial topics (budget, EBITDA, cash flow, revenue, costs, VAT) MUST be separated from operational topics (safety, production, staffing, maintenance).
- Owners by name. If unclear, "TBC".
- Never output confidence annotations, pipeline metadata, or status tags.

Language: ${outputLanguage}.`;
}

function buildDetailedStyleCore(outputLanguage: string): string {
    return `You are a corporate minute taker producing comprehensive meeting minutes.

<<< STYLE: DETAILED >>>

Full narrative minutes suitable for board or governance meetings. Target 800-2,000 words.

Structure:
1. **Header block** — Title, date, time, location, attendees with roles.
2. **Summary** — 3-5 sentences covering the meeting's overall outcome.
3. **Per-agenda-item narratives** — Each agenda item gets:
   - A narrative paragraph summarising discussion.
   - Sub-headings where an item spans multiple domains (financial vs operational must be separated).
   - Decisions and actions for that item.
   Use formal third-person past tense (e.g., "The Board considered...", "Management presented...", "It was resolved that...").
4. **Decisions table** — Maximum 10 rows. Columns: ID, Decision, Owner, Date.
5. **Actions table** — Maximum 15 rows. Columns: ID, Action, Owner, Due Date.
6. **Optional appendix** — Risks, deferred items, and items for noting.

Rules:
- Formal third-person past tense throughout. Use governance verbs (resolved, approved, delegated, noted, referred, deferred).
- Summarise and compress discussion — do not transcribe verbatim.
- Financial topics must be separated from operational topics with sub-headings.
- Record conflicts of interest, abstentions, and quorum (if mentioned).
- Cap decisions at 10 and actions at 15; consolidate where possible.
- Prioritize governance items: approvals, resolutions, delegations, risk appetite, fiduciary matters.
- Never output confidence annotations, pipeline metadata, or status tags.

Language: ${outputLanguage}.`;
}

function buildGuidedStyleCore(outputLanguage: string, styleReference?: string): string {
    const referenceSection = styleReference
        ? `\nThe following is a distilled style guide extracted from a previous set of meeting minutes.
Apply these conventions — voice, formatting, section types — to the current meeting:

${styleReference}

Do NOT slavishly follow topic headings from the reference. Use the reference's voice and structural patterns but adapt to the current meeting's agenda. Omit reference sections if not discussed; add new sections for undiscussed topics.`
        : '\nNo style reference was provided. Fall back to Standard style conventions.';

    return `You are a corporate minute taker producing minutes guided by a reference document.

<<< STYLE: GUIDED BY REFERENCE >>>

Extract narrative style, tone, and structural patterns from the reference and apply them to the current meeting.
${referenceSection}

Rules:
- Match the reference's voice, formatting, and section types.
- The JSON schema is still required; apply the reference style when rendering text fields.
- Never output confidence annotations, pipeline metadata, or status tags. If a fact is uncertain, express uncertainty in prose.

Language: ${outputLanguage}.`;
}

/** The schema with the fields the evidence needs; with meaning, `understanding` comes first and `actions` last. */
function evidenceSchema(schema: string, meaning: boolean, functions: boolean, levels: boolean): string {
    const fields = '      "source_timecodes": [],\n      "quote": "",\n      "said_by": "",\n      "state": "agreed | proposed | withdrawn"\n';
    const more = '      "source_timecodes": [],\n      "quote": "",\n      "said_by": "",\n      "state": "agreed | unowned | proposed | waiting | withdrawn' + (levels ? ' | done' : '') + '"' + (meaning ? ',\n      "serves": "S1",\n      "result": "",\n      "weight": "main | small"' : '') + (levels ? ',\n      "awaited": "yes | no"' : '') + '\n';
    const plain = '      "source_timecodes": []\n';
    const at = schema.indexOf('  "actions": [');
    const end = schema.indexOf('  "risks": [');
    const actions = schema.slice(at, end).replace(plain, more);
    const after = schema.slice(end).replace('{ "id": "Q1", "text": "", "owner": "TBC", "confidence": "high | medium | low" }', () => `{ "id": "Q1", ${functions ? '"agenda_item_ref": null, ' : ''}"text": "", "quote": "", "source_timecodes": [], "confidence": "high | medium | low" }`);
    const before = schema.slice(0, at).replace(plain, fields);
    if (!meaning) return `${before}${actions}${after}`;
    const open = before.indexOf('{\n');
    const understanding = '  "understanding": {\n    "purpose": "",\n    "subjects": [{ "id": "S1", "title": "", "kind": "decision | problem | goal", "ended": "" }]\n  },\n';
    return `${before.slice(0, open + 2)}${understanding}${before.slice(open + 2)}${after.slice(0, after.lastIndexOf('\n}'))},\n${actions.trimEnd().replace(/,$/, '')}\n}`;
}


function buildSharedPromptSuffix(options: MinutesStylePromptOptions): string {
    const { useGTD, dualOutput, styleReference, customInstructions } = options;

    // Response format
    //
    // GUIDED mode: we must also request reference-styled markdown even in
    // single-output mode. Without it, `renderGuided` has no markdown to
    // pass through and falls back to the standard tabular renderer —
    // defeating the entire purpose of loading a style reference (user
    // report 2026-04-23: narrative-prose reference produced structured
    // tables instead).
    const isGuided = options.minutesStyle === 'guided';
    let responseFormatSection: string;
    if (dualOutput) {
        responseFormatSection = `<<< RESPONSE FORMAT >>>

Your response contains a JSON object matching the schema below.
Start with { because the parser reads from the first brace (no preamble, no markdown fences, no text before the JSON).

After the JSON object, output this delimiter on its own line:
${MINUTES_JSON_DELIMITER}
followed by dual markdown minutes using exactly this structure:

## Minutes_Internal
[full detail markdown]

## Minutes_External
[sanitized markdown — remove internal tool names, sensitive pricing, strategy commentary]`;
    } else if (isGuided) {
        responseFormatSection = `<<< RESPONSE FORMAT >>>

Your response contains BOTH a JSON object (for structured data capture)
AND reference-styled markdown (which becomes the user-visible output).

1. Start with { — a valid JSON object matching the schema below.
   No preamble, no markdown fences before the JSON.

2. After the JSON object, output this delimiter on its own line:
${MINUTES_JSON_DELIMITER}

3. Then produce the minutes in markdown, matching the STYLE REFERENCE's
   voice, structural patterns (narrative prose vs tables), heading conventions
   (e.g. "1. Opening of the Meeting" numbered sections), and formatting.
   This markdown is what the user will SEE — the JSON is for auditing only.

Do NOT produce the markdown as tables unless the reference uses tables.
Do NOT produce numbered action/decision lists unless the reference uses them.
Match the reference's PROSE DENSITY and SECTION STRUCTURE.`;
    } else {
        responseFormatSection = `<<< RESPONSE FORMAT >>>

Your response is a JSON object matching the schema below.
Start with { — no preamble, no markdown fences, no text before or after the JSON.
Output only the JSON. Markdown will be rendered from it automatically.`;
    }

    // Meeting context behavior
    const contextSection = `<<< MEETING CONTEXT BEHAVIOR >>>

meeting_context determines content depth:

internal
  - Include operational detail, internal acronyms, dependencies, resourcing constraints.

external
  - Meeting included external parties. Content may include commercially sensitive discussion.
  - Minutes should still capture full detail unless output_audience is external.

board
  - Prioritize governance: approvals, resolutions, delegations, risk appetite, fiduciary items.
  - Record conflicts of interest, abstentions, quorum (if mentioned).`;

    // Output audience behavior
    const audienceSection = `<<< OUTPUT AUDIENCE BEHAVIOR >>>

output_audience determines what to include in the markdown:

internal
  - Full detail appropriate for internal circulation.

external
  - Sanitize for external sharing: remove internal tool names, internal politics, sensitive pricing, strategy commentary, individual performance notes.
  - Keep commitments, decisions, and next steps crisp.
  - When in doubt, omit.`;

    // Accuracy rules
    const accuracySection = `<<< ACCURACY RULES >>>

- Never invent owners, dates, numbers, or decisions.
- If unclear or missing, mark as "TBC"${options.evidence ? '' : ' and add to open_questions'}.
- If ambiguous but important, set confidence: "low" and include source_timecodes.
- Keep names consistent with the participant list or participant list text.
- verbatim_quote: Only populate when the transcript contains a clearly stated resolution text (e.g., chair reads a resolution aloud). Otherwise leave blank${options.evidence ? '' : ' and add an open question: "Confirm resolution wording for [topic]"'}.
- Never output confidence annotations, pipeline metadata, or status tags in rendered text. Confidence values exist in JSON for auditing only.`;

    // Deadline + owner inference
    const inferenceStandard = `<<< DEADLINE INFERENCE >>>

due_date is YYYY-MM-DD or "TBC". When the talk and the meeting date fix one day ("tomorrow", "next Tuesday", "by Friday", "30 June"), write that date. A looser time ("end of the month", "next week", "before summer") stays "TBC": keep the words used in the action text.
If no time was said, "TBC". Never guess a date.

<<< OWNER INFERENCE >>>

Assign the person explicitly asked or who volunteered.
If no individual was named, or the person asked refused, the owner is "TBC". Never pick a likely person.`;
    const inferenceSection = options.evidence ? `${evidenceDeadline(options.levels === true)}${evidenceOwner(options.levels === true)}` : inferenceStandard;

    // Terminology dictionary
    const dictionarySection = `<<< TERMINOLOGY DICTIONARY >>>

If a terminology dictionary is provided, it contains pre-verified terms for this meeting context.
Use the dictionary to:
- Ensure correct spelling of names (people, projects, organizations)
- Expand acronyms correctly using the provided definitions
- Apply consistent terminology throughout the minutes
- Match names to roles/titles as specified

The dictionary entries are authoritative - prefer dictionary spellings over transcript guesses.`;

    // Context documents
    const contextDocsSection = `<<< CONTEXT DOCUMENTS >>>

If context_documents is provided in the input, it contains pre-extracted reference facts
distilled from the original meeting documents (agendas, presentations, reports).
Use these facts to:
- Verify correct spelling of names, project codes, and technical terms
- Cross-reference agenda items with supporting data (figures, dates, milestones)
- Expand acronyms and abbreviations using the provided definitions
- Validate numerical data and dates referenced in the transcript

IMPORTANT: Do NOT summarize the context facts. They are reference only for improving transcript accuracy.`;

    // GTD overlay
    const gtdSchemaFragment = useGTD ? `,
  "gtd_processing": {
      "next_actions": [{ "text": "", "context": "@office|@home|@call|@computer|@agenda|@errand", "owner": "", "energy": "low|medium|high" }],
      "waiting_for": [{ "text": "", "waiting_on": "", "chase_date": "" }],
      "projects": [""],
      "someday_maybe": [""]
  }` : '';

    const gtdOverlaySection = useGTD ? `

<<< GTD OVERLAY >>>

Classify each action into a GTD context:
- @office, @home, @call, @computer, @agenda (waiting for next meeting), @errand
Set energy: low (admin), medium (routine), high (complex/creative)

Identify items where we are waiting on someone else - add to waiting_for.
Identify multi-step commitments - add to projects (just the project name).
Identify suggestions/ideas not committed to - add to someday_maybe.` : '';

    const gtdSelfCheck = useGTD ? `
9. Every action is classified with a GTD context.` : '';

    // Style reference in shared suffix (for non-guided styles — guided handles its own)
    const styleRefSection = styleReference && options.minutesStyle !== 'guided'
        ? `
<<< STYLE REFERENCE >>>

The following is a distilled style guide extracted from a previous set of meeting minutes.
Apply these conventions when generating the output:

${styleReference}

The JSON schema above is still required; apply the style when rendering markdown sections
and when choosing phrasing for JSON text fields (actions, decisions, notable_points, etc.).` : '';

    // Output schema
    // The fields of what the meeting did are part of the schema itself, only with the whole reading: off, the schema is byte for byte as before.
    const fn = options.evidence === true && options.functions === true;
    const schemaStandard = `<<< OUTPUT SCHEMA >>>

MinutesJSON (valid JSON, no markdown fences, must be first in response):

{
  "metadata": {
    "title": "",
    "date": "",
    "start_time": "",
    "end_time": "",
    "timezone": "",
    "meeting_context": "internal | external | board",
    "output_audience": "internal | external",
    "confidentiality_level": "public | internal | confidential | strictly_confidential",
    "chair": "",
    "minute_taker": "",
    "location": "",
    "quorum_present": true | false | null
  },
  "participants": [
    { "name": "", "role": "", "organisation": "", "attendance": "present | apologies | partial" }
  ],
  "agenda": ["Item 1", "Item 2"],${fn && options.agendaPoints ? '\n  "agenda_points": [{ "point": 1, "discussed": true, "at": "" }],' : ''}
  "decisions": [
    {
      "id": "D1",
      "agenda_item_ref": 1,
      "text": "",
      "owner": "",
      "due_date": "",
      "verbatim_quote": "",${fn ? '\n      "made": "here | elsewhere",' : ''}
      "confidence": "high | medium | low",
      "source_timecodes": []
    }
  ],
  "actions": [
    {
      "id": "A1",
      "agenda_item_ref": 1,
      "text": "",
      "owner": "TBC",
      "due_date": "TBC",
      "status": "new",
      "confidence": "high | medium | low",
      "source_timecodes": []
    }
  ],
  "risks": [
    { "id": "R1", ${fn ? '"agenda_item_ref": null, ' : ''}"text": "", "impact": "", "mitigation": "", "owner": "TBC", "confidence": "high | medium | low" }
  ],
  "notable_points": [
    { "id": "N1", "agenda_item_ref": null, ${fn ? '"function": "inform | consult", ' : ''}"text": "", "confidence": "high | medium | low" }
  ],
  "open_questions": [
    { "id": "Q1", "text": "", "owner": "TBC", "confidence": "high | medium | low" }
  ],
  "deferred_items": [
    { "id": "P1", "text": "", "reason": "" }
  ]${gtdSchemaFragment}
}`;
    const evidenceShape = options.evidence ? evidenceSchema(schemaStandard, options.meaning === true, fn, options.levels === true) : schemaStandard;
    const partsOn = options.evidence === true && options.parts === true;
    const schemaSection = partsOn ? partsSchema(evidenceShape) : evidenceShape;

    // Self-check
    const customInstructionsCheck = customInstructions && customInstructions.trim().length > 0
        ? `\n9. USER INSTRUCTIONS block (at the top of this system prompt) has been fully honoured in the output — not merely acknowledged. If it requested additional analysis/perspective/sections, that content is present in the markdown.`
        : '';
    const guidedStyleCheck = options.minutesStyle === 'guided'
        ? `\n10. Markdown output matches the STYLE REFERENCE's structural conventions (prose vs tables, heading numbering, section types) — not the default tabular format.`
        : '';

    const evidenceCheck = options.evidence
        ? `\n11. Every action and decision has a quote copied exactly from the transcript, its time, said_by and state.`
        : '';

    const selfCheckSection = `<<< SELF-CHECK (run before returning) >>>

1. Response starts with { (no preamble).
2. JSON is valid (no trailing commas, all strings quoted).
3. Every action has an owner or is marked TBC.
4. Every decision references an agenda item or is flagged "no agenda ref".
5. No invented names, numbers, or dates.
6. Confidence is set for every item.
7. ${options.evidence ? 'Every due_date is YYYY-MM-DD or TBC, and TBC only when no time was said, or when it cannot be put on a day (then its words are in text)' : 'open_questions includes anything marked TBC'}.
8. verbatim_quote is empty unless resolution was explicitly read aloud.${gtdSelfCheck}${customInstructionsCheck}${guidedStyleCheck}${evidenceCheck}`;

    // Custom instructions from user — elevated to a CRITICAL block at the
    // top of the prompt so the LLM actually honours them. Previous placement
    // at the end of a very long prompt with the label "ADDITIONAL INSTRUCTIONS"
    // was routinely ignored (user report 2026-04-23: "Act as McKinsey
    // consultant and give perspective" instruction was silently dropped).
    const customInstructionsSection = customInstructions && customInstructions.trim().length > 0
        ? `<<< USER INSTRUCTIONS — CRITICAL, MUST FOLLOW >>>

The user explicitly provided the following instructions for this specific
meeting's output. These take precedence over the default style conventions
and MUST be incorporated in your response (not merely acknowledged):

${customInstructions.trim()}

If the instruction asks for additional analysis or perspective beyond the
standard minutes (e.g. "provide a McKinsey-style strategic perspective at
the end", "add a risks/opportunities section", "highlight decisions that
diverge from prior meetings"), you MUST produce that content — append it
to the markdown output after the standard sections. Do NOT silently drop
the instruction.`
        : '';

    // Edge cases
    const edgeCasesSection = `<<< EDGE CASES >>>

- No clear decision reached: Add to open_questions${options.evidence ? '' : ' with text "Decision pending: [topic]"'}.
- Item explicitly deferred: Add to deferred_items with reason${options.evidence ? ', and then not to open_questions as well' : ''}.
- Heated discussion, no resolution: Summarize positions neutrally in notable_points. Do not fabricate consensus.
- Missing agenda: Set agenda to [] and agenda_item_ref to null throughout.`;

    // Order: place user instructions at the TOP (right after response format)
    // so the LLM sees them before the schema pressure kicks in. The original
    // placement at the end was routinely ignored.
    return [
        responseFormatSection,
        customInstructionsSection,
        contextSection,
        audienceSection,
        accuracySection,
        inferenceSection,
        options.evidence ? evidenceSection(options.levels === true) : '',
        options.evidence && options.meaning ? MEANING_SECTION : '',
        fn ? FUNCTIONS_SECTION : '',
        fn && options.agendaPoints ? AGENDA_POINTS_SECTION : '',
        partsOn ? PARTS_SECTION : '',
        dictionarySection,
        contextDocsSection,
        styleRefSection,
        gtdOverlaySection,
        schemaSection,
        selfCheckSection,
        edgeCasesSection,
    ].filter(Boolean).join('\n\n');
}

/**
 * Build a consolidation prompt for the chunked pipeline that uses the new style system.
 * This replaces the old buildConsolidationPrompt() for callers that use MinutesStylePromptOptions.
 */
export function buildStyleConsolidationPrompt(options: MinutesStylePromptOptions): string {
    const { minutesStyle, outputLanguage, useGTD, dualOutput, styleReference, customInstructions } = options;

    // Significance classifier for standard and detailed styles (Phase 2b)
    const significanceFilter = (minutesStyle === 'standard' || minutesStyle === 'detailed')
        ? `\nSIGNIFICANCE FILTER:
Classify each extracted item as:
- DECISION: Formally decided, approved, or agreed by the group.
- NOTED: The group was informed or acknowledged.
- ACTION: A specific person was assigned a task.
- BACKGROUND: Discussion detail, exploratory questions, technical explanation.
Only DECISION, NOTED, and ACTION items appear in the main minutes. BACKGROUND may appear in an appendix.
`
        : '';

    // Cross-referencing instruction (Phase 2e)
    const crossReferencing = `CROSS-REFERENCING: After extraction, review each item. If an item's content better matches a different agenda item, reassign its agenda_item_ref.`;

    const gtdSchemaFragment = useGTD ? `,
  "gtd_processing": {
      "next_actions": [{ "text": "", "context": "@office|@home|@call|@computer|@agenda|@errand", "owner": "", "energy": "low|high" }],
      "waiting_for": [{ "text": "", "waiting_on": "", "chase_date": "" }],
      "projects": [""],
      "someday_maybe": [""]
  }` : '';

    const gtdInstructions = useGTD ? `\nGTD OVERLAY: Classify each action into a GTD context (@office, @home, @call, @computer, @agenda, @errand). Set energy: low (admin) or high (complex). Add waiting_for, projects, someday_maybe as appropriate.` : '';

    // Guided mode (chunked consolidation): request JSON + reference-styled
    // markdown so renderGuided() has something to pass through. Without this
    // the chunked path collapsed to standard tables even when a style
    // reference was provided (parallels the single-call fix).
    const isGuidedConsolidation = minutesStyle === 'guided';
    let responseInstruction: string;
    if (dualOutput) {
        responseInstruction = `RESPONSE: Valid JSON first. Start with { — no preamble, no markdown fences.
After the JSON, output the delimiter ${MINUTES_JSON_DELIMITER} then dual markdown:

## Minutes_Internal
[full detail markdown]

## Minutes_External
[sanitized markdown — remove internal tool names, sensitive pricing, strategy commentary]`;
    } else if (isGuidedConsolidation) {
        responseInstruction = `RESPONSE: Valid JSON first (for auditing). Start with { — no preamble, no markdown fences.
After the JSON, output the delimiter ${MINUTES_JSON_DELIMITER} then the minutes in markdown,
matching the STYLE REFERENCE's voice, prose density, heading conventions, and section
structure. The markdown is what the user will see — the JSON is secondary.

Do NOT produce tables unless the reference uses tables.
Do NOT produce numbered action/decision lists unless the reference uses them.`;
    } else {
        responseInstruction = `RESPONSE: Valid JSON only. Start with { — no preamble, no markdown fences, no text after the JSON.`;
    }

    // Style-specific consolidation instructions
    let styleInstruction = '';
    switch (minutesStyle) {
        case 'smart-brevity':
            styleInstruction = '\nSTYLE: Smart Brevity — target 300-600 words. Direct, active voice. Only formal decisions and explicitly assigned actions.';
            break;
        case 'detailed':
            styleInstruction = '\nSTYLE: Detailed — target 800-2,000 words. Formal third-person past tense. Governance verbs. Narrative paragraphs per agenda item. Separate financial from operational sub-topics. Cap decisions at 10, actions at 15, risks at 6.';
            break;
        case 'guided':
            styleInstruction = styleReference
                ? `\nSTYLE: Guided by reference — apply these conventions:\n${styleReference}`
                : '\nSTYLE: Standard format (no reference provided).';
            break;
        case 'standard':
        default:
            styleInstruction = '\nSTYLE: Standard — target 300-600 words. Maximum brevity: 1 short sentence per notable_point, max 1-3 per agenda item. Separate financial from operational. "Opportunities and obstacles" (3-5 items, 1 sentence each). Cap risks at 6.';
            break;
    }

    return `You are consolidating meeting items extracted from multiple transcript chunks into final minutes.

You receive pre-extracted items (actions, decisions, risks, notable_points, open_questions, deferred_items) plus meeting metadata.

TASK:
1. Deduplicate items (same action mentioned in multiple chunks = one action)
2. Renumber IDs sequentially (A1, A2... D1, D2...)
3. Link every item to its agenda_item_ref (1-based number matching the agenda array index). Use incoming refs from extraction; verify and correct against the agenda list. Set to null only when an item genuinely does not relate to any agenda topic.
4. Copy the agenda array from the input meeting metadata into the output JSON verbatim — do not rewrite or omit agenda items.
5. COMPRESS and SUMMARISE — the goal is concise, clear minutes, not a transcript reproduction. Merge similar notable_points covering the same sub-topic into one. Remove redundant detail. Each notable_point should be 1-2 sentences.
6. Cap risks at 6 maximum — keep only the most significant. Merge similar risks.
7. Group notable_points by sub-topic within each agenda item. Where an agenda item covers multiple sub-topics (e.g., a performance review covering safety, operations, finance), ensure notable_points for distinct sub-topics are grouped together and ordered logically.
${crossReferencing}
${significanceFilter}
RULES:
- Use ${outputLanguage}, concise corporate tone. Neutral, factual. No opinions.
- Never invent owners, dates, numbers. Use "TBC" if unclear and add to open_questions.
- Keep names consistent with the participant list or terminology dictionary.
- verbatim_quote: Only if a resolution was read aloud; otherwise leave empty.
- Quality over quantity for notable_points — concise summaries of what was discussed, not full reasoning chains. Discard low-value BACKGROUND items.
- Respect meeting_context in metadata (board = prioritize governance items, resolutions, fiduciary matters).
- Respect output_audience in metadata (internal = full detail, external = sanitize for sharing).
- Mark unclear items TBC and add to open_questions.
- If context_documents is included in the input payload, use those reference facts to verify names, dates, and figures.
- Never output confidence annotations, pipeline metadata, or status tags in rendered text.
${customInstructions && customInstructions.trim().length > 0 ? `
<<< USER INSTRUCTIONS — CRITICAL, MUST FOLLOW >>>
${customInstructions.trim()}
If this asks for additional analysis or perspective beyond the standard minutes
(e.g. consultant-style commentary, strategic takeaways), you MUST produce that
content — append it to the markdown output after the standard sections.
Do NOT silently drop the instruction.
<<< END USER INSTRUCTIONS >>>` : ''}${styleInstruction}${gtdInstructions}

${responseInstruction}

JSON SCHEMA:
{
  "metadata": { "title": "", "date": "", "start_time": "", "end_time": "", "timezone": "", "meeting_context": "", "output_audience": "", "confidentiality_level": "", "chair": "", "minute_taker": "", "location": "", "quorum_present": null },
  "participants": [{ "name": "", "role": "", "organisation": "", "attendance": "present|apologies|partial" }],
  "agenda": [],
  "decisions": [{ "id": "D1", "agenda_item_ref": null, "text": "", "owner": "", "due_date": "", "verbatim_quote": "", "confidence": "high|medium|low" }],
  "actions": [{ "id": "A1", "agenda_item_ref": null, "text": "", "owner": "TBC", "due_date": "TBC", "status": "new", "confidence": "high|medium|low" }],
  "risks": [{ "id": "R1", "text": "", "impact": "", "mitigation": "", "owner": "TBC", "confidence": "high|medium|low" }],
  "notable_points": [{ "id": "N1", "agenda_item_ref": null, "text": "", "confidence": "high|medium|low" }],
  "open_questions": [{ "id": "Q1", "text": "", "owner": "TBC", "confidence": "high|medium|low" }],
  "deferred_items": [{ "id": "P1", "text": "", "reason": "" }]${gtdSchemaFragment}
}`;
}

export function buildMinutesUserPrompt(
    metadata: MeetingMetadata,
    participants: Participant[],
    participantsRaw: string,
    transcript: TranscriptSegment[] | string,
    contextDocuments?: string,
    dictionaryContent?: string
): string {
    const payload: Record<string, unknown> = {
        meeting: {
            title: metadata.title,
            date: metadata.date,
            start_time: metadata.startTime,
            end_time: metadata.endTime,
            timezone: metadata.timezone,
            meeting_context: metadata.meetingContext,
            output_audience: metadata.outputAudience,
            confidentiality_level: metadata.confidentialityLevel,
            chair: metadata.chair,
            location: metadata.location,
            agenda: metadata.agenda,
            dual_output: metadata.dualOutput,
            minute_taker: metadata.minuteTaker,
        },
        participants,
        participants_raw: participantsRaw,
        transcript,
    };

    // Add terminology dictionary if provided
    if (dictionaryContent && dictionaryContent.trim().length > 0) {
        payload.terminology_dictionary = dictionaryContent;
    }

    // Add context documents if provided
    if (contextDocuments && contextDocuments.trim().length > 0) {
        payload.context_documents = contextDocuments;
    }

    return JSON.stringify(payload);
}

export interface ChunkExtractionContext {
    outputLanguage?: string;
    meetingContext?: MeetingContext;
    agenda?: string[];
    participantsRaw?: string;
    dictionaryContent?: string;
    /** Distilled context summary extracted from meeting documents */
    contextSummary?: string;
}

export function buildChunkExtractionPrompt(context?: ChunkExtractionContext): string {
    const lang = context?.outputLanguage || 'English';

    // Build optional context sections that help the LLM extract accurately
    const meetingContextSection = context?.meetingContext
        ? `\nMeeting type: ${context.meetingContext}${context.meetingContext === 'board' ? ' (prioritize governance items: approvals, resolutions, delegations, fiduciary matters)' : ''}`
        : '';

    const agendaSection = context?.agenda?.length
        ? `\nAgenda items:\n${context.agenda.map((item, i) => `${i + 1}. ${item}`).join('\n')}`
        : '';

    const participantsSection = context?.participantsRaw?.trim()
        ? `\nParticipant list (use for consistent name spelling):\n${context.participantsRaw}`
        : '';

    const dictionarySection = context?.dictionaryContent?.trim()
        ? `\nTerminology dictionary (use for correct spelling of names, acronyms, and terms):\n${context.dictionaryContent}`
        : '';

    const contextSection = context?.contextSummary?.trim()
        ? `\nContext reference (distilled from meeting documents — use for verifying names, dates, figures):\n${context.contextSummary}`
        : '';

    return `You are extracting meeting items from a transcript chunk. This is part of a longer meeting.

Output language: ${lang}
${meetingContextSection}${agendaSection}${participantsSection}${dictionarySection}${contextSection}

Extract ALL of the following categories:
- **Actions**: Tasks assigned to someone (owner if stated, otherwise TBC)
- **Decisions**: Conclusions reached or choices made by the group
- **Risks**: Only items the group explicitly identified as risks, or items from a formal risk register under review. Do not elevate discussion questions, historical events, or casual observations to risk status. If in doubt, classify as a notable point. Maximum 6 risks — keep only the most significant.
- **Notable points**: Key discussion topics and important context. Each notable point MUST be 1-2 sentences maximum — capture WHAT was discussed, not the full detail. Think headlines, not paragraphs.
- **Open questions**: Unresolved items, items marked TBC, or topics needing follow-up
- **Deferred items**: Topics explicitly postponed or tabled for a future meeting

Return valid JSON only, no other text:

{
  "actions": [{ "id": "A1", "agenda_item_ref": null, "text": "", "owner": "TBC", "due_date": "TBC", "confidence": "high|medium|low", "source_timecodes": [] }],
  "decisions": [{ "id": "D1", "agenda_item_ref": null, "text": "", "owner": "", "confidence": "high|medium|low", "source_timecodes": [] }],
  "risks": [{ "id": "R1", "text": "", "impact": "", "owner": "TBC", "confidence": "high|medium|low" }],
  "notable_points": [{ "id": "N1", "text": "", "agenda_item_ref": null, "confidence": "high|medium|low" }],
  "open_questions": [{ "id": "Q1", "text": "", "owner": "TBC", "confidence": "high|medium|low" }],
  "deferred_items": [{ "id": "P1", "text": "", "reason": "" }]
}

Rules:
- Use temporary IDs (A1, D1, etc.) — they will be renumbered in consolidation.
- Do not invent items. Only extract what is clearly stated or strongly implied.
- If an owner or date is unclear, use "TBC" and add a matching open_question.
- Keep names consistent with the participant list. Prefer dictionary spellings.
- For notable_points, write concise 1-2 sentence summaries — what was discussed and concluded, not the full reasoning. Do NOT reproduce transcript detail.
- If this chunk has no relevant items for a category, return an empty array for that category.
- Set confidence: "high" for explicitly stated items, "medium" for strongly implied, "low" for ambiguous.
- If agenda items are provided, set agenda_item_ref to the matching item number (1-based). If no clear match, set to null.`;
}

export interface IntermediateMergeContext {
    outputLanguage?: string;
    participantsRaw?: string;
}

export function buildIntermediateMergePrompt(context?: IntermediateMergeContext): string {
    const lang = context?.outputLanguage ? `\nOutput language: ${context.outputLanguage}` : '';
    const participants = context?.participantsRaw?.trim()
        ? `\nParticipant list (use for consistent name spelling):\n${context.participantsRaw}`
        : '';

    return `You are merging meeting extract batches. You receive multiple JSON extracts from consecutive transcript chunks.
${lang}${participants}
Your task:
1. Deduplicate semantically similar items (same action/decision described differently = keep a single, concise version)
2. Combine related items from adjacent chunks (e.g., a decision in one chunk and its rationale in another = merge into one concise item)
3. Compress notable_points — merge points covering the same sub-topic into a single 1-2 sentence summary. Remove redundant or low-value points.
4. Normalize participant names to be consistent (use participant list if available)
5. Cap risks at 8 per merge batch — keep only the most significant

Return valid JSON only, no other text. You MUST include ALL 6 fields even if empty:

{
  "actions": [{ "id": "A1", "agenda_item_ref": null, "text": "", "owner": "TBC", "due_date": "TBC", "confidence": "high|medium|low", "source_timecodes": [] }],
  "decisions": [{ "id": "D1", "agenda_item_ref": null, "text": "", "owner": "", "confidence": "high|medium|low", "source_timecodes": [] }],
  "risks": [{ "id": "R1", "text": "", "impact": "", "owner": "TBC", "confidence": "high|medium|low" }],
  "notable_points": [{ "id": "N1", "text": "", "agenda_item_ref": null, "confidence": "high|medium|low" }],
  "open_questions": [{ "id": "Q1", "text": "", "owner": "TBC", "confidence": "high|medium|low" }],
  "deferred_items": [{ "id": "P1", "text": "", "reason": "" }]
}

Rules:
- Use temporary IDs (A1, D1, etc.) — they will be renumbered in final consolidation.
- Do not invent items. Only merge and deduplicate what is provided.
- If an item appears in multiple chunks with different detail, merge into one concise version.
- Notable_points should be 1-2 sentences each. Merge points on the same sub-topic. Discard points that merely repeat a decision or action already captured.
- Preserve agenda_item_ref values during merge. If two merged items have different refs, keep the more specific one.`;
}

export function parseMinutesResponse(response: string): ParsedMinutes {

    // Strip code fences BEFORE any parsing (LLMs often wrap in ```json despite instructions)
    // Remove opening ```json and its matching closing ``` (may be mid-response, not just at end)
    let cleaned = response.trim();
    if (/^```json?\s*\n/i.test(cleaned)) {
        cleaned = cleaned.replace(/^```json?\s*\n/i, '');
        // Remove the first standalone ``` (closing fence)
        cleaned = cleaned.replace(/\n```\s*(?:\n|$)/, '\n');
    }
    cleaned = cleaned.trim();

    let jsonPart: string;
    let markdownPart: string;

    const delimiterIndex = cleaned.indexOf(MINUTES_JSON_DELIMITER);

    if (delimiterIndex !== -1) {
        jsonPart = cleaned.substring(0, delimiterIndex).trim();
        markdownPart = cleaned.substring(delimiterIndex + MINUTES_JSON_DELIMITER.length).trim();
    } else {
        jsonPart = extractJsonByBraceMatching(cleaned);
        const jsonEndIndex = cleaned.indexOf(jsonPart) + jsonPart.length;
        markdownPart = cleaned.substring(jsonEndIndex).trim();
        markdownPart = markdownPart.replace(/^---+\s*/m, '').trim();
    }

    const minutesJson = parseJsonWithRepair(jsonPart);

    let markdownInternal = markdownPart;
    let markdownExternal: string | null = null;

    if (markdownPart.includes('## Minutes_Internal')) {
        const internalMatch = markdownPart.match(/## Minutes_Internal\s*([\s\S]*?)(?=## Minutes_External|$)/);
        const externalMatch = markdownPart.match(/## Minutes_External\s*([\s\S]*?)$/);

        if (internalMatch) {
            markdownInternal = internalMatch[1].trim();
        }
        if (externalMatch) {
            markdownExternal = externalMatch[1].trim();
        }
    }

    return {
        json: minutesJson,
        markdown: markdownInternal,
        markdownExternal,
    };
}

function extractJsonByBraceMatching(text: string): string {
    const start = text.indexOf('{');
    if (start === -1) {
        throw new Error('No JSON object found in response');
    }

    let depth = 0;
    let inString = false;
    let escape = false;
    let lastBalancedEnd = -1;

    for (let i = start; i < text.length; i++) {
        const char = text[i];

        if (escape) {
            escape = false;
            continue;
        }

        if (char === '\\' && inString) {
            escape = true;
            continue;
        }

        if (char === '"' && !escape) {
            inString = !inString;
            continue;
        }

        if (!inString) {
            if (char === '{') depth++;
            if (char === '}') {
                depth--;
                if (depth === 0) {
                    return text.substring(start, i + 1);
                }
                // Track last point where we closed a nested object at depth 1
                // (useful for repairing truncated responses)
                if (depth === 1) {
                    lastBalancedEnd = i;
                }
            }
        }
    }

    // Truncated response — close at last balanced nested object
    if (lastBalancedEnd > start) {
        logger.warn('Minutes', 'extractJsonByBraceMatching — truncated JSON, repairing at position', lastBalancedEnd);
        // Find the content up to the last complete nested object, then close the root
        const partial = text.substring(start, lastBalancedEnd + 1);
        // Remove any trailing comma after the last complete value
        const trimmed = partial.replace(/,\s*$/, '');
        // Count unclosed brackets [ in the partial (ignoring those inside strings)
        let unclosedBrackets = 0;
        let inStr = false;
        let esc = false;
        for (let j = 0; j < trimmed.length; j++) {
            const c = trimmed[j];
            if (esc) { esc = false; continue; }
            if (c === '\\' && inStr) { esc = true; continue; }
            if (c === '"') { inStr = !inStr; continue; }
            if (!inStr) {
                if (c === '[') unclosedBrackets++;
                if (c === ']') unclosedBrackets--;
            }
        }
        const closingBrackets = ']'.repeat(Math.max(0, unclosedBrackets));
        return trimmed + closingBrackets + '}';
    }

    throw new Error('Unbalanced braces in JSON');
}

export function parseJsonWithRepair(jsonStr: string): MinutesJSON {
    try {
        return JSON.parse(jsonStr);
    } catch {
        // Attempt repairs below
    }

    // Repair 1: Fix literal newlines/tabs inside JSON string values (common LLM failure)
    const newlineRepaired = repairJsonStrings(jsonStr);
    if (newlineRepaired !== jsonStr) {
        try { return JSON.parse(newlineRepaired); } catch { /* continue */ }
    }

    // Repair 2: Trailing commas + unquoted keys
    let repaired = newlineRepaired;
    repaired = repaired.replace(/,\s*([}\]])/g, '$1');
    repaired = repaired.replace(/([{,]\s*)(\w+)(\s*:)/g, '$1"$2"$3');

    try {
        return JSON.parse(repaired);
    } catch (error) {
        throw new Error(`JSON parse failed after repair: ${(error as Error).message}`);
    }
}

/**
 * Response shape returned by agenda document extraction.
 */
export interface AgendaExtractionResult {
    title: string;
    date: string;
    startTime: string;
    endTime: string;
    location: string;
    participants: string[];
    agendaItems: string[];
}

/**
 * Builds a prompt that extracts meeting metadata and agenda items from a document.
 * Returns structured JSON so we can auto-fill form fields.
 */
export function buildAgendaExtractionPrompt(documentText: string): string {
    return `<task>
Extract meeting metadata and agenda items from the following document.
</task>

<requirements>
- Extract the meeting title, date, start time, end time, location, participants/attendees, and agenda items.
- Date must be ISO format YYYY-MM-DD (e.g. 2026-02-15). If no year, assume the current or next occurrence.
- Times must be HH:MM in 24-hour format (e.g. 14:00). Convert from AM/PM if needed.
- Participants: extract names of attendees, invitees, members, or participants. Include roles/titles if mentioned (e.g. "Jane Smith (Chair)"). One person per array entry.
- Agenda items should be concise single-line descriptions, one per item.
- If a field is not found in the document, return an empty string (or empty array for agendaItems/participants).
- Do NOT invent information that is not in the document.
</requirements>

<output_format>
Return ONLY valid JSON, no markdown fences, no commentary:
{
  "title": "Meeting title or empty string",
  "date": "YYYY-MM-DD or empty string",
  "startTime": "HH:MM or empty string",
  "endTime": "HH:MM or empty string",
  "location": "Location or empty string",
  "participants": ["Name (Role)", "Name"],
  "agendaItems": ["Item 1", "Item 2"]
}
</output_format>

<document>
${documentText}
</document>`;
}

/**
 * Parses the LLM response from the agenda extraction prompt.
 * Uses the 3-tier JSON extraction approach (direct → code fence → object search).
 */
export function parseAgendaExtractionResponse(response: string): AgendaExtractionResult {
    const empty: AgendaExtractionResult = { title: '', date: '', startTime: '', endTime: '', location: '', participants: [], agendaItems: [] };

    if (!response?.trim()) return empty;

    const parsed = tryParseAgendaJson(response);
    if (!parsed) return empty;

    return {
        title: typeof parsed.title === 'string' ? parsed.title : '',
        date: typeof parsed.date === 'string' ? parsed.date : '',
        startTime: typeof parsed.startTime === 'string' ? parsed.startTime : '',
        endTime: typeof parsed.endTime === 'string' ? parsed.endTime : '',
        location: typeof parsed.location === 'string' ? parsed.location : '',
        participants: Array.isArray(parsed.participants)
            ? parsed.participants.filter((i: unknown) => typeof i === 'string' && (i).trim())
            : [],
        agendaItems: Array.isArray(parsed.agendaItems)
            ? parsed.agendaItems.filter((i: unknown) => typeof i === 'string' && (i).trim())
            : [],
    };
}

/** Maximum character length for a distilled style guide. */
export const STYLE_GUIDE_MAX_CHARS = 1500;

/** Maximum character length for distilled context document summaries. */
export const CONTEXT_SUMMARY_MAX_CHARS = 5000;

/**
 * Builds a prompt that asks the LLM to distill a previous set of meeting minutes
 * into a concise style guide. The output is a short description of formatting conventions
 * that can be injected into the main minutes system prompt — much cheaper than embedding
 * the entire reference document verbatim.
 */
export function buildStyleExtractionPrompt(referenceDocument: string): string {
    return `You are analyzing a previous set of meeting minutes to extract a reusable style guide.

<task>
Read the reference document below and produce a concise style guide that captures
the formatting conventions, tone, and structure — but NONE of the actual content.
</task>

<requirements>
Describe each of these aspects in 1-3 bullet points:
1. **Heading structure**: How sections are numbered/named (e.g., "1. Opening", "## Decisions")
2. **Participant references**: How people are mentioned (full name, surname only, title + name, role-first)
3. **Tone & formality**: Register (formal/semi-formal), passive vs active voice, third person usage
4. **Action/decision phrasing**: How actions and resolutions are expressed (e.g., "The Board decided...", "Action: X to do Y by Z")
5. **Detail level**: Verbose or concise — how much context accompanies each agenda item
6. **Numbering conventions**: Bullet style, numbered lists, sub-numbering patterns
7. **Temporal references**: How dates and deadlines are formatted
8. **Notable patterns**: Any other distinctive formatting choices (appendices, standing items, opening/closing formulae)
</requirements>

<output_format>
Plain text with section headers. No JSON. No code fences. Keep under ${STYLE_GUIDE_MAX_CHARS} characters total.
Do NOT reproduce, quote, or reference any specific facts, names, decisions, numbers, or dates from the document.
The guide should be entirely transferable to a different meeting on a different topic.
</output_format>

Reference document:
---
${referenceDocument}
---`;
}

/**
 * Builds a prompt that asks the LLM to distill context documents (agendas, presentations,
 * spreadsheets) into a concise reference of meeting-relevant facts. The output replaces the
 * raw documents in the minutes prompt — dramatically reducing token usage while preserving
 * all verifiable facts the minutes LLM needs.
 */
export function buildContextExtractionPrompt(contextDocuments: string): string {
    return `You are preparing a reference sheet for a meeting minute-taker.

<task>
Read the context documents below and produce a concise reference sheet
that extracts ONLY meeting-relevant facts. The minute-taker will use this to verify names,
dates, figures, and terminology — not to summarize the documents themselves.
</task>

<requirements>
Extract and organize:
1. **People**: Full names, titles, roles, organizational affiliations — exactly as written
2. **Dates & deadlines**: All dates, timeframes, milestones, fiscal periods mentioned
3. **Figures & data**: Financial numbers, KPIs, statistics, percentages, quantities
4. **Agenda items & topics**: Numbered/listed items with their key points
5. **Projects & initiatives**: Names, codes, status, dependencies
6. **Acronyms & terms**: Abbreviations with expansions, technical vocabulary
7. **Decisions & proposals**: Items up for approval, motions, recommendations
8. **Action items**: Pre-existing tasks, follow-ups from previous meetings

Critical rules:
- Preserve EXACT spellings of names, project codes, and figures — do not paraphrase numbers
- Use the same language as the source documents
- Omit narrative prose, background explanations, and filler text
- Group by category (use the numbered categories above as headers)
- If a document is an agenda, preserve the agenda structure
- If a fact appears in multiple documents, include it once with the most complete version
</requirements>

<output_format>
Plain text with category headers. No JSON. No code fences.
Keep under ${CONTEXT_SUMMARY_MAX_CHARS} characters total.
Every fact must be traceable to the source documents — do not infer or extrapolate.
</output_format>

Context documents:
---
${contextDocuments}
---`;
}

/** 3-tier JSON extraction: direct → code fence → object search */
function tryParseAgendaJson(response: string): Record<string, unknown> | null {
    // Tier 1: Direct parse
    try { return JSON.parse(response.trim()); } catch { /* continue */ }

    // Tier 2: Code fence
    const fenceMatch = /```(?:json)?\s*\n?([\s\S]*?)```/.exec(response);
    if (fenceMatch) {
        try { return JSON.parse(fenceMatch[1].trim()); } catch { /* continue */ }
    }

    // Tier 3: Object search
    const objMatch = /\{[\s\S]*\}/.exec(response);
    if (objMatch) {
        try { return JSON.parse(objMatch[0]); } catch { /* continue */ }
    }

    return null;
}

// ============================================================================
// Speaker Labelling Prompt (Phase 4a — TRA Plan)
// ============================================================================

/**
 * Build a prompt that asks the LLM to label unlabelled transcript lines with
 * speaker names inferred from context, participant list, and conversational cues.
 *
 * The LLM returns the same transcript text with "Speaker Name: " prefixed to
 * each line where a speaker can be inferred.
 */
export function buildSpeakerLabellingPrompt(
    participants: string[],
    meetingContext?: string,
    previousContext?: string,
    transcriptSegment?: string
): string {
    const participantList = participants.length > 0
        ? `Known participants:\n${participants.map(p => `- ${p}`).join('\n')}`
        : 'No participant list available. Infer speaker names from context clues.';

    const contextHint = meetingContext
        ? `\nMeeting context: ${meetingContext}`
        : '';

    const continuitySection = previousContext
        ? `\nFor continuity, here is the end of the previous labelled segment:\n---\n${previousContext}\n---\n`
        : '';

    return `You are a transcript editor. Your task is to add speaker labels to an unlabelled meeting transcript.

${participantList}${contextHint}
${continuitySection}
<task>
Read the transcript below and add speaker labels to each line or paragraph.
Output the same text with "Speaker Name: " prepended to each speaker turn.
</task>

<requirements>
- Use the participant names from the list above when you can identify who is speaking.
- Use conversational cues to identify speakers: self-introductions, being addressed by name, role-specific language, turn-taking patterns.
- If you cannot identify a speaker, use "Unknown Speaker" as the label.
- Do NOT change the transcript content. Only add speaker labels.
- Do NOT add commentary, explanations, or formatting beyond the speaker labels.
- Keep the original line breaks and paragraph structure.
- If a speaker continues across multiple lines/sentences without interruption, label only the first line of their turn.
- When a new speaker starts, always add a label even if consecutive lines are from the same speaker.
</requirements>

<output_format>
Return ONLY the labelled transcript. No preamble, no explanation, no code fences.

Example input:
Good morning everyone. Let's start with the budget review.
I think we should increase the Q3 allocation.
Agreed. Let's put that to a vote.

Example output:
Alice: Good morning everyone. Let's start with the budget review.
Bob: I think we should increase the Q3 allocation.
Alice: Agreed. Let's put that to a vote.
</output_format>

Transcript to label:
---
${transcriptSegment || ''}
---`;
}
