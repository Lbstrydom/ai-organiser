/**
 * The approved menu: what each kind of note or file shows, in this order, on a computer and on a phone or tablet. Copied from the design
 * the owner approved (2026-12-24), in the plugin's American spelling. A change here is a change of the design, not of a test.
 */
export interface ApprovedRows { readonly path: string; readonly computer: readonly string[]; readonly touch?: readonly string[]; readonly last: string }

export const APPROVED: readonly ApprovedRows[] = [
    { path: 'Meetings/Team.md', computer: ['Review the actions', 'Update this meeting note', 'Add to this meeting', 'Share this meeting'],
        touch: ['On your computer: review the actions', 'Share this meeting', 'Make a task', 'Ask about this meeting'], last: 'More for this meeting…' },
    { path: 'Inbox/Team.md', computer: ['Review the actions', 'Update this meeting note', 'Add to this meeting', 'Share this meeting', 'File this note'],
        touch: ['On your computer: review the actions', 'Share this meeting', 'File this note', 'Make a task', 'Ask about this meeting'], last: 'More for this meeting…' },
    { path: 'Meetings/Done.md', computer: ['Update this meeting note', 'Add to this meeting', 'Share this meeting'], touch: ['Share this meeting', 'Ask about this meeting'], last: 'More for this meeting…' },
    { path: 'Inbox/Call.md', computer: ['Write by hand', 'Add these notes to the meeting'], last: 'More for this note…' },
    { path: 'Inbox/Idea.md', computer: ['Make a task', 'Bring back on a day', 'File this note', 'Summarize'], last: 'More for this note…' },
    { path: 'Inbox/Video.md', computer: ['Summarize the video', 'Make a task', 'Bring back on a day', 'File this note'], last: 'More for this note…' },
    { path: 'Video.md', computer: ['Summarize the video', 'Quick look at the link', 'Ask about this note', 'Related notes', 'Make a task'], last: 'More for this note…' },
    { path: 'Note.md', computer: ['Summarize', 'Improve this note', 'Ask about this note', 'Related notes', 'Make a task'], last: 'More for this note…' },
    { path: 'Projects/Plan.md', computer: ['Summarize', 'Ask about this note', 'Make a task', 'Prepare a pack for Claude or ChatGPT'], last: 'More for this note…' },
    { path: 'People/A Person.md', computer: ['Ask about this note', 'Related notes', 'Make a task'], last: 'More for this note…' },
    { path: 'Projects/Handed.md', computer: ['Review what the AI app handed back'], last: 'More for this note…' },
    // The design's "Ask all my notes" waits for step 6: the chat itself chooses what it is about when nothing is written yet
    { path: 'Empty.md', computer: ['Start a meeting note', 'Write by hand', 'Record', 'Chat with AI'], last: 'More for this note…' },
    { path: 'Files/Board.PNG', computer: ['Read the text in it', 'Write on it'], last: 'All actions…' },
    { path: 'Files/Report.pdf', computer: ['Summarize this PDF', 'Ask about this PDF'], last: 'All actions…' },
    { path: 'Files/Talk.m4a', computer: ['Make a meeting note', 'Write it out as text'], last: 'All actions…' },
    { path: 'Files/Told.mp3', computer: ['Make a meeting note', 'Write it out as text', 'Play'], last: 'All actions…' },
    { path: 'Files/Board.canvas', computer: [], last: 'All actions…' },
];

/** The same for what is not one file. A folder also shows what a feature offers for it: there is no other place for that. */
export const APPROVED_OTHER: readonly { readonly what: string; readonly rows: readonly string[]; readonly last: string }[] = [
    { what: 'marked text', rows: ['Ask about this text', 'Translate this text', 'Make a task of it', 'Highlight', 'Keep it for later in this note'], last: 'More for this text…' },
    { what: 'an inbox folder', rows: ['Process my inbox', 'Protect this folder', 'Create bases dashboard'], last: 'All actions…' },
    { what: 'a folder', rows: ['Protect this folder', 'Create bases dashboard'], last: 'All actions…' },
    { what: 'several files', rows: ['Tag these files'], last: 'All actions…' },
];
