export interface ProbeResult {
	builtins: { name: string; stack: string }[];
	loadError: string | null;
}
export function probeMobileLoad(bundleSource: string): ProbeResult;
