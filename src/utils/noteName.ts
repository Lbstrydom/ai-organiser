import { sanitizeFileName } from './minutesUtils';

/** A name a new note can have as typed: a plain file name of 1 to 100 characters that a link can point at. */
export function isPlainNoteName(name: string): boolean {
    return name !== '' && name.length <= 100 && !name.startsWith('.') && !/[#^[\]]/.test(name) && sanitizeFileName(name) === name && ![...name].some((ch) => ch.charCodeAt(0) < 32);
}
