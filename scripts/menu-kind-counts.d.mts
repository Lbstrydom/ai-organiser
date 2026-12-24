export class RulesFailed extends Error {}
export function countKinds(options: { vault: string; inbox?: string[]; people?: string; skip?: string[] }, load?: () => Promise<unknown>): Promise<string>;
