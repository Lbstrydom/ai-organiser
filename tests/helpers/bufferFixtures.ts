export const utf8Buffer = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
