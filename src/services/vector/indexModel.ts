/**
 * Which model made an index. Vectors of two models cannot be compared, so an index holds the vectors of one: no text is
 * sent and nothing is stored or found with another model until the index is built again.
 */
import type { IEmbeddingService } from '../embeddings/types';
import type { IndexMetadata, VectorDocument } from './types';

/** The model of a service, as it is written in the index; null when the service does not say. */
export function modelOf(service: IEmbeddingService | null | undefined): string | null {
    const info = service?.getModelInfo?.();
    return info?.model ? `${info.provider}/${info.model}` : null;
}

export type ModelMatch =
    | { ok: false }
    /** `odd`: notes whose stored vectors are of another model than the rest, or are missing. Only for an index that did not say its model yet. */
    | { ok: true; odd: string[] };

export class IndexModel {
    /** A model whose vectors did not fit the index, although the index names no other model. Known for this session only. */
    private refused: string | null = null;

    /** False when it is known that another model made the index. */
    accepts(metadata: IndexMetadata, service: IEmbeddingService | null | undefined): boolean {
        const model = modelOf(service);
        if (!model) return true;
        return this.refused !== model && (!metadata.builtWith || metadata.builtWith === model);
    }

    /** Compare a real vector with the index. An index of an older version did not record its model: the vector size decides, and is recorded. */
    confirm(metadata: IndexMetadata, documents: Iterable<VectorDocument>, service: IEmbeddingService | null | undefined, vector: number[]): ModelMatch {
        const model = modelOf(service);
        if (!model) return { ok: true, odd: [] };
        if (metadata.builtWith && metadata.builtWith !== model) return { ok: false };
        if (metadata.builtWith) {
            // The same name with another vector size is another model.
            for (const { embedding } of documents) {
                if (!embedding?.length) continue;
                if (embedding.length === vector.length) break;
                this.refused = model;
                return { ok: false };
            }
            return { ok: true, odd: [] };
        }
        const docs = [...documents];
        const count = new Map<number, number>();
        for (const doc of docs) {
            const size = doc.embedding?.length ?? 0;
            if (size > 0) count.set(size, (count.get(size) ?? 0) + 1);
        }
        const most = Math.max(0, ...count.values());
        if (most > (count.get(vector.length) ?? 0)) {
            this.refused = model;
            return { ok: false };
        }
        metadata.builtWith = model;
        this.refused = null;
        return { ok: true, odd: [...new Set(docs.filter((d) => d.embedding?.length !== vector.length).map((d) => d.filePath))] };
    }

    /** The index was emptied: the next vectors decide. */
    forget(metadata: IndexMetadata): void {
        delete metadata.builtWith;
        this.refused = null;
    }
}

/** The text of each note as the index has it, without its attachments. */
export function storedText(documents: Iterable<VectorDocument>): Map<string, { chars: number; pieces: number; last: string }> {
    const notes = new Map<string, { chars: number; pieces: number; last: string; at: number }>();
    for (const doc of documents) {
        if (doc.metadata?.sourceAttachment) continue;
        const had = notes.get(doc.filePath) ?? { chars: 0, pieces: 0, last: '', at: -1 };
        const later = doc.chunkIndex > had.at;
        notes.set(doc.filePath, { chars: had.chars + doc.content.length, pieces: had.pieces + 1, last: later ? doc.content : had.last, at: later ? doc.chunkIndex : had.at });
    }
    return notes;
}
