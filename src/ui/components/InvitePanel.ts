/**
 * "Attendees from the invite": paste the list of names or a screenshot of it, see what each name is among the kept people, confirm. Text is
 * read in code; a picture goes to the person's AI model only when they press the button that names it. Nothing is kept until they confirm,
 * except what was pasted, on this computer, so that closing the window loses nothing. Invited is not present: nothing here ticks anybody.
 */
import { setIcon } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { err } from '../../core/result';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { plural } from '../../utils/plural';
import { ImageProcessorService } from '../../services/imageProcessorService';
import { isMultimodalService, pluginContext, sendMultimodal } from '../../services/llmFacade';
import { drawPieces } from '../../services/meetingPipeline/meetingDocs/picturePieces';
import { describeLlm } from '../../services/meetingPipeline/meetingEgress';
import { fullerName, keptPerson, matchInvitee, sameNameKey, type InviteMatch, type Person } from '../../services/meetingPipeline/people/meetingPeople';
import type { MeetingNamesService } from '../../services/meetingPipeline/people/meetingNamesService';
import { MAX_INVITED, parseInvite, readInvite, type InviteResponse, type InviteText } from '../../services/meetingPipeline/people/inviteList';
import { INVITE_PICTURE_TYPES, readInvitePicture, type InvitePicturePort } from '../../services/meetingPipeline/people/invitePicture';
import type { Invite, Invitee } from '../../services/meetingPipeline/people/inviteStore';
import { sameFullName } from '../../services/meetingPipeline/people/personName';
import { listen, nameContainer } from '../utils/domUtils';
import { chosen, typed, type Choice } from './PeopleChips';

const MAX_PICTURE_BYTES = 20 * 1024 * 1024;

export const invitePicturePort = (plugin: AIOrganiserPlugin): InvitePicturePort => ({
    canReadImages: () => plugin.settings.serviceType === 'cloud' && isMultimodalService(plugin.llmService) && plugin.llmService.getMultimodalCapability() !== 'text-only',
    allowed: async () => (plugin.plaudImport ? plugin.plaudImport.processing.llmAllowed() : err('plaud-needs-reload')),
    ask: (parts, maxTokens) => sendMultimodal(pluginContext(plugin), parts, { maxTokens }),
    pictures: {
        process: (bytes, ext, maxDimension) => new ImageProcessorService(plugin.app).processImageBytes(bytes, ext, { maxDimension }),
        pieces: (bytes, ext) => drawPieces(bytes, ext),
    },
});

/** A kept person, shown and written under `name` when that is their fuller name. */
export const chosenAs = (p: Person, name: string): Choice => (fullerName(p, name) ? { ...chosen(p), name, ref: { id: p.id, full: name } } : chosen(p));

/** The confirmed invitees as people to choose from: a kept person under their name now, anybody else as a new name. */
export function inviteChoices(names: MeetingNamesService, invited: readonly Invitee[]): Choice[] {
    const c = names.store.get();
    const out = new Map<string, Choice>();
    for (const i of invited) {
        const id = i.id === undefined ? undefined : c.finalId(i.id);
        const person = (id ? c.people.get(id) : undefined) ?? keptPerson(c, i.name);
        const choice = person ? chosenAs(person, i.name) : typed(i.name);
        out.set(choice.key, i.response === 'declined' ? { ...choice, declined: true } : choice);
    }
    return [...out.values()];
}

export interface InviteHost {
    invite(): Invite;
    /** Keep it and draw again */
    changed(invite: Invite): void;
    redraw(): void;
    /** A surname was added to this kept person */
    renamed(id: string, name: string): void;
    say(text: string): void;
}

