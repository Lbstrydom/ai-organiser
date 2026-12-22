/**
 * The Obsidian side of "use your own PowerPoint template": reads the chosen file from the vault, hashes it, scans and
 * matches it (one cached inspection per file version), and hands an export the active template only when everything
 * still holds: the switch is on, the deck is on-brand, a profile is confirmed, and the file is byte-for-byte the one
 * the user confirmed. Anything else is a stable code with guidance (D7); off is `ok(null)` and the export runs as today.
 *
 * Reads only; never writes to the vault.
 */
import { TFile, type App } from 'obsidian';
import { err, ok, type Result } from '../../core/result';
import { sha256Hex } from '../attachmentDuplicateService';
import { logger } from '../../utils/logger';
import { deriveBindings, type Derivation } from './templateDeriver';
import { scanTemplate } from './templateScanner';
import { ZIP_LIMITS } from '../meetingPipeline/meetingDocs/boundedZip';
import { ARCHETYPE_IDS, availableArchetypes, checkBindings, parseTemplateProfile, type TemplateInspection, type TemplateProfile } from './templateTypes';
import type { WriterPorts } from './templatePackageWriter';

export interface TemplateFileStat { mtime: number; size: number }

/** How the service reaches the file; a port so tests need no vault. */
export interface TemplateFilePort {
    stat(path: string): TemplateFileStat | null;
    read(path: string): Promise<ArrayBuffer | null>;
}

export interface ScannedTemplate {
    path: string;
    sha256: string;
    inspection: TemplateInspection;
    derivation: Derivation;
}

export interface ActiveTemplate {
    bytes: Uint8Array;
    profile: TemplateProfile;
    inspection: TemplateInspection;
}

export interface TemplateSettings {
    slideTemplateEnabled: boolean;
    slideTemplatePath: string;
    slideTemplateProfile: unknown;
}

const TEMPLATE_EXT = /\.(potx|pptx)$/i;

export const isTemplatePath = (path: string): boolean => TEMPLATE_EXT.test(path.trim());

/** The browser's own XML parser and serializer (desktop and mobile). */
export function browserXmlPorts(): Pick<WriterPorts, 'parseXml' | 'serializeXml'> {
    return {
        parseXml: (xml) => new DOMParser().parseFromString(xml, 'application/xml'),
        serializeXml: (node) => new XMLSerializer().serializeToString(node),
    };
}

export function vaultTemplateFiles(app: App): TemplateFilePort {
    const file = (path: string): TFile | null => {
        const f = app.vault.getAbstractFileByPath(path);
        return f instanceof TFile ? f : null;
    };
    return {
        stat: (path) => { const f = file(path); return f ? { mtime: f.stat.mtime, size: f.stat.size } : null; },
        read: async (path) => { const f = file(path); return f ? app.vault.readBinary(f) : null; },
    };
}

/** What a review was opened for: the chosen file, its hash, and the choice's generation. */
export interface ConfirmTarget { path: string; sha: string; generation: number }

/** The settings a confirmation reads and writes; the caller owns them. */
export interface ConfirmHost {
    current(): { path: string; generation: number };
    getProfile(): TemplateProfile | null;
    setProfile(profile: TemplateProfile | null): void;
    save(): Promise<void>;
    now(): Date;
}

export class TemplateProfileService {
    private cache: { path: string; mtime: number; size: number; scanned: ScannedTemplate } | null = null;
    /** Confirmations run one at a time, whichever window started them. */
    private queue: Promise<unknown> = Promise.resolve();

    constructor(private readonly files: TemplateFilePort, private readonly xml = browserXmlPorts()) {}

    invalidate(): void { this.cache = null; }

    /** The cached scan of the file as it is now, if there is one (the preview theme reads this, never rescans). */
    cached(path: string): ScannedTemplate | null {
        const st = this.files.stat(path);
        const c = this.cache;
        return c && st && c.path === path && c.mtime === st.mtime && c.size === st.size ? c.scanned : null;
    }

    /** Reads, hashes, scans and matches the file. Never throws. */
    async scan(path: string, signal?: AbortSignal): Promise<Result<ScannedTemplate>> {
        try {
            if (!isTemplatePath(path)) return err('slide-template-unreadable');
            const hit = this.cached(path);
            if (hit) return ok(hit);
            const read = await this.readBytes(path);
            if (!read.ok) return read;
            const started = Date.now();
            const scanned = await this.scanBytes(path, read.value.bytes, read.value.sha256, signal);
            logger.debug('SlideTemplate', `scan ${read.value.bytes.length} bytes in ${Date.now() - started} ms`);
            if (scanned.ok) this.cache = { path, ...read.value.stat, scanned: scanned.value };
            return scanned;
        } catch (e) {
            logger.warn('SlideTemplate', `scan failed: ${e instanceof Error ? e.message : String(e)}`);
            return err('slide-template-unreadable');
        }
    }

