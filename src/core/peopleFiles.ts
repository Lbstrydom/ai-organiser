/**
 * The plugin's own data in the form of notes, so that any sync service carries it: the people named in meetings
 * (`aio-people-<12 hex>.md`, one per computer) and the decisions about meeting actions (`aio-decisions-<12 hex>-<year>.md`, one per device
 * and year). Told apart by name alone, wherever they are. Everything that reads the vault for a model, an index, an export or a list of
 * notes to choose from leaves both out (`tests/peopleFileReaders.test.ts` holds the complete list).
 */
const PEOPLE = /^aio-people-([0-9a-f]{12})(?![0-9a-f]).*\.md$/i;
const DECISIONS = /^aio-decisions-([0-9a-f]{12})(?![0-9a-f]).*\.md$/i;

const nameOf = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

/** A file of the plugin's own data (people or decisions), or a sync service's conflict copy of one. */
export const isPeopleFile = (path: string): boolean => peopleFileId(path) !== null || decisionFileId(path) !== null;

/** The computer's file id in a people file's name; a conflict copy has its original's. Null for every other file, a decision file too. */
export const peopleFileId = (path: string): string | null => PEOPLE.exec(nameOf(path))?.[1].toLowerCase() ?? null;

/** The device's file id in a decision file's name; a conflict copy has its original's. */
export const decisionFileId = (path: string): string | null => DECISIONS.exec(nameOf(path))?.[1].toLowerCase() ?? null;

/** For a list of vault files: `getMarkdownFiles().filter(notPeopleFile)`. */
export const notPeopleFile = (file: { path: string }): boolean => !isPeopleFile(file.path);
