import { createHash } from 'node:crypto';

/** The hash of the app is made in another thread, so it is ready sooner or later from one computer to the next. This one is there at once. */
export const plainHash = (original: object): object => ({ ...original, createContentHash: async (text: string) => createHash('sha256').update(text).digest('hex') });