    /**
     * The template an export should use, or null when the template is off. The bytes are always read again and hashed,
     * whatever the cache holds: an export never trusts a confirmation of a different file.
     */
    async loadActive(settings: TemplateSettings, brandEnabled: boolean, signal?: AbortSignal): Promise<Result<ActiveTemplate | null>> {
        try {
            if (!settings.slideTemplateEnabled || !brandEnabled) return ok(null);
            const path = settings.slideTemplatePath.trim();
            if (!path) return err('slide-template-missing');
            const profile = parseTemplateProfile(settings.slideTemplateProfile);
            if (!profile.ok) return profile;
            if (profile.value.path !== path) return err('slide-template-changed');
            const read = await this.readBytes(path);
            if (!read.ok) return read;
            if (read.value.sha256 !== profile.value.sha256) return err('slide-template-changed');
            const hit = this.cached(path);
            const scanned = hit && hit.sha256 === read.value.sha256 ? ok(hit) : await this.scanBytes(path, read.value.bytes, read.value.sha256, signal);
            if (!scanned.ok) return scanned;
            if (scanned.value !== hit) this.cache = { path, ...read.value.stat, scanned: scanned.value };
            const available = availableArchetypes(profile.value, scanned.value.inspection);
            if (!available.has('title-slide') || !available.has('content-slide')) return err('slide-template-not-confirmed');
            return ok({ bytes: read.value.bytes, profile: profile.value, inspection: scanned.value.inspection });
        } catch (e) {
            logger.warn('SlideTemplate', `load failed: ${e instanceof Error ? e.message : String(e)}`);
            return err('slide-template-unreadable');
        }
    }

    /**
     * Saves a review's layout choices as the confirmed profile, one confirmation at a time. The file is read again; the
     * profile is saved only if the same file, unchanged, is still the chosen one after that read. A failed save puts
     * back the profile that was there, unless something else has replaced it meanwhile.
     */
    confirm(target: ConfirmTarget, bindings: TemplateProfile['bindings'], host: ConfirmHost): Promise<Result<void>> {
        const stillChosen = (): boolean => {
            const c = host.current();
            return c.generation === target.generation && c.path === target.path;
        };
        const run = async (): Promise<Result<void>> => {
            try {
                if (!stillChosen()) return err('slide-template-changed');
                this.invalidate();
                const again = await this.scan(target.path);
                if (!again.ok) return again;
                if (again.value.sha256 !== target.sha || !stillChosen()) return err('slide-template-changed');
                // The same rule as the review window: cover and content bound, and no bound layout with an issue.
                const issues = checkBindings(bindings, again.value.inspection);
                if (!bindings['title-slide'] || !bindings['content-slide'] || ARCHETYPE_IDS.some((a) => bindings[a] && issues[a])) {
                    return err('slide-template-not-confirmed');
                }
                const previous = host.getProfile();
                const next = confirmedProfile(again.value, bindings, host.now());
                host.setProfile(next);
                try {
                    await host.save();
                } catch (e) {
                    logger.error('SlideTemplate', 'saving the confirmed template failed', e);
                    if (host.getProfile() === next) host.setProfile(previous);
                    return err('save-failed');
                }
                return ok(undefined);
            } catch (e) {
                logger.warn('SlideTemplate', `confirm failed: ${e instanceof Error ? e.message : String(e)}`);
                return err('slide-template-unreadable');
            }
        };
        const done = this.queue.then(run, run);
        this.queue = done.catch(() => undefined);
        return done;
    }

    private async readBytes(path: string): Promise<Result<{ bytes: Uint8Array; sha256: string; stat: TemplateFileStat }>> {
        const stat = this.files.stat(path);
        if (!stat) return err('slide-template-missing');
        // The scanner's own file limit, checked before the file is read or hashed (and again on what was read).
        if (stat.size > ZIP_LIMITS.maxFileBytes) return err('slide-template-too-large');
        const buf = await this.files.read(path);
        if (!buf) return err('slide-template-missing');
        if (buf.byteLength > ZIP_LIMITS.maxFileBytes) return err('slide-template-too-large');
        return ok({ bytes: new Uint8Array(buf), sha256: await sha256Hex(buf), stat });
    }

    private async scanBytes(path: string, bytes: Uint8Array, sha256: string, signal?: AbortSignal): Promise<Result<ScannedTemplate>> {
        const inspection = await scanTemplate(bytes, { parseXml: this.xml.parseXml, signal });
        if (!inspection.ok) return inspection;
        const derivation = deriveBindings(inspection.value);
        if (!derivation.ok) return derivation;
        return ok({ path, sha256, inspection: inspection.value, derivation: derivation.value });
    }
}

/** A profile for the bindings the user confirmed. */
export function confirmedProfile(scanned: ScannedTemplate, bindings: TemplateProfile['bindings'], now: Date): TemplateProfile {
    return { schemaVersion: 1, path: scanned.path, sha256: scanned.sha256, confirmedAt: now.toISOString(), slideSize: scanned.inspection.slideSize, bindings };
}

const services = new WeakMap<App, TemplateProfileService>();

/** One service (and one inspection cache) per app, shared by the settings block, the preview and the export. */
export function templateServiceFor(app: App): TemplateProfileService {
    let svc = services.get(app);
    if (!svc) {
        svc = new TemplateProfileService(vaultTemplateFiles(app));
        services.set(app, svc);
    }
    return svc;
}
