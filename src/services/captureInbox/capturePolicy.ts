/**
 * What a capture may touch. Built on the inbox sweep's guard, so the capture feature and the sweep
 * can never disagree about what is kept out. Pure and fail-closed.
 *
 * Order matters: sources AND destinations are judged BEFORE any content is read or any provider is
 * called.
 */
import { isInsideOrEqual, normalisePath, resolveProtectedFolders, type ProtectedSource } from '../../core/protectedPaths';
import { exclusionReason, type ExclusionReason, type SweepPolicy } from '../inboxSweep/sweepGuard';

/** A long transcript must not be excluded after it was paid for. */
export const MACHINE_TEXT_MIN_CAP = 60_000;

export type SetupProblemCode =
    | 'no-inbox'
    | 'inbox-protected'
    | 'inbox-output-root'
    | 'destination-protected'
    | 'destination-output-root'
    | 'destination-in-inbox'
    | 'destination-kept-out';

export interface SetupProblem {
    code: SetupProblemCode;
    path: string;
}

/**
 * Setup validation. The inbox must not be (or sit inside) a protected folder, and must not be, sit inside or contain a plugin
 * output root (a protected folder inside the inbox is skipped on its own); the destination root must not be protected, a plugin output root, or inside an inbox
 * folder (the sweep would then read the organised notes).
 */
export function validateCaptureSetup(
    inboxFolders: readonly string[],
    destinationRoot: string,
    protectedFolders: ProtectedSource,
    outputRoots: readonly string[],
    keptOutFolders: readonly string[] = [],
): SetupProblem[] {
    const problems: SetupProblem[] = [];
    const inboxes = inboxFolders.map(normalisePath).filter((p) => p !== '');
    if (inboxes.length === 0) problems.push({ code: 'no-inbox', path: '' });
    const protectedList = resolveProtectedFolders(protectedFolders);
    const roots = outputRoots.map(normalisePath).filter((p) => p !== '');
    const keptOut = keptOutFolders.map(normalisePath).filter((k) => k !== '');
    const overlaps = (a: string, b: string): boolean => isInsideOrEqual(a, b) || isInsideOrEqual(b, a);
    for (const inbox of inboxes) {
        // Only an inbox that IS or sits INSIDE a protected folder is a problem. A protected folder inside the inbox is skipped
        // item by item (every path is judged), so it must not stop the whole inbox.
        if (protectedList.some((p) => isInsideOrEqual(inbox, p))) problems.push({ code: 'inbox-protected', path: inbox });
        // An inbox that IS or sits INSIDE an output root is always refused. An output root INSIDE the inbox is fine when the
        // user keeps it out (the common layout: inbox "0 Inbox" with its Transcripts and Narrations subfolders kept out), because
        // kept-out folders are never read. One that is not kept out would be read back as input, so it still blocks.
        const insideRoot = roots.some((r) => isInsideOrEqual(inbox, r));
        const unkeptRootInside = roots.some((r) => isInsideOrEqual(r, inbox) && !keptOut.some((k) => isInsideOrEqual(r, k)));
        if (insideRoot || unkeptRootInside) problems.push({ code: 'inbox-output-root', path: inbox });
    }
    const dest = normalisePath(destinationRoot);
    if (dest !== '') {
        if (protectedList.some((p) => overlaps(dest, p))) problems.push({ code: 'destination-protected', path: dest });
        if (roots.some((r) => overlaps(dest, r))) problems.push({ code: 'destination-output-root', path: dest });
        if (inboxes.some((i) => isInsideOrEqual(dest, i))) problems.push({ code: 'destination-in-inbox', path: dest });
        if (keptOutFolders.map(normalisePath).some((k) => k !== '' && isInsideOrEqual(dest, k))) problems.push({ code: 'destination-kept-out', path: dest });
    }
    return problems;
}

export type DestinationDecision = { ok: true; folder: string } | { ok: false; reason: 'outside-root' | 'protected' | 'output-root' | 'in-inbox' | 'kept-out' | 'missing' | 'no-root' };

/** May an organised note be created in `folder`? Every rule is checked; the first failure names itself. */
export function checkDestination(
    folder: string,
    destinationRoot: string,
    ctx: { protectedFolders: ProtectedSource; outputRoots: readonly string[]; inboxFolders: readonly string[]; exists: (folder: string) => boolean; /** The folder is kept out by the user's rules */ keptOut?: (folder: string) => boolean },
): DestinationDecision {
    const root = normalisePath(destinationRoot);
    const f = normalisePath(folder);
    if (root === '') return { ok: false, reason: 'no-root' };
    if (f === '' || !isInsideOrEqual(f, root)) return { ok: false, reason: 'outside-root' };
    if (resolveProtectedFolders(ctx.protectedFolders).some((p) => isInsideOrEqual(f, p))) return { ok: false, reason: 'protected' };
    if (ctx.outputRoots.some((r) => normalisePath(r) !== '' && isInsideOrEqual(f, r))) return { ok: false, reason: 'output-root' };
    if (ctx.inboxFolders.some((i) => normalisePath(i) !== '' && isInsideOrEqual(f, i))) return { ok: false, reason: 'in-inbox' };
    if (ctx.keptOut?.(f)) return { ok: false, reason: 'kept-out' };
    if (!ctx.exists(f)) return { ok: false, reason: 'missing' };
    return { ok: true, folder: f };
}

/**
 * A path-only judgement (an attachment, a folder name): the folder rules apply, and so do the keep-out
 * words, matched against the path itself (a file name can carry a client name).
 */
export function pathExclusion(path: string, policy: SweepPolicy): ExclusionReason | null {
    return exclusionReason(path, path, policy);
}

/**
 * Judge machine text (a transcript, digitised text) on the full text with the machine-text cap. Run
 * BEFORE the text is persisted or sent anywhere.
 */
export function machineTextExclusion(path: string, text: string, policy: SweepPolicy): ExclusionReason | null {
    return exclusionReason(path, text, { ...policy, maxNoteChars: Math.max(policy.maxNoteChars, MACHINE_TEXT_MIN_CAP) });
}

/**
 * The sweep policy, with every note the capture workflow still holds added as an exact-path
 * exclusion. With nothing held the SAME object is returned, so the feature being off (an empty
 * mirror) leaves the sweep byte-identical.
 */
export function withHeldPaths(policy: SweepPolicy, heldPaths: readonly string[]): SweepPolicy {
    if (heldPaths.length === 0) return policy;
    return { ...policy, excludedFolders: [...policy.excludedFolders, ...heldPaths] };
}