export class InvitePanel {
    /** In memory only */
    private picture: { ext: string; bytes: Uint8Array; url: string } | null = null;
    private reading = false;
    private saving = false;
    private problem: string | null = null;
    private text = '';
    /** How many people the headers of what was pasted count; 0 without headers */
    private stated = 0;
    /** What the person said about a name: `surname`, `new`, or the id of a kept person */
    private readonly answers = new Map<string, string>();
    /** Which picture is on show: what is still being read of an earlier one is dropped */
    private generation = 0;
    /** Which meeting is on show: names still being saved for an earlier one are dropped. Apart from the picture, so that neither stops the other. */
    private session = 0;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly names: MeetingNamesService, private readonly host: InviteHost, private readonly port: InvitePicturePort = invitePicturePort(plugin)) {}

    private get t(): AIOrganiserPlugin['t']['meetingNames'] { return this.plugin.t.meetingNames; }

    /** Another meeting, or the window closes: the picture and everything about it is let go. */
    reset(): void {
        this.generation++;
        this.session++;
        this.dropPicture();
        this.reading = false;
        this.saving = false;
        this.problem = null;
        this.text = '';
        this.stated = 0;
        this.answers.clear();
    }

    /** Names typed into the box and not added yet are not lost with the window. */
    keepTyped(): void {
        if (this.text.trim() === '') return;
        const added = this.withNames(readInvite(this.text));
        this.text = '';
        if (added) this.host.changed(added);
    }

    private dropPicture(): void {
        if (this.picture) URL.revokeObjectURL(this.picture.url);
        this.picture = null;
    }

    /** The invite with these names to check, or null when there is nothing new. */
    private withNames(found: InviteText): Invite | null {
        const invite = this.host.invite();
        // Screenshots of one long list repeat its headers: the largest count, not their sum.
        this.stated = Math.max(this.stated, found.stated ?? 0);
        const have = [...invite.pending, ...invite.invited].map((i) => i.name);
        const fresh = found.rows.filter((r) => !have.some((h) => sameFullName(h, r.name)));
        // All of them: how many an invite holds is only a question once they are confirmed.
        return fresh.length === 0 ? null : { ...invite, pending: [...invite.pending, ...fresh] };
    }

    private add(found: InviteText): void {
        const next = this.withNames(found);
        this.problem = found.rows.length === 0 ? this.t.inviteNothing : found.cut ? this.t.inviteCut : null;
        if (next) { this.host.say(plural(this.t.inviteFound, next.pending.length)); this.host.changed(next); } else this.host.redraw();
    }

    /** A pasted or dropped picture. true: it was one, so the event is used up. */
    takePicture(data: DataTransfer | null): boolean {
        const file = Array.from(data?.files ?? []).find((f) => INVITE_PICTURE_TYPES[f.type] !== undefined);
        if (!file) return false;
        // Refused before anything else: the picture on show, and what is being read of it, stay.
        if (file.size > MAX_PICTURE_BYTES) { this.problem = this.say('meeting-invite-picture-failed'); this.host.redraw(); return true; }
        const generation = ++this.generation;
        this.reading = false;
        void file.arrayBuffer().then((buffer) => {
            if (generation !== this.generation) return;
            this.dropPicture();
            this.picture = { ext: INVITE_PICTURE_TYPES[file.type], bytes: new Uint8Array(buffer), url: URL.createObjectURL(file) };
            this.problem = null;
            this.host.say(this.t.invitePictureHere);
            this.host.redraw();
        }, () => { if (generation !== this.generation) return; this.problem = this.say('meeting-invite-picture-failed'); this.host.redraw(); });
        return true;
    }

    private say(code: string): string { return formatGuidance(describeError(this.plugin.t, code)); }

    /** Only from the button: this is where the picture leaves the computer. */
    private async read(): Promise<void> {
        const picture = this.picture;
        if (!picture || this.reading) return;
        const generation = this.generation;
        this.reading = true;
        this.problem = null;
        this.host.say(this.t.inviteReading);
        this.host.redraw();
        const r = await readInvitePicture(this.port, picture);
        if (generation !== this.generation) return;
        this.reading = false;
        if (!r.ok) { this.problem = this.say(r.error); this.host.redraw(); return; }
        if (r.value.rows.length > 0) this.dropPicture();
        this.add(r.value);
    }

    private matches(): Array<{ name: string; response?: InviteResponse; match: InviteMatch }> {
        const invite = this.host.invite();
        const c = this.names.store.get();
        const all = [...invite.invited, ...invite.pending].map((i) => i.name);
        return invite.pending.map(({ name, response }) => ({ name, response, match: matchInvitee(c, name, all) }));
    }

    private sayResponse(response: InviteResponse): string {
        const t = this.t;
        return { accepted: t.responseAccepted, tentative: t.responseTentative, declined: t.responseDeclined, none: t.responseNone }[response];
    }

    private unanswered(match: InviteMatch, name: string): boolean {
        const a = this.answers.get(name);
        return match.kind === 'question' && a !== 'new' && !match.options.some((p) => p.id === a);
    }

    /** The person confirmed the list: surnames they accepted are added, and the names are the invite. No new person is kept by this. */
    private async use(): Promise<void> {
        if (this.saving) return;
        const rows = this.matches();
        if (rows.some((r) => this.unanswered(r.match, r.name))) return;
        const session = this.session;
        // As they were on the button: an answer changed meanwhile counts for nothing, and a name left out meanwhile is left out.
        const answers = new Map(this.answers);
        const left = (name: string): boolean => !this.host.invite().pending.some((p) => p.name === name);
        this.saving = true;
        this.problem = null;
        this.host.redraw();
        const found = new Map<string, Invitee>();
        for (const { name, match, response } of rows) {
            if (left(name)) continue;
            const answer = answers.get(name);
            const put = (who: Invitee): void => { found.set(name, response ? { ...who, response } : who); };
            if (match.kind === 'kept') put({ id: match.person.id, name: match.person.name });
            else if (match.kind === 'question') {
                const person = match.options.find((p) => p.id === answer);
                put(person ? { id: person.id, name: person.name } : { name });
            } else if (match.kind === 'surname' && answer !== 'new') {
                // Not answered: the invite keeps its full name, and the kept person keeps theirs.
                if (answer !== 'surname') { put({ id: match.person.id, name: match.full }); continue; }
                const renamed = await this.names.renamePerson(match.person.id, match.full);
                if (session !== this.session) return;
                if (!renamed.ok) { this.saving = false; this.problem = this.say(renamed.error); this.host.redraw(); return; }
                this.host.renamed(match.person.id, match.full);
                put({ id: match.person.id, name: match.full });
            } else put({ name });
        }
        this.saving = false;
        for (const r of rows) this.answers.delete(r.name);
        const invite = this.host.invite();
        // Names pasted while a surname was being saved are still to check.
        const checked = new Set(rows.map((r) => r.name));
        const key = (i: Invitee): string => i.id ?? sameNameKey(i.name);
        const all = [...new Map([...invite.invited, ...[...found].filter(([name]) => !left(name)).map(([, who]) => who)].map((i) => [key(i), i])).values()];
        const invited = all.slice(0, MAX_INVITED);
        this.host.say(plural(this.t.inviteCount, invited.length));
        // Past the limit a name stays to check instead of being lost.
        const over = all.slice(MAX_INVITED).map(({ name, response }) => ({ name, ...(response ? { response } : {}) }));
        this.host.changed({ invited, pending: [...invite.pending.filter((p) => !checked.has(p.name)), ...over] });
    }

    draw(el: HTMLElement, parts: Array<() => void>): void {
        const t = this.t;
        const invite = this.host.invite();
        const box = el.createDiv({ cls: 'ai-organiser-names-invite', attr: { role: 'group' } });
        nameContainer(box, t.inviteHeading);
        box.createEl('h4', { text: t.inviteHeading });
        const button = (row: HTMLElement, text: string, control: string, onClick: () => void, cls = ''): HTMLButtonElement => {
            const b = row.createEl('button', { text, cls, attr: { type: 'button', 'data-control': control } });
            parts.push(listen(b, 'click', onClick));
            return b;
        };
        if (invite.invited.length > 0) {
            const line = box.createDiv({ cls: 'ai-organiser-names-line' });
            line.createSpan({ text: plural(t.inviteCount, invite.invited.length) });
            button(line, t.inviteClear, 'invite-clear', () => { this.answers.clear(); this.host.changed({ invited: [], pending: invite.pending }); });
        }
        box.createEl('p', { cls: 'setting-item-description', text: t.inviteSays });
        const field = box.createEl('textarea', { cls: 'ai-organiser-names-invite-text', attr: { rows: '2', placeholder: t.inviteBox, 'aria-label': t.inviteBox, 'data-control': 'invite-text' } });
        field.value = this.text;
        parts.push(listen(field, 'input', () => { this.text = field.value; }));
        parts.push(listen(field, 'paste', (e) => {
            const pasted = e.clipboardData?.getData('text/plain') ?? '';
            // A copy that is a picture goes to the window's own paste handler.
            if (pasted.trim() === '' || parseInvite(pasted).length === 0) return;
            e.preventDefault();
            e.stopPropagation();
            this.add(readInvite(pasted));
        }));
        parts.push(listen(box, 'dragover', (e) => { e.preventDefault(); }));
        parts.push(listen(box, 'drop', (e) => {
            e.preventDefault();
            if (this.takePicture(e.dataTransfer)) return;
            const dropped = e.dataTransfer?.getData('text/plain') ?? '';
            if (dropped.trim() !== '') this.add(readInvite(dropped));
        }));
        button(box.createDiv({ cls: 'ai-organiser-names-line' }), t.inviteAdd, 'invite-add', () => {
            if (this.text.trim() === '') return;
            const found = readInvite(this.text);
            // What was typed stays when no name is found in it; what is pasted elsewhere never clears it.
            if (found.rows.length > 0) this.text = '';
            this.add(found);
        });
        if (this.picture) this.drawPicture(box, button);
        if (this.reading) box.createEl('p', { cls: 'setting-item-description', text: t.inviteReading });
        if (this.problem !== null) box.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.problem, attr: { role: 'alert' } });
        if (invite.pending.length > 0) this.drawCheck(box, button);
    }

    private drawPicture(box: HTMLElement, button: (row: HTMLElement, text: string, control: string, onClick: () => void, cls?: string) => HTMLButtonElement): void {
        const t = this.t;
        if (!this.picture) return;
        box.createEl('img', { cls: 'ai-organiser-names-invite-thumb', attr: { src: this.picture.url, alt: t.invitePictureAlt } });
        const can = this.port.canReadImages();
        const r = describeLlm(this.plugin.settings);
        const recipient = [r.provider, r.deployment, r.host].filter((x) => x !== '').join(', ');
        box.createEl('p', { cls: can ? 'setting-item-description' : 'ai-organiser-plaud-warning', text: can ? t.inviteSends.replace('{recipient}', () => recipient) : this.say('meeting-invite-no-pictures') });
        const row = box.createDiv({ cls: 'ai-organiser-names-line' });
        if (can) button(row, t.inviteReadPicture, 'invite-read', () => { void this.read(); }, 'mod-cta').disabled = this.reading;
        button(row, t.inviteDropPicture, 'invite-drop', () => { this.generation++; this.dropPicture(); this.reading = false; this.problem = null; this.host.redraw(); });
    }

    private drawCheck(box: HTMLElement, button: (row: HTMLElement, text: string, control: string, onClick: () => void, cls?: string) => HTMLButtonElement): void {
        const t = this.t;
        const rows = this.matches();
        box.createEl('h5', { text: t.inviteCheck });
        const list = box.createDiv({ cls: 'ai-organiser-names-invite-list', attr: { role: 'list' } });
        const read = this.host.invite().pending.length + this.host.invite().invited.length;
        if (read < this.stated) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: t.inviteShort.replace('{stated}', String(this.stated)).replace('{read}', String(read)) });
        rows.forEach(({ name, match, response }, i) => {
            const row = list.createDiv({ cls: 'ai-organiser-names-line', attr: { role: 'listitem' } });
            row.createEl('strong', { text: name });
            const says = match.kind === 'kept' ? t.inviteKept.replace('{name}', () => match.person.name)
                : match.kind === 'surname' ? t.inviteSurname.replace('{name}', () => match.person.name)
                    : match.kind === 'question' ? t.inviteWho : t.inviteNew;
            row.createSpan({ cls: 'ai-organiser-text-muted', text: response ? `${says} · ${this.sayResponse(response)}` : says });
            const option = (value: string, text: string, control: string): void => {
                const on = this.answers.get(name) === value;
                const b = button(row, text, `invite-${i}-${control}`, () => { if (on) this.answers.delete(name); else this.answers.set(name, value); this.host.redraw(); });
                b.setAttribute('aria-pressed', String(on));
                b.setAttribute('aria-label', `${text}: ${name}`);
            };
            if (match.kind === 'surname') { option('surname', t.inviteAddSurname, 'surname'); option('new', t.inviteSomeoneElse, 'new'); }
            if (match.kind === 'question') { for (const p of match.options) option(p.id, p.name, p.id); option('new', t.inviteNewPerson, 'new'); }
            const out = row.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'data-control': `invite-${i}-out`, 'aria-label': t.inviteLeaveOut.replace('{name}', () => name) } });
            setIcon(out, 'x');
            out.addEventListener('click', () => {
                const invite = this.host.invite();
                this.answers.delete(name);
                this.host.changed({ ...invite, pending: invite.pending.filter((p) => p.name !== name) });
            });
        });
        if (this.host.invite().invited.length >= MAX_INVITED) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: plural(t.inviteFull, rows.length).replace('{most}', String(MAX_INVITED)) });
        const open = rows.some((r) => this.unanswered(r.match, r.name));
        if (open) box.createEl('p', { cls: 'setting-item-description', text: t.inviteAnswerFirst });
        const actions = box.createDiv({ cls: 'ai-organiser-names-line' });
        button(actions, t.inviteUse, 'invite-use', () => { void this.use(); }, 'mod-cta').disabled = open || this.saving || this.names.health().readOnly;
        button(actions, t.inviteDiscard, 'invite-discard', () => { this.answers.clear(); this.host.changed({ ...this.host.invite(), pending: [] }); });
    }
}
