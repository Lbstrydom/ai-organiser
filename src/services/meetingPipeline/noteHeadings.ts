/**
 * The actions headings of a meeting note, for every layout. This module imports nothing, so every module of the note format can read them
 * whichever loads first. Which one a note has is decided only in `meetingActions.ts` (`actionsHeadingOf`, `actionsHeadingFor`).
 */
export const ACTIONS_HEADING = '## Actions';
/** The actions heading of a note in the brief layout. Never read as the actions section without the note's `aio-layout: brief` property. */
export const NEXT_STEPS_HEADING = '## Next steps';
/** The actions heading of an information meeting's note (`aio-layout: info`): only there when something was asked. */
export const ASKED_HEADING = '## Asked of you';
/** The three actions areas of a note in levels, order two (`meetingNoteOrder.ts`) */
export const MINE_HEADING = '## Your actions';
export const NOBODY_HEADING = '## Needs an owner';
export const OTHERS_HEADING = "## Other people's actions";
