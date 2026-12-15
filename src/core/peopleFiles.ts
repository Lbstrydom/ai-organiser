/**
 * The files that hold the people named in meetings (`aio-people-<12 hex>.md`, one per computer), told apart by name alone, wherever they
 * are. They are the plugin's own data in the form of notes, so that any sync service carries them. Everything that reads the vault for a
 * model, an index, an export or a list of notes to choose from leaves them out (`tests/peopleFileReaders.test.ts` holds the complete list).
 */
const FILE_NAME = /^aio-people-([0-9a-f]{12})(?![0-9a-f]).*\.md$/i;

const nameOf = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

/** A people file, or a sync service's conflict copy of one. */
export const isPeopleFile = (path: string): boolean => FILE_NAME.test(nameOf(path));

/** The computer's file id in a people file's name; a conflict copy has its original's. */
export const peopleFileId = (path: string): string | null => FILE_NAME.exec(nameOf(path))?.[1].toLowerCase() ?? null;

/** For a list of vault files: `getMarkdownFiles().filter(notPeopleFile)`. */
export const notPeopleFile = (file: { path: string }): boolean => !isPeopleFile(file.path);
