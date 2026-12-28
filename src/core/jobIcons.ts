/** The one icon of each job, wherever the job is named: menus, commands, windows, notices, the waiting page and the status bar. */
export const JOB_ICONS = {
    summarize: 'file-text',
    meetingNote: 'clipboard-list',
    reviewActions: 'list-checks',
    reviewed: 'check',
    nameSpeakers: 'users',
    transcribe: 'audio-lines',
    record: 'mic',
    flashcards: 'layers',
    chat: 'message-circle',
    research: 'globe',
    slides: 'presentation',
    improve: 'sparkles',
    keep: 'bookmark-plus',
    fileNote: 'folder-input',
    trash: 'trash-2',
    waiting: 'list-todo',
    listen: 'volume-2',
    setup: 'settings',
} as const;

export type Job = keyof typeof JOB_ICONS;

/** Which actions of the registry are one of these jobs. */
export const ACTION_JOB: Readonly<Record<string, Job>> = {
    'smart-summarize': 'summarize', 'create-meeting-minutes': 'meetingNote', 'review-meeting-actions': 'reviewActions',
    'name-meeting-speakers': 'nameSpeakers', 'transcribe-audio': 'transcribe', 'record-audio': 'record',
    'export-flashcards': 'flashcards', 'chat-with-ai': 'chat', 'research-web': 'research', 'presentation-chat': 'slides',
    'enhance-note': 'improve', 'add-to-pending-integration': 'keep', 'file-note': 'fileNote', 'open-process': 'waiting',
    'narrate-note': 'listen',
};
