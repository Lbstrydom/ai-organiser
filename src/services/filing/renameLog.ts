/** How many times a note was renamed or moved: a filing's Undo is valid only while the note was renamed no more than the filing itself did. */
const renames = new WeakMap<object, number>();

export const renamesOf = (file: object): number => renames.get(file) ?? 0;
export const noteRenamed = (file: object): void => { renames.set(file, renamesOf(file) + 1); };
