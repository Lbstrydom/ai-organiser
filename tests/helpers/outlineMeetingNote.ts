/** An invented meeting note in today's layout and in the coming one: six topics, figures in one of them only, and a list of nine whose last item matters most. */
export const LAST_ACTION = 'Tell the harbour office that the winter ferry stops';

const ACTIONS: ReadonlyArray<readonly [string, string, string]> = [
    ['Mira Holt', 'Draft the new volunteer rota and share it with the three crews', '2027-02-01'],
    ['Mira Holt', 'Ask the crews which evenings they cannot cover', ''],
    ['Tomas Reed', 'Collect two quotes for the workshop roof', '2027-01-22'],
    ['Tomas Reed', 'Check whether the insurance covers storm damage to the shed', ''],
    ['Tomas Reed', 'Move the paint and solvents out of the workshop before the roofers come', ''],
    ['Ines Vale', 'Write to the school about the joint open day', '2027-01-15'],
    ['Ines Vale', 'Book the hall for the open day', ''],
    ['Ines Vale', 'Update the website text about guided tours', ''],
    ['Unassigned', LAST_ACTION, '2027-01-10'],
];

const TOPICS: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['Ticket sales', ['Ticket income reached 48,200 against a plan of 52,000', 'Group bookings rose by 12% while single tickets fell by 9%', 'The gap comes from the two weeks the slipway was closed']],
    ['Volunteer rota', ['Two crews carry most of the evening shifts and are tired', 'Mira wants a fixed rota, Tomas prefers that crews swap among themselves', 'The group settled on a fixed rota with free swaps']],
    ['Workshop roof', ['The roof leaks above the paint store', 'Waiting until summer risks the timber stock', 'Repair now, replace later was the common view']],
    ['School partnership', ['The school wants pupils to restore a small dinghy', 'Teachers can supervise, the museum gives tools and space', 'A joint open day would show the result']],
    ['Winter ferry', ['The ferry company ends the winter service', 'Visitors from the islands then cannot reach the museum', 'Nobody has told the harbour office yet']],
    ['Coffee corner', ['The machine needs descaling']],
];

const DECIDED = ['The volunteer rota becomes fixed, with free swaps between crews', 'The workshop roof is repaired now and replaced later', 'Guided tours stay free for members'];
const OPEN = ['Who tells the island visitors about the ferry?', 'Does the insurance pay for the roof?'];

const grouped = (line: (a: readonly [string, string, string], i: number) => string[], nobody: string): string[] => {
    const out: string[] = [];
    let last = '';
    ACTIONS.forEach((a, i) => { if (a[0] !== last) { out.push(`### ${a[0] === 'Unassigned' ? nobody : a[0]}`); last = a[0]; } out.push(...line(a, i)); });
    return out;
};
const id = (i: number): string => `^aio-ab12c${i}`;
const PROPS = ['aio-type: meeting', 'aio-meeting-id: 7f3a9c1e', 'plaud-id: 99aa88bb'];

/** Today's brief layout. */
export const NOTE_TODAY = [
    '---', ...PROPS, 'aio-layout: brief', '---', '# Museum monthly meeting', '', '![[2026-12-18 Museum monthly.m4a]]', '',
    '<!-- aio:meeting-glance layout=brief write=w1a2b3 -->', '## Bottom line', '', '- The museum changes its rota and repairs its roof; ticket income is behind plan.', '',
    '## Decided', '', ...DECIDED.map((d) => `- ${d}`), '', '## Still open', '', ...OPEN.map((o) => `- ${o}`), '<!-- /aio:meeting-glance -->', '',
    '## Next steps', '', ...grouped((a, i) => [`- [ ] ${a[1]}${a[2] ? ` [due:: ${a[2]}]` : ''} [at:: 1:0${i}:15] ${id(i)}`], 'Unassigned'), '',
    '<!-- aio:meeting-minutes -->', '## Detailed minutes', '',
    ...TOPICS.flatMap(([t, ls]) => [`### ${t}`, ...ls.map((l, i) => `- ${l} (${i + 1}2:3${i})`), '']), '<!-- /aio:meeting-minutes -->', '',
].join('\n');

/** The coming layout: topics as folded callouts, "needed" dates and a reason under an action. */
export const NOTE_LEVELS = [
    '---', ...PROPS, 'aio-layout: levels', '---', '# Museum monthly meeting', '',
    '<!-- aio:meeting-glance layout=levels write=w1a2b3 -->', '## In short', '', '- The museum changes its rota and repairs its roof; ticket income is behind plan.',
    '- Still needed: an owner for 1 action, a date for 5.', '', '## Decided', '', ...DECIDED.map((d) => `- ${d} (1:02:03)`), '', '## Still open', '', ...OPEN.map((o) => `- ${o} (0:44:10)`),
    '<!-- /aio:meeting-glance -->', '', '## Actions', '',
    ...grouped((a, i) => [`- [ ] **${a[1]}** [due:: ${a[2] || 'needed'}] [at:: 1:0${i}:15] ${id(i)}`, ...(i === 2 ? ['  - Why: the leak is above the paint store.'] : [])], 'No owner yet'), '',
    '<!-- aio:meeting-minutes -->', '## Topics', '',
    ...TOPICS.flatMap(([t, ls]) => [`> [!note]- ${t}`, ...ls.map((l) => `> - ${l}`), '']), '<!-- /aio:meeting-minutes -->', '', 'Transcript: [[2026-12-18 Museum monthly transcript|Full transcript]]', '',
].join('\n');

/** Every line of substance, in the order of the note. */
export const TOPIC_NAMES = TOPICS.map(([t]) => t);
export const TOPIC_LINES = TOPICS.flatMap(([, ls]) => ls);
export const ACTION_LINES = ACTIONS.map((a) => a[1]);
export { DECIDED, OPEN };
