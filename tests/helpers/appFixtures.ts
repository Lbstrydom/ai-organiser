import { App } from 'obsidian';

export const vaultOnlyApp = (): any => ({ vault: {} });

export function makeObsidianApp(): App {
    return new App();
}
