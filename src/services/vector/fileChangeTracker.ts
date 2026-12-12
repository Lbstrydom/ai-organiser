import type { FileChangeTracker } from './types';

/** In-memory content-hash tracker shared by the vector stores: a file has changed when its hash differs. */
export class SimpleFileChangeTracker implements FileChangeTracker {
    private hashes: Map<string, string> = new Map();

    hasChanged(filePath: string, contentHash: string): boolean {
        const storedHash = this.hashes.get(filePath);
        return storedHash !== contentHash;
    }

    updateHash(filePath: string, contentHash: string): void {
        this.hashes.set(filePath, contentHash);
    }

    removeHash(filePath: string): void {
        this.hashes.delete(filePath);
    }

    getTrackedFiles(): Map<string, string> {
        return new Map(this.hashes);
    }

    clear(): void {
        this.hashes.clear();
    }
}
