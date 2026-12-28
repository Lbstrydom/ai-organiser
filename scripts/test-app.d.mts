export const SIZES: [string, number, number][];
export const LAUNCH_FLAGS: string[];
export function runDir(root?: string): string;
export function newestAsar(names: string[]): string | null;
export function vaultRegistry(vaultPath: string, now?: number): {
    vaults: Record<string, { path: string; ts: number; open: boolean }>;
    updateDisabled: boolean;
};
export function ownProcessIds(processes: { processId: number; commandLine?: string | null }[], profile: string): number[];
export function builtSha(root: string): string;
export function buildProblem(root: string, loadedSha?: string | null): string | null;
