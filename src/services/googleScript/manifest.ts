/**
 * The permissions file (`appsscript.json`) that goes with a pasted Google script. Pure.
 *
 * Google infers a script's permissions from its code, and for Drive it infers full control. Only this file can narrow that: the
 * code itself has no way to. It also turns on the Google services the script uses, so the user adds none by hand.
 */

export const DRIVE_METADATA_SCOPE = 'https://www.googleapis.com/auth/drive.metadata.readonly';
export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';

/**
 * Every Google call a generated script may make under these permissions. A test reads the generated scripts against this list, so
 * a new call (a Drive write, a new service) cannot ship without its permission being decided here.
 */
export const ALLOWED_SCRIPT_CALLS = {
    drive: ['Drive.Files.get', 'Drive.Files.list'],
    tasks: ['Tasks.Tasklists.list', 'Tasks.Tasks.list', 'Tasks.Tasks.get', 'Tasks.Tasks.insert'],
    /** Services that need no permission */
    free: ['CacheService', 'LockService', 'PropertiesService', 'Utilities', 'ContentService'],
} as const;

export function buildScriptManifest(parts: { tasks?: boolean; drive?: boolean }): string {
    const services = [
        ...(parts.tasks ? [{ userSymbol: 'Tasks', version: 'v1', serviceId: 'tasks' }] : []),
        ...(parts.drive ? [{ userSymbol: 'Drive', version: 'v3', serviceId: 'drive' }] : []),
    ];
    return `${JSON.stringify({
        // The scripts only use UTC times.
        timeZone: 'Etc/UTC',
        runtimeVersion: 'V8',
        exceptionLogging: 'STACKDRIVER',
        dependencies: { enabledAdvancedServices: services },
        // The two values the setup asks for, so pasting this file never drops them from an existing web app.
        webapp: { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' },
        oauthScopes: [...(parts.tasks ? [TASKS_SCOPE] : []), ...(parts.drive ? [DRIVE_METADATA_SCOPE] : [])],
    }, null, 2)}\n`;
}
