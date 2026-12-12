/**
 * Small, dependency-free value helpers shared across services.
 *
 * Each was copied into several modules before (flagged by `arch:duplicates`); one home keeps
 * the narrowing rules identical everywhere.
 */

/** A non-null object that is not an array: the shape every stored-record decoder starts from. */
export function isRecord(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** A DOM node that is an element (nodeType 1), without relying on a realm's `Element` constructor. */
export function isElement(node: Node): node is Element {
    return node.nodeType === 1;
}

/** A readable message for a thrown value: the `Error` message, else the value as a string. */
export function errorMessage(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

/** The last segment of a slash-separated vault path. */
export function pathBasename(path: string): string {
    const i = path.lastIndexOf('/');
    return i >= 0 ? path.slice(i + 1) : path;
}

/**
 * `decodeURIComponent`, returning the input unchanged when it is not valid percent-encoding.
 * Never throws: callers run it inside markdown post-processors, where a throw breaks the whole note's rendering.
 */
export function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}
