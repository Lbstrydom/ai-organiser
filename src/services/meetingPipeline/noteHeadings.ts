/**
 * The actions headings of a meeting note, for both layouts. This module imports nothing, so every module of the note format can read them
 * whichever loads first. Which one a note has is decided only in `meetingActions.ts` (`actionsHeadingOf`, `actionsHeadingFor`).
 */
export const ACTIONS_HEADING = '## Actions';
/** The actions heading of a note in the brief layout. Never read as the actions section without the note's `aio-layout: brief` property. */
export const NEXT_STEPS_HEADING = '## Next steps';
