/**
 * Who was there: one window for every meeting that waits for names, and for a finished note. It holds only what the person has chosen so
 * far; every rule and every write is in `MeetingNamesService`. Closing it decides nothing. No number about a person is shown.
 */
import { jobNotice, markJob } from '../components/jobNotice';
import { App, Modal, Notice, Platform, Scope, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { MeetingNamesService, upToDateText, type AnswerValue, type AnswerView, type Corrected, type NamesRow, type NamesView, type NextStep, type SpeakerView } from '../../services/meetingPipeline/people/meetingNamesService';
import type { ActionMove, ActionPlan, RelabelRequest, SpeakerNames } from '../../services/meetingPipeline/people/relabelActions';
import { ACTIONS_CHANGED } from '../../services/meetingPipeline/meetingActionsService';
import { sameNameKey } from '../../services/meetingPipeline/people/meetingPeople';
import type { MeetingId } from '../../services/meetingPipeline/people/peopleFile';
import { formatClock } from '../../services/meetingPipeline/transcriptFile';
import { listen } from '../utils/domUtils';
import { PeopleChips, chosen, typed, type Choice, type PeopleEditing } from '../components/PeopleChips';
import { SpeakerNameField, nameFieldControl } from '../components/SpeakerNameField';
import { InvitePanel, chosenAs, inviteChoices } from '../components/InvitePanel';
import { loadInvite, noInvite, saveInvite, type Invite } from '../../services/meetingPipeline/people/inviteStore';
import { noticeWithAction } from '../../utils/noticeUtils';
import { playSample, renderSampleButton, sampleUrl } from '../components/playSample';
import { confirmWithModal } from './ConfirmationModal';
import { cleanAfterNaming } from '../recordingCleanupFlow';
import { JoinSection } from '../components/JoinSection';
import { openMeetingDocuments, type MeetingDocumentsOptions } from './MeetingDocumentsModal';
import { addCallTranscriptOn, meetingDocumentsOn } from '../../services/plaudImport/plaudGate';
import type { Result } from '../../core/result';
import type { ConfirmPlan } from '../../services/meetingPipeline/confirmPlan';
import { openActionsWith } from '../../services/meetingPipeline/noteSpelling';
import { PLAN_CHANGED } from '../../services/meetingPipeline/processingRuntime';
import { AddedTranscriptPanel, type PanelState, type RememberState } from '../components/AddedTranscriptPanel';
import { maybeSame, namedByPart } from '../../services/meetingPipeline/addedEvidence';
import { ADD_CANCELLED, type SourcePick } from '../../services/meetingPipeline/addedSources';
import { madeFromTranscript } from '../../services/meetingPipeline/callPorts';
import type { AddedState, CallTranscripts } from '../../services/meetingPipeline/callTranscripts';
import { AddTranscriptModal } from './AddTranscriptModal';
import { describeShortDay } from '../../services/rhythm/bringBackOn';
import { whenReviewOpens } from '../reviewEvents';
import { titleWithoutDay } from '../../utils/dateInTitle';
import { unnamedLabels, joinLabels } from '../../services/meetingPipeline/people/unnamedLabels';
import { nameContainer } from '../utils/domUtils';
import { suggestName, type NameOption } from '../../services/meetingPipeline/people/suggestName';
import { DRAFT_KEY, clearDraft, loadDraft, saveDraft, type DraftPorts, type DraftPerson } from './meetingNamesDraft';

/** The rows this window can do something with; the others only say what they wait for. */
const ACTIONABLE: ReadonlySet<NamesRow['state']> = new Set(['waiting', 'answer-missing', 'two-answers', 'without-names', 'rewrite', 'note-missing']);

export class MeetingNamesModal extends Modal {
    private readonly cleanups: Array<() => void> = [];
    private parts: Array<() => void> = [];
    private closed = false;
    private busy = false;
    private queue: MeetingId[] = [];
    private at = 0;
    private joins: { id: string; section: JoinSection } | null = null;
    private done = 0;
    /** Meetings whose names were settled in this window: nothing of them is kept as a draft */
    private readonly settled = new Set<string>();
    private view: NamesView | null = null;
    private error: string | null = null;
    private problem: string | null = null;
    private reload: number | null = null;

    // What the person has chosen for the meeting that is shown
    private slots = new Map<string, Choice>();
    /** Only those the person said were there without a speaker; whoever has a speaker is present for as long as they have one (`present`) */
    private ticked = new Map<string, Choice>();
    private selected: string | null = null;
    private folder: string | null = null;
    private readonly people: PeopleChips;
    private readonly field: SpeakerNameField;
    /** Whose actions stand under a heading, and whose an action of two speakers is, as far as the person said so */
    private headings = new Map<string, string>();
    private actionOf = new Map<string, string>();
    /** Actions the person leaves with who has them now */
    private staying = new Set<string>();
    /** Actions the person gives to the new person although whoever has them now may be right */
    private taken = new Set<string>();

    /** What the transcript of the call itself says, and what was ticked of it */
    private added: AddedState | null = null;
    private addedError: string | null = null;
    /** Keep the ticked spellings for later meetings, and which of the wrong ones are always corrected */
    private remember = false;
    private always = new Set<string>();
    /** Two kept people who may be one: asked after Confirm, before the next meeting */
    private doubles: Array<{ from: { id: string; name: string }; into: { id: string; name: string } }> = [];
    private readonly twoPeople = new Set<string>();
    private saved = '';
    /** The next step of the meeting whose names were just saved: its actions */
    private offer: { path: string; title: string; count: number } | null = null;
    private comparing: AbortController | null = null;
    /** What Confirm does to the finished note, as the window says it; null: it says nothing about it */
    private ahead: ConfirmPlan | null = null;
    private asked = 0;
    /** It is being worked out for what is chosen now: Confirm waits for it */
    private looking = false;
    private drawAhead: (() => void) | null = null;
    private refocus: (() => void) | null = null;
    private readonly panel: AddedTranscriptPanel;
    /** Who is on the invite of the meeting shown */
    private invite: Invite = noInvite();
    private readonly invites: InvitePanel;

    private body!: HTMLElement;
    private live!: HTMLElement;
    private audio!: HTMLAudioElement;
    private audioUrl: string | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly names: MeetingNamesService, private readonly only: MeetingId | null = null, private addFirst: boolean | SourcePick = false) {
        super(app);
        this.panel = new AddedTranscriptPanel(plugin.t.callTranscript, {
            add: () => this.chooseTranscript(),
            remove: (key) => { void this.compare((id, calls, signal) => (this.added ? calls.remove(id, key, this.added, signal) : calls.open(id, signal))); },
            use: (label, name) => { this.selected = label; this.pick(this.known(name)); },
            useAll: () => this.useAllClear(),
            replaceAll: () => this.replaceNames(),
            pick: (name) => this.pick(this.known(name)),
            openNote: (path) => { void this.app.workspace.openLinkText(path, '', 'window'); },
            remember: (on) => { this.remember = on; },
            always: (from, on) => { for (const f of from === null ? this.rememberable(true).rows.flatMap((r) => (r.state === 'free' ? r.from : [])) : [from]) if (on) this.always.add(f); else this.always.delete(f); },
            redraw: () => this.render(),
        });
        this.people = new PeopleChips(names, plugin.t.meetingNames, (k) => this.isPresent(k), (c) => this.pick(c), this.editing());
        this.field = new SpeakerNameField(plugin.t.meetingNames, {
            search: (text) => this.people.search(text),
            pick: (c, typing) => { if (this.busy) return false; this.pick(c, typing ? 'typed' : 'clicked'); return true; },
            say: (text) => this.live.setText(text),
            holdEscape: (first) => this.holdEscape(first),
        });
        this.invites = new InvitePanel(plugin, names, {
            invite: () => this.invite,
            changed: (next) => {
                this.invite = next;
                this.keepInvite();
                this.showInvited();
                if (!this.busy) this.render();
            },
            redraw: () => { if (!this.busy) this.render(); },
            renamed: (id, name) => { this.follow(id, chosen({ id, name })); this.people.sort(this.folder, this.present()); },
            say: (text) => this.live.setText(text),
        });
    }

    /** Obsidian hears Escape before a field does and closes the window, so a field with something to clear is asked first. */
    private holdEscape(first: () => boolean): () => void {
        const scope = new Scope(this.scope);
        scope.register([], 'Escape', (e) => {
            if (e.isComposing) return;
            if (!first()) this.close();
            return false;
        });
        this.app.keymap.pushScope(scope);
        return () => this.app.keymap.popScope(scope);
    }

    private showInvited(): void {
        const invited = inviteChoices(this.names, this.invite.invited);
        for (const c of invited) this.people.keep(c);
        this.people.setInvited(invited, () => {
            for (const c of invited) if (!c.declined && !this.isPresent(c.key)) this.ticked.set(c.key, c);
            this.live.setText(invited.map((c) => this.sayPresent(c)).join('. '));
            this.render();
        });
    }

    private draftPorts(): DraftPorts {
        const app = this.app as App & { loadLocalStorage?: (k: string) => unknown; saveLocalStorage?: (k: string, v: unknown) => void };
        return { load: () => app.loadLocalStorage?.(DRAFT_KEY) ?? null, save: (v) => app.saveLocalStorage?.(DRAFT_KEY, v), now: () => Date.now() };
    }

    /** Closing without Confirm or Skip keeps what was chosen, on this computer only, for when the meeting is opened again. */
    private keepDraft(): void {
        const v = this.view;
        if (!v || v.readOnly || this.settled.has(v.meetingId) || !v.basis.speakersSha256) return;
        // Exactly what was answered before is not a draft.
        const saved = v.current;
        const same = (x: Choice, id: string | undefined): boolean => id !== undefined && x.key === `id:${id}`;
        if (saved && this.slots.size === saved.labels.filter((l) => l.personId !== undefined).length && [...this.slots].every(([l, c]) => saved.labels.some((x) => x.label === l && same(c, x.personId)))
            && this.ticked.size === 0 && saved.present.every((p) => this.present().some((c) => same(c, p.id))) && this.present().length === saved.present.length) { clearDraft(this.draftPorts(), v.meetingId); return; }
        // Nothing chosen and nothing answered before is nothing to keep; nothing chosen over an answer is a choice, and is kept.
        if (!saved && this.slots.size === 0 && this.ticked.size === 0) { clearDraft(this.draftPorts(), v.meetingId); return; }
        const one = (c: Choice): DraftPerson => ('id' in c.ref ? { id: c.ref.id, name: c.name } : { name: c.name });
        if (!saveDraft(this.draftPorts(), v.meetingId, v.basis.speakersSha256, [...this.slots].map(([l, c]) => [l, one(c)]), [...this.ticked.values()].map(one))) new Notice(this.t.draftNotKept, 6000);
    }

    private keepInvite(): void {
        if (this.view && !saveInvite(this.app, this.view.meetingId, this.invite)) new Notice(this.t.draftNotKept, 6000);
    }

    /** The draft of this meeting, when the speakers are the same. People removed since are left out; renamed ones carry their new name. */
    private restoreDraft(v: NamesView): void {
        if (!v.basis.speakersSha256) return;
        const d = loadDraft(this.draftPorts(), v.meetingId, v.basis.speakersSha256);
        if (!d) return;
        // The draft is what the window looked like when it was closed: a cleared assignment stays cleared.
        this.slots = new Map();
        this.ticked = new Map();
        const c = this.names.store.get();
        const back = (x: DraftPerson): Choice | null => {
            if (x.id === undefined) return typed(x.name);
            const id = c.finalId(x.id);
            const p = id ? c.people.get(id) : undefined;
            return p ? chosenAs(p, x.name) : null;
        };
        const labels = new Set(v.speakers.map((s) => s.label));
        for (const [label, x] of d.slots) { const k = back(x); if (k && labels.has(label)) this.slots.set(label, k); }
        for (const x of d.ticked) { const k = back(x); if (k) this.ticked.set(k.key, k); }
        for (const k of this.slots.values()) this.ticked.delete(k.key);
    }

    /** Rename, merge and remove from the people list: the window's own choices follow the person. */
    private editing(): PeopleEditing {
        return {
            canEdit: () => !this.names.health().readOnly && !this.busy,
            toggled: () => this.render(),
            rename: async (id, name) => {
                const was = this.names.people(null).find((p) => p.id === id)?.name ?? name;
                const r = await this.names.renameOrMerge(id, name);
                if (!r.ok) return this.say(r.error);
                this.follow(id, chosen(r.value));
                this.people.sort(this.folder, this.present());
                this.live.setText((r.value.merged ? this.t.mergedLive : this.t.renamedLive).replace('{old}', () => was).replace('{name}', () => r.value.name));
                this.render();
                return null;
            },
            remove: async (id) => {
                const p = this.names.people(null).find((x) => x.id === id);
                if (!p || !(await confirmWithModal(this.plugin, this.t.removeTitle.replace('{name}', () => p.name), this.t.removeAsk.replace('{name}', () => p.name))) || this.closed) return null;
                const r = await this.names.removePerson(id);
                if (!r.ok) return this.say(r.error);
                for (const [l, c] of [...this.slots]) if (c.key === `id:${id}`) this.slots.delete(l);
                this.ticked.delete(`id:${id}`);
                // Someone removed is not offered again from the invite either.
                this.invite = { ...this.invite, invited: this.invite.invited.filter((i) => i.id !== id && sameNameKey(i.name) !== sameNameKey(p.name)) };
                this.keepInvite();
                this.showInvited();
                this.people.sort(this.folder, this.present());
                this.live.setText(this.t.removedLive.replace('{name}', () => p.name));
                this.render();
                return null;
            },
            removeSeen: async (name) => {
                const r = await this.names.removeSeen(name);
                if (!r.ok) return this.say(r.error);
                this.ticked.delete(typed(name).key);
                for (const [l, c] of [...this.slots]) if (c.key === typed(name).key) this.slots.delete(l);
                this.people.sort(this.folder, this.present());
                this.live.setText(this.t.removedLive.replace('{name}', () => name));
                this.render();
                return null;
            },
        };
    }

    /** The person with this id is `to` now (a new spelling, or another person after a merge): slots and ticks follow. */
    private follow(id: string, to: Choice): void {
        const key = `id:${id}`;
        for (const [l, c] of [...this.slots]) if (c.key === key) this.slots.set(l, to);
        if (this.ticked.delete(key)) this.ticked.set(to.key, to);
        for (const [k, c] of [...this.ticked]) if (c.key === to.key && k !== to.key) { this.ticked.delete(k); this.ticked.set(to.key, to); }
    }

    private get t(): AIOrganiserPlugin['t']['meetingNames'] { return this.plugin.t.meetingNames; }
    private say(code: string): string { return formatGuidance(describeError(this.plugin.t, code)); }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-names');
        this.setTitle(this.t.title);
        markJob(this.titleEl, 'nameSpeakers');
        this.live = this.contentEl.createDiv({ cls: 'ai-organiser-plaud-status', attr: { 'aria-live': 'polite', role: 'status' } });
        this.body = this.contentEl.createDiv();
        // Outside the part that is drawn again, so a sample goes on playing while a name is clicked.
        this.audio = this.contentEl.createEl('audio', { attr: { preload: 'none' } });
        this.cleanups.push(this.names.store.subscribe(() => this.reloadSoon()));
        this.cleanups.push(listen(this.modalEl, 'paste', (e) => { if (this.view && this.invites.takePicture(e.clipboardData)) e.preventDefault(); }));
        this.queue = this.only !== null ? [this.only] : this.names.list().filter((r) => ACTIONABLE.has(r.state)).map((r) => r.meetingId);
        void this.show();
    }

    onClose(): void {
        this.closed = true;
        this.invites.keepTyped();
        this.invites.reset();
        this.keepDraft();
        this.comparing?.abort();
        if (this.reload !== null) window.clearTimeout(this.reload);
        this.audio.pause();
        for (const c of [...this.parts.splice(0), ...this.cleanups.splice(0)]) c();
        this.contentEl.empty();
    }

    // ---- which meeting -----------------------------------------------------------------------------------------------------------

    private async show(): Promise<void> {
        this.invites.keepTyped();
        this.invites.reset();
        this.view = null;
        this.error = null;
        this.problem = null;
        this.comparing?.abort();
        this.comparing = null;
        this.added = null;
        this.addedError = null;
        this.ahead = null;
        this.audio.pause();
        this.audioUrl = null;
        if (this.at >= this.queue.length) { this.render(); return; }
        this.body.empty();
        this.body.createEl('p', { text: this.t.opening });
        const r = await this.load(true);
        if (this.closed) return;
        if (r) this.begin(r);
        this.render();
        const adds = r !== null && this.canAdd();
        if (r) this.focusFirst(adds);
        if (!adds) return;
        await this.compare((id, calls, signal) => calls.open(id, signal));
        const first = this.addFirst;
        if (this.closed || this.addedError !== null) return;
        // Chosen before the window opened: a failure is shown here.
        if (typeof first === 'object') { const before = this.added; await this.compare((id, calls, signal) => calls.add(id, first, before, signal)); } else if (first && this.added === null) this.chooseTranscript();
        this.addFirst = false;
    }

    /** On the field of the chosen speaker, but on a phone only on the speaker, so that no keyboard opens by itself. Without speakers the first thing to do is finding a person, unless what was found in an added transcript stands at the top. */
    private focusFirst(adds: boolean): void {
        const chosenSpeaker = this.body.querySelector<HTMLInputElement>('[role="radiogroup"] input:checked');
        if (chosenSpeaker && this.focusField()) { this.contentEl.ownerDocument.activeElement?.scrollIntoView?.({ block: 'nearest' }); return; }
        if (chosenSpeaker) chosenSpeaker.focus({ preventScroll: true }); else if (!adds) this.people.focus();
    }

    // ---- the transcript of the call itself -----------------------------------------------------------------------------------------

    /** While the setting is on, for a note that was not itself made from such a transcript. */
    private canAdd(): boolean {
        const path = addCallTranscriptOn(this.plugin.settings) ? this.names.notePathOf(this.queue[this.at]) : null;
        const file = path === null ? null : this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile && !madeFromTranscript(this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined);
    }

    /** Work on what was added. Later work, another meeting or closing the window makes the result void. Gives the code of a failure. */
    private async compare(work: (id: MeetingId, calls: CallTranscripts, signal: AbortSignal) => Promise<Result<AddedState | null>>): Promise<string | null> {
        const calls = this.plugin.plaudImport?.calls;
        if (!calls) return 'plaud-needs-reload';
        this.comparing?.abort();
        const stop = new AbortController();
        this.comparing = stop;
        if (!this.busy) this.render();
        const r = await work(this.queue[this.at], calls, stop.signal);
        if (this.closed || this.comparing !== stop) return ADD_CANCELLED;
        this.comparing = null;
        this.addedError = r.ok ? null : r.error;
        if (r.ok) this.added = r.value;
        if (this.view && !this.busy) this.render();
        return r.ok ? null : r.error;
    }

    private chooseTranscript(): void {
        const calls = this.plugin.plaudImport?.calls;
        const v = this.view;
        if (!calls || !v) return;
        const first = this.addFirst === true;
        new AddTranscriptModal(this.app, this.plugin, {
            title: this.plugin.t.callTranscript.title,
            candidates: calls.candidates(v.meetingId, v.recorded),
            run: async (pick, _about, signal) => {
                const before = this.added;
                const code = await this.compare((id, c, stopped) => {
                    const both = new AbortController();
                    for (const s of [signal, stopped]) { if (s.aborted) both.abort(); s.addEventListener('abort', () => both.abort(), { once: true }); }
                    return c.add(id, pick, before, both.signal);
                });
                // The reason is shown where the person chooses; what was there before stays.
                if (code !== null) { this.addedError = null; if (!this.closed && this.view && !this.busy) this.render(); }
                return code;
            },
            // Opened only to add one, and nothing was added: there is nothing to see here.
            closed: (done) => { if (first && !done && !this.closed) this.close(); },
        }).open();
    }

    /** The recording's transcript or the file is another one than was compared: compare again, as it is now. */
    private async compareAgain(): Promise<void> {
        const before = this.added;
        if (!before) return;
        await this.compare(async (id, calls, signal) => {
            const now = await calls.open(id, signal);
            if (!now.ok || (now.value?.opened ?? null) !== before.opened) return now;
            return calls.again(id, before, signal);
        });
    }

    /** A person by the name in the call: who is kept under it, or who was named for this meeting by a part of it */
    private known(name: string): Choice {
        const invited = this.invite.invited.length > 0 ? this.suggestFor(name) : null;
        if (invited?.kind === 'one' && invited.sure) return this.choiceOf(invited);
        // Several on the invite fit: no kept person is taken for one of them by the first name alone.
        const p = invited?.kind === 'which' ? undefined : this.names.knownAs(name);
        if (p) return chosen(p);
        const there = [...(this.view?.current?.present ?? []), ...(this.view?.current?.labels ?? []).flatMap((l) => (l.personId === undefined ? [] : [{ id: l.personId, name: l.name }]))];
        const e = this.added?.evidence;
        const part = e && namedByPart(name, there.map((x) => x.name), [...new Set([...e.speakers.flatMap((h) => h.names), ...e.alsoSpoke])]);
        const one = there.find((x) => x.name === part);
        return one ? chosen(one) : typed(name);
    }
    private suggestFor(heard: string): ReturnType<typeof suggestName> { return suggestName(heard, this.invite.invited, this.names.store.get()); }
    private choiceOf({ name, personId }: NameOption): Choice {
        const p = personId === undefined ? undefined : this.names.store.get().people.get(personId);
        return p ? chosenAs(p, name) : typed(name);
    }
    /** False for a first name that several on the invite have: it is not filled in by itself. */
    private usable(name: string): boolean { return this.invite.invited.length === 0 || this.suggestFor(name)?.kind !== 'which' || this.known(name).key.startsWith('id:'); }
    /** The name to fill in for a speaker without asking: from the added transcript, else the guess. Null: nothing is sure. */
    private sureName(s: SpeakerView): string | null {
        const clear = this.clearNames().get(s.label);
        const heard = clear ?? (this.guessCounts(s.label) ? s.suggested?.heard : undefined);
        if (heard === undefined) return null;
        const found = this.suggestFor(heard);
        if (clear !== undefined && this.invite.invited.length === 0) return this.usable(clear) || found?.kind !== 'which' ? clear : null;
        return found?.kind === 'one' && found.sure ? found.name : null;
    }
    /** Speakers whose name is another one than the call's own transcript clearly gives them */
    private otherNames(): Array<{ label: string; was: string; now: Choice }> {
        return [...this.clearNames()].filter(([, name]) => this.usable(name)).flatMap(([label, name]) => {
            const was = this.slots.get(label);
            const now = this.known(name);
            return !was || was.key === now.key || sameNameKey(was.name) === sameNameKey(now.name) ? [] : [{ label, was: was.name, now }];
        });
    }
    /** Every clear name, also where another one stood. Who stood there was in the meeting all the same, unless it is the same name spelled another way. */
    private replaceNames(): void {
        const before = [...this.slots.values()];
        const clear = [...this.clearNames()].filter(([, name]) => this.usable(name)).map(([label, name]) => [label, this.known(name)] as const);
        for (const [label, c] of clear) { this.slots.set(label, c); this.people.keep(c); }
        const placed = new Set(clear.map(([, c]) => c.key));
        // A speaker who is several people, named as somebody whose own place is now known.
        for (const h of this.added?.evidence.speakers ?? []) {
            const c = this.slots.get(h.label);
            if (h.verdict === 'mixed' && c && placed.has(c.key) && !h.names.some((n) => this.known(n).key === c.key)) this.slots.delete(h.label);
        }
        for (const c of before) if (!this.isPresent(c.key) && !clear.some(([, now]) => maybeSame(now.name, c.name))) this.ticked.set(c.key, c);
        this.showFilled();
    }
    /** After names were filled in at once: the next click on a person names a speaker that is still without one. */
    private showFilled(): void {
        this.selected = this.view?.readOnly ? null : this.view?.speakers.find((s) => !this.slots.has(s.label))?.label ?? null;
        this.live.setText([...this.slots].map(([label, c]) => `${label}: ${c.name}`).join('. '));
        this.render();
    }
    /** Only speakers that have no name yet. */
    private useAllClear(): void { this.fillIn(this.clearNames()); }
    private fillIn(names: Iterable<readonly [string, string]>): void {
        for (const [label, name] of names) {
            if (this.slots.has(label) || !this.usable(name)) continue;
            const c = this.known(name);
            this.slots.set(label, c);
            this.people.keep(c);
        }
        this.showFilled();
    }
    private panelState(v: NamesView): PanelState { return { added: this.added, comparing: this.comparing !== null, error: this.addedError, here: v.here, finished: v.finished, remember: this.rememberState(), slots: this.slots, others: this.otherNames().map(({ label, was, now }) => ({ label, was, now: now.name })) }; }
    /** The spellings ticked for the whole meeting, against the corrections list as it is now */
    private rememberable(all = false): ReturnType<MeetingNamesService['rememberable']> {
        const fixes = (this.added?.evidence.fixes ?? []).filter((f) => f.on).map((f) => f.fix);
        return this.names.rememberable(fixes, all ? new Set(fixes.map((f) => f.from)) : this.always, this.present().map((c) => c.name));
    }
    private rememberState(): RememberState | null {
        const { rows, lines } = this.rememberable(true);
        return lines.length === 0 ? null : { on: this.remember, rows, always: this.always, wordsAreSent: this.names.wordsAreSent() };
    }
    /** Our label with the one name the call's own transcript gives it */
    private clearNames(): Map<string, string> { return new Map((this.added?.evidence.speakers ?? []).flatMap((h) => (h.verdict === 'clear' && h.names[0] !== undefined ? [[h.label, h.names[0]] as const] : []))); }
    /** What the model guessed counts only where the call's own transcript has nothing to say. */
    private guessCounts(label: string): boolean { const h = this.added?.evidence.speakers.find((x) => x.label === label); return h === undefined || h.verdict === 'little'; }

    /** `first`: there is nothing to show yet, so a failure is what the window shows. Later, what is there stays. */
    private async load(first = false): Promise<NamesView | null> {
        try {
            const r = await this.names.open(this.queue[this.at]);
            if (!r.ok) { if (first) this.error = r.error; return null; }
            return r.value;
        } catch (e) {
            logger.warn('MeetingPipeline', 'A meeting could not be opened for naming', e);
            if (first) this.error = 'unknown';
            return null;
        }
    }

    /** The same meeting again. With other speakers the names no longer belong to the labels; who was there still holds. */
    private take(v: NamesView): void {
        if (this.view === null || v.basis.speakersSha256 === this.view.basis.speakersSha256) { this.view = v; return; }
        const there = this.present();
        this.begin(v);
        for (const c of there) this.ticked.set(c.key, c);
        this.people.sort(this.folder, this.present());
        this.problem = 'meeting-names-transcript-changed';
        void this.compareAgain();
    }

    /** Start with what was answered before; nothing else is filled in. */
    private begin(v: NamesView): void {
        this.view = v;
        this.slots = new Map();
        this.ticked = new Map();
        this.folder = v.folder;
        this.headings = new Map();
        this.actionOf = new Map();
        this.staying = new Set();
        this.taken = new Set();
        this.remember = false;
        this.always = new Set();
        this.people.clearFilter();
        this.field.reset();
        for (const p of v.current?.present ?? []) this.ticked.set(`id:${p.id}`, chosen(p));
        for (const l of v.current?.labels ?? []) {
            // Names that were only suggested before are not turned into people by opening the window.
            if (l.personId === undefined) continue;
            const p = this.names.store.get().people.get(l.personId);
            const c = p ? chosenAs(p, l.name) : chosen({ id: l.personId, name: l.name });
            this.slots.set(l.label, c);
            // A saved answer lists its speakers as present too. That is not the person saying so apart from the speaker.
            this.ticked.delete(c.key);
        }
        this.restoreDraft(v);
        // An action that did not follow these names before was left where it is: moving it now has to be chosen.
        if (this.canAdd()) this.staying = new Set(this.names.planActions(v, v.current?.labels ?? [], this.choices())?.moves.map((m) => m.id) ?? []);
        this.people.sort(v.folder, this.present());
        this.invite = loadInvite(this.app, v.meetingId);
        this.showInvited();
        // The first speaker without a name; after a name the next one (see pick).
        this.selected = v.readOnly ? null : v.speakers.find((s) => !this.slots.has(s.label))?.label ?? null;
        const file = v.audioPath === null ? null : this.app.vault.getAbstractFileByPath(v.audioPath);
        this.audioUrl = file instanceof TFile ? this.app.vault.getResourcePath(file) : null;
    }

    /** Something arrived while the window is open: show it, and keep what the person has chosen. */
    private reloadSoon(): void {
        if (this.reload !== null || this.closed) return;
        this.reload = window.setTimeout(() => {
            this.reload = null;
            if (this.closed || this.busy || !this.view) return;
            const id = this.view.meetingId;
            void this.load().then((v) => {
                if (this.closed || this.busy || !this.view || this.view.meetingId !== id || !v) return;
                this.take(v);
                this.render();
            });
        }, 300);
    }

    private next(text?: string): void {
        this.at++;
        if (text !== undefined) this.live.setText(text);
        if (this.at >= this.queue.length && (this.only !== null || this.done > 0)) { this.close(); return; }
        void this.show();
    }

    // ---- what the person does ------------------------------------------------------------------------------------------------------

    /** `says`: what is going on, beside the button that was pressed, for work that takes more than a moment. */
    private async act(work: () => Promise<void>, says?: { at: HTMLElement; text: string }): Promise<void> {
        if (this.busy || this.closed) return;
        this.busy = true;
        this.problem = null;
        this.body.setAttribute('aria-busy', 'true');
        for (const b of Array.from(this.body.querySelectorAll('button'))) b.disabled = true;
        if (says) { says.at.setText(says.text); this.live.setText(says.text); }
        try { await work(); } catch (e) {
            logger.warn('MeetingPipeline', 'A naming step failed', e);
            this.problem = 'unknown';
        } finally {
            this.busy = false;
            this.body.removeAttribute('aria-busy');
        }
        if (this.closed || !this.view) return;
        this.render();
        // Most buttons stand at the end of a long window, what went wrong at its start.
        if (this.problem !== null) this.body.querySelector('[role="alert"]')?.scrollIntoView({ block: 'center' });
    }

    private chosenValue(): AnswerValue { return { present: this.present().map((c) => c.ref), labels: [...this.slots].map(([label, c]) => ({ label, person: c.ref })) }; }
    /** What Confirm would do with what is chosen now. Nothing is stored or sent for it. */
    private async planNow(): Promise<ConfirmPlan | null> {
        const [v, added] = [this.view, this.added];
        const change = v && added ? this.plugin.plaudImport?.calls.change(v.meetingId, added) : undefined;
        return v && added && change ? this.names.planOf(v, this.chosenValue(), change, added.applied) : null;
    }
    /** After each drawing: say it beside Confirm. Until it is known, what stood there stays. */
    private async lookAhead(): Promise<void> {
        const mine = ++this.asked;
        const plan = await this.planNow().catch((e: unknown) => { logger.warn('MeetingPipeline', 'It could not be told what Confirm does', e); return null; });
        if (mine !== this.asked || this.closed) return;
        this.looking = false;
        if (!this.busy) this.ahead = plan;
        this.drawAhead?.();
        this.refocus?.();
    }

    /** `again`: write the summary again, also when correcting words would do */
    private async answer(kind: 'named' | 'labels' | 'suggested', value: AnswerValue, again = false): Promise<void> {
        const v = this.view;
        if (!v) return;
        await this.act(async () => {
            const names = kind === 'suggested' ? value.labels.map((l) => ({ label: l.label, name: 'name' in l.person ? l.person.name : l.label })) : kind === 'named' ? this.chosenNames() : [];
            // Skip says nothing about what was added, so it leaves it as it was.
            const change = this.added && v.here && kind !== 'labels' ? this.plugin.plaudImport?.calls.change(v.meetingId, this.added) : undefined;
            // What the window says is what happens: a summary that nobody expects is not made.
            let said = kind === 'named' && !again && change ? this.ahead : null;
            if (kind === 'named' && !again && change && said?.do !== 'rewrite') {
                // Also when it could not be told before: then the window says it now, and the person confirms that.
                const now = await this.planNow();
                if (now?.do === 'rewrite') { this.ahead = now; this.problem = PLAN_CHANGED; return; }
                said ??= now;
            }
            const r = await this.names.answer(v.meetingId, kind, value, v.basis, change);
            // Only after the answer is safe, and nothing waits for it: what is not remembered is offered again next time.
            if (r.ok && change && this.remember && !(await this.names.remember(change.next?.fixes ?? [], this.always, this.present().map((c) => c.name))).ok) new Notice(this.plugin.t.callTranscript.notRemembered, 9000);
            if (!r.ok) { await this.after({ ok: false, code: r.error }, v, names); return; }
            if (said && said.do !== 'rewrite' && r.value.next === 'rewrite-offered') { await this.after({ ok: false, code: PLAN_CHANGED }, v, names); return; }
            if (again && v.finished) { await this.after({ ok: true, next: 'rewrite-offered', summaryToo: true }, v, names); return; }
            if (r.value.next !== 'done' || (r.value.plan ?? said)?.do !== 'correct') { await this.after({ ok: true, ...r.value }, v, names); return; }
            const done = await this.names.correctNote(v.meetingId);
            await this.after(done.ok ? { ok: true, next: 'done', corrected: done.value } : { ok: false, code: done.error }, v, names);
        });
    }
    private sayCorrected(c: Corrected): string {
        const t = this.plugin.t.callTranscript;
        return [c.words > 0 ? plural(t.corrected, c.words) : t.correctedNone, ...(c.decidedLeft > 0 ? [plural(t.decidedKeep, c.decidedLeft)] : []), ...(c.left !== undefined ? [`${this.t.actionsLeft} ${this.say(c.left)}`] : [])].join(' ');
    }

    private async after(r: { ok: true; next: NextStep; summaryToo?: true; corrected?: Corrected } | { ok: false; code: string }, v: NamesView, names: SpeakerNames): Promise<void> {
        if (!r.ok) {
            // The choices stay. Other speakers, an answer from elsewhere, or this one stored while the note was not changed: look again.
            const now = await this.load();
            if (now) this.take(now);
            if (r.code !== 'meeting-names-answer-changed') await this.compareAgain();
            this.problem = r.code;
            return;
        }
        this.done++;
        this.settled.add(v.meetingId);
        clearDraft(this.draftPorts(), v.meetingId);
        saveInvite(this.app, v.meetingId, noInvite());
        const plan = this.planned(v, names, this.choices());
        let writing = r.next !== 'done';
        if (r.next === 'rewrite-offered') this.rewrite(v.meetingId, plan, false, r.summaryToo === true);
        // The same names, but actions that still stand under another one: only those are moved.
        else if (r.next === 'done' && plan && (plan.moves.length > 0 || (plan.learned.length > 0 && this.headings.size + this.actionOf.size > 0))) { writing = true; this.rewrite(v.meetingId, plan, true); }
        else void this.cleanRecording(v.meetingId);
        // Whether the note is being written again: then its own messages say what happens
        const remade = r.next === 'rewrite-offered' || (r.next === 'done' && writing);
        this.saved = r.corrected ? this.sayCorrected(r.corrected) : this.t.saved[r.next];
        if (r.corrected) jobNotice('nameSpeakers', this.saved, 9000);
        this.doubles = (this.added?.evidence.sources.length ?? 0) > 0 ? this.names.doublesOf(v.meetingId).filter((d) => !this.twoPeople.has(`${d.from.id} ${d.into.id}`)) : [];
        this.view = null;
        // Not while the note is being written: that message offers the review when it is done.
        if (!writing) this.offer = await this.actionsToReview(v.meetingId);
        // The window goes on or closes: said here, unless the corrected line, the remake or the offered review already says it
        if (!r.corrected && !remade && !this.offer) jobNotice('nameSpeakers', r.next === 'done' ? this.t.savedUnchanged : this.saved, 9000);
        if (this.closed) return;
        if (this.doubles.length === 0 && !this.offer) { this.next(this.saved); return; }
        // The next step says it itself
        this.live.setText(this.offer && this.doubles.length === 0 ? '' : this.saved);
        this.render();
    }

    private async onePerson(yes: boolean): Promise<void> {
        const d = this.doubles[0];
        await this.act(async () => {
            if (yes) { const r = await this.names.mergePeople(d.from.id, d.into.id); if (!r.ok) { this.problem = r.error; return; } } else this.twoPeople.add(`${d.from.id} ${d.into.id}`);
            this.doubles.shift();
        });
        if (this.closed) return;
        if (this.doubles.length > 0 || this.offer) this.render(); else this.next(this.saved);
    }

    /** The meeting's actions that wait for a decision; null when there are none, or they cannot be read. */
    private async actionsToReview(id: MeetingId): Promise<{ path: string; title: string; count: number } | null> {
        const service = this.plugin.meetingActions;
        const path = this.names.notePathOf(id);
        if (!service || path === null) return null;
        const model = await service.open();
        // No button then: the counter and the waiting page still list the meeting
        if (!model.ok) logger.warn('MeetingPipeline', `The actions could not be read for the next step (${model.error})`);
        const meeting = model.ok ? model.value.meetings.find((m) => m.notePath === path) : undefined;
        const count = meeting?.rows.filter((row) => row.state === 'open' && row.ownerKind !== 'other').length ?? 0;
        return meeting && count > 0 ? { path, title: meeting.title, count } : null;
    }

    private review(path: string): void {
        void import('../../commands/plaudImportCommands').then((m) => m.reviewMeetingActions(this.plugin, path));
    }

    private drawOffer(el: HTMLElement, offer: NonNullable<MeetingNamesModal['offer']>): void {
        el.createEl('h3', { text: this.t.savedTitle });
        el.createEl('p', { text: offer.title });
        const row = el.createDiv({ cls: 'modal-button-container' });
        markJob(this.button(row, plural(this.t.reviewNext, offer.count), 'review', () => { this.close(); this.review(offer.path); }, true), 'reviewActions');
        this.button(row, this.t.later, 'later', () => { this.offer = null; this.next(this.saved); });
    }

    private chosenNames(): SpeakerNames { return [...this.slots].map(([label, c]) => ({ label, name: c.name })); }
    /** What moves, without what the person left where it is. An action under another one goes where that one goes. */
    private planned(v: NamesView, names: SpeakerNames, choices: ReturnType<MeetingNamesModal['choices']>): ActionPlan | null {
        const plan = this.names.planActions(v, names, choices);
        return plan && { ...plan, moves: plan.moves.filter((m) => this.goes(m)) };
    }
    private goes(m: ActionMove): boolean { return m.doubt ? this.taken.has(m.id) : !this.staying.has(m.id); }
    private choices(): { headings: Map<string, string>; actions: Map<string, string> } { return { headings: this.headings, actions: this.actionOf }; }

    /** A note filed before its speakers were named has waited with its recording for this answer. */
    private cleanRecording(id: MeetingId): Promise<void> {
        return cleanAfterNaming(this.plugin, () => this.names.notePathOf(id));
    }

    /** The summary of a finished note made again in the background, with the actions that were shown as moving. */
    private rewrite(id: MeetingId, plan: ActionPlan | null, onlyActions = false, summaryToo = false): void {
        const { plugin, names, t } = this;
        const request: RelabelRequest | undefined = plan ? { moves: plan.moves, learned: plan.learned } : undefined;
        // It takes minutes: with call transcripts on, the message stays until the note is written.
        const stays = addCallTranscriptOn(plugin.settings);
        const notice = onlyActions ? null : new Notice(stays ? plugin.t.callTranscript.rewriting : t.rewriting, stays ? 0 : 6000);
        // The Review changes window waits for an answer: the message that the note is being written goes when it opens.
        const stopListening = whenReviewOpens(() => notice?.hide());
        void names.rewrite(id, request, summaryToo).finally(() => { stopListening(); if (stays) notice?.hide(); }).then((r) => {
            // After the note was written, or left as it was: the names are saved either way
            void this.cleanRecording(id);
            if (!r.ok) {
                const text = formatGuidance(describeError(plugin.t, r.error));
                if (r.error === ACTIONS_CHANGED) noticeWithAction(text, plugin.t.meetingPipeline.namesOpen, () => openMeetingNames(plugin, id)); else new Notice(text, 9000);
                return;
            }
            const said = r.value.leftOut ? plural(this.plugin.t.noteChanges.leftOutNotice, r.value.leftOut) : onlyActions ? t.actionsMoved : r.value.unchanged ? upToDateText(t, r.value.unchanged) : r.value.named ? `${t.rewritten} ${t.namesInKeptActions}` : t.rewritten;
            void this.actionsToReview(id).then((next) => { if (next) noticeWithAction(said, plural(t.reviewNext, next.count), () => this.review(next.path)); else new Notice(said, 9000); });
            const mp = plugin.t.meetingPipeline;
            if (r.value.bottomKept) new Notice(r.value.bottomKept === 'edited' ? mp.bottomLineEdited : mp.bottomLineUnchecked, 9000);
            if (r.value.left !== undefined && request && request.moves.length > 0) new Notice(`${t.actionsLeft} ${formatGuidance(describeError(plugin.t, r.value.left))}`, 9000);
        });
    }

    private confirm(): void {
        void this.answer('named', this.chosenValue());
    }

    private async skipAll(): Promise<void> {
        const rows = this.names.list().filter((r) => r.state === 'waiting');
        if (!(await confirmWithModal(this.plugin, this.t.skipAllTitle, plural(this.t.skipAllAsk, rows.length))) || this.closed) return;
        await this.act(async () => {
            const r = await this.names.skipAll(rows.map(({ meetingId, basis }) => ({ meetingId, basis })));
            if (!r.ok) { this.problem = r.error; return; }
            for (const { meetingId } of rows) { this.settled.add(meetingId); clearDraft(this.draftPorts(), meetingId); saveInvite(this.app, meetingId, noInvite()); }
            // One after the other: each may ask
            void rows.reduce((done, { meetingId }) => done.then(() => this.cleanRecording(meetingId)), Promise.resolve());
            new Notice(r.value.changed === 0 ? plural(this.t.skippedAll, r.value.skipped)
                : this.t.skippedSome.replace('{done}', String(r.value.skipped)).replace('{all}', String(rows.length)).replace('{left}', String(r.value.changed)) + (r.value.stopped === undefined ? '' : ` ${this.say(r.value.stopped)}`), 8000);
            this.close();
        });
    }

    /** Everyone who was there, each once: who has a speaker, and who was ticked without one. */
    private present(): Choice[] { return [...new Map([...this.slots.values(), ...this.ticked.values()].map((c) => [c.key, c])).values()]; }
    private isPresent(key: string): boolean { return this.ticked.has(key) || [...this.slots.values()].some((c) => c.key === key); }
    private sayPresent(c: Choice): string { return `${c.name}: ${this.isPresent(c.key) ? this.t.present : this.t.notPresent}`; }

    private clear(label: string): void {
        const was = this.slots.get(label);
        this.slots.delete(label);
        this.selected = label;
        if (was) this.live.setText(this.sayPresent(was));
        this.render();
    }

    /** A click on a person: the chosen speaker, and so present. Without one: only present. A speaker named for the first time hands on to the next one without a name; the window says where a click goes. `at`: chosen in the field at the speaker, which never takes a name away and always goes on. */
    private pick({ key, name, ref }: Choice, at?: 'typed' | 'clicked'): void {
        const c: Choice = { key, name, ref };
        const label = this.selected;
        const was = label === null ? undefined : this.slots.get(label);
        let next: string | null = null;
        const named = label !== null && !was;
        if (label !== null) {
            if (was?.key === c.key && !at) { this.slots.delete(label); } else {
                this.slots.set(label, c);
                if (named || at) next = this.unnamedAfter(label);
                this.selected = next;
            }
        } else if (this.isPresent(c.key)) {
            this.ticked.delete(c.key);
            for (const [l, s] of [...this.slots]) if (s.key === c.key) this.slots.delete(l);
        } else this.ticked.set(c.key, c);
        this.people.keep(c);
        if (label === null || (was?.key === c.key && !this.slots.has(label))) this.live.setText(this.sayPresent(c));
        else this.live.setText([`${label}: ${c.name}`, ...(was && was.key !== c.key ? [this.sayPresent(was)] : []), ...(next === null ? [] : [this.t.nextSpeaker.replace('{label}', () => next)])].join('. '));
        const focused = (this.body.ownerDocument.activeElement as HTMLElement | null)?.dataset?.control ?? '';
        this.render();
        if (at) this.goOn(next, at === 'typed'); else if (named) this.showSpeaker(next ?? label, next !== null, focused);
    }
    /** From the field at a speaker to the next one's. After the last one the focus is at the end of the speakers, before what comes after them. */
    private goOn(next: string | null, typing: boolean): void {
        const row = this.body.querySelector<HTMLElement>('.ai-organiser-names-speaker.is-selected');
        if (next === null || !this.focusField(typing)) row?.querySelector<HTMLElement>('input[type="radio"]')?.focus({ preventScroll: true });
        row?.scrollIntoView?.({ block: 'nearest' });
    }
    /** `typing`: the keyboard of a phone is open already */
    private focusField(typing = false): boolean {
        const field = this.selected === null || (Platform.isMobile && !typing) ? null : this.body.querySelector<HTMLElement>(`[data-control="${CSS.escape(nameFieldControl(this.selected))}"]`);
        field?.focus({ preventScroll: true });
        return field !== null;
    }
    private unnamedAfter(label: string): string | null {
        const all = this.view?.speakers.map((s) => s.label) ?? [];
        const at = all.indexOf(label);
        return [...all.slice(at + 1), ...all.slice(0, at)].find((l) => !this.slots.has(l)) ?? null;
    }
    /** After a name: the next speaker is brought into view. The focus stays in the people, or goes to that speaker when its button is gone. */
    private showSpeaker(label: string, scroll: boolean, focused: string): void {
        const radio = this.body.querySelector<HTMLElement>(`[data-control="${CSS.escape(`speaker-${label}`)}"]`);
        if (!radio) return;
        if (!focused.startsWith('person-') && focused !== 'filter') radio.focus({ preventScroll: true });
        if (scroll) radio.closest<HTMLElement>('.ai-organiser-names-speaker')?.scrollIntoView?.({ block: 'nearest' });
    }

    // ---- drawing -------------------------------------------------------------------------------------------------------------------

    private render(): void {
        if (this.closed) return;
        this.looking = false;
        this.refocus = null;
        const focus = (this.body.ownerDocument.activeElement as HTMLElement | null)?.dataset?.control ?? null;
        for (const c of this.parts.splice(0)) c();
        const el = this.body;
        el.empty();
        const left = this.queue.length;
        if (left > 1 && this.at < left) el.createEl('h3', { text: this.t.progress.replace('{at}', String(this.at + 1)).replace('{count}', String(left)) });
        this.drawHealth(el);
        if (this.doubles.length > 0) this.drawDouble(el, this.doubles[0]);
        else if (this.offer) this.drawOffer(el, this.offer);
        else if (this.at >= left) this.drawEmpty(el);
        else if (this.error !== null || !this.view) this.drawError(el, this.error ?? 'unknown');
        else { this.drawMeeting(el, this.view); void this.lookAhead(); }
        if (focus !== null) this.refocus = () => { this.refocus = null; el.querySelector<HTMLElement>(`[data-control="${CSS.escape(focus)}"]`)?.focus(); };
        // A button that waits cannot have the focus yet.
        if (!this.looking || focus !== 'confirm') this.refocus?.();
    }

    private button(row: HTMLElement, text: string, control: string, onClick: () => void, cta = false): HTMLButtonElement {
        const b = row.createEl('button', { text, cls: cta ? 'mod-cta' : '', attr: { 'data-control': control, type: 'button' } });
        this.parts.push(listen(b, 'click', onClick));
        return b;
    }

    private drawHealth(el: HTMLElement): void {
        const h = this.names.health();
        if (h.readOnly) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-people-protected') });
        if (h.unreadable + h.missing.length > 0) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-people-unreadable') });
    }

    private drawDouble(el: HTMLElement, { from, into }: MeetingNamesModal['doubles'][number]): void {
        const t = this.plugin.t.callTranscript;
        const say = (text: string): string => text.replace(/\{(from|into)\}/g, (_all, k: string) => (k === 'from' ? from.name : into.name));
        el.createEl('h4', { text: say(t.samePerson) });
        el.createEl('p', { cls: 'setting-item-description', text: say(t.samePersonSays) });
        if (this.problem !== null) el.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.say(this.problem), attr: { role: 'alert' } });
        const row = el.createDiv({ cls: 'ai-organiser-names-buttons' });
        this.button(row, t.onePerson, 'one-person', () => { void this.onePerson(true); });
        this.button(row, t.twoPeople, 'two-people', () => { void this.onePerson(false); });
    }

    private drawEmpty(el: HTMLElement): void {
        el.createEl('p', { text: this.t.nothing });
        const quiet = this.names.list().filter((r) => !ACTIONABLE.has(r.state));
        if (quiet.length > 0) {
            const ul = el.createEl('ul');
            for (const r of quiet) ul.createEl('li', { text: `${r.title}: ${this.t.states[r.state]}` });
        }
        this.button(el.createDiv({ cls: 'ai-organiser-plaud-actions' }), this.t.close, 'close', () => this.close());
    }

    private drawError(el: HTMLElement, code: string): void {
        const id = this.queue[this.at];
        const row = this.names.list().find((r) => r.meetingId === id);
        if (row) el.createEl('p', { text: [row.title, describeShortDay(row.recorded, Date.now())].filter((x) => x !== '').join(' · ') });
        el.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.say(code) });
        const actions = el.createDiv({ cls: 'ai-organiser-plaud-actions' });
        if (code === 'meeting-names-note-missing' && row?.state === 'note-missing') {
            this.button(actions, this.t.remove, 'remove', () => { void this.act(async () => { const r = await this.names.discard(id); if (r.ok) { this.next(); } else { this.error = r.error; this.render(); } }); });
        }
        this.button(actions, this.at + 1 < this.queue.length ? this.t.later : this.t.close, 'later', () => this.next0());
    }

    /** Later: the next one, or the end. */
    private next0(): void { if (this.at + 1 >= this.queue.length) this.close(); else this.next(); }

    private drawMeeting(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        const head = el.createDiv({ cls: 'ai-organiser-names-head' });
        // A title that already begins with the day is shown without it, so the day is not said twice.
        head.createEl('strong', { text: titleWithoutDay(v.title, v.recorded.slice(0, 10)) });
        if (v.recorded !== '') head.createSpan({ cls: 'ai-organiser-text-muted', text: ` · ${describeShortDay(v.recorded, Date.now())}` });
        if (this.canAdd() || this.plugin.settings.azureSpeechPhraseHints) this.drawOrigin(el, v);
        if (v.cutInto !== null && v.speakers.length > 0) el.createEl('p', { cls: 'setting-item-description', text: t.cutIntoParts.replace('{count}', String(v.cutInto)) });
        if (this.problem !== null) el.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.say(this.problem), attr: { role: 'alert' } });
        if (v.missing) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-names-answer-missing') });
        if (v.differing.length > 0) this.drawDiffering(el, v);
        const panel = this.canAdd() ? this.panelState(v) : null;
        if (panel) this.panel.drawTop(el, this.parts, panel, (code) => this.say(code));
        // From the top: the invite, who was there, the speakers.
        this.invites.draw(el, this.parts);
        el.createEl('h4', { text: v.speakers.length > 0 ? t.peopleHeading : t.whoWasThere });
        if (v.speakers.length > 0) el.createEl('p', { cls: 'setting-item-description', text: this.selected === null ? t.clickSaysThere : t.clickNames.replace('{label}', this.selected) });
        if (panel) this.panel.drawAlsoSpoke(el, this.parts, panel, (name) => this.isPresent(this.known(name).key));
        // One field at a time: at the chosen speaker, else over the people.
        this.people.draw(el, this.parts, this.selected === null || v.speakers.length === 0 || this.people.isEditing);
        if (v.speakers.length > 0) el.createEl('h4', { text: t.speakersHeading });
        this.drawSpeakers(el, v, panel);
        if (panel) this.panel.drawChoices(el, this.parts, panel);
        this.drawActions(el, v);
        this.drawDocuments(el);
        this.drawButtons(el, v);
        if (!v.here) el.createEl('p', { cls: 'setting-item-description', text: t.otherComputerWrites });
    }

    /** One line on where the words come from, so a strange spelling can be understood. */
    private drawOrigin(el: HTMLElement, { origin }: NamesView): void {
        const t = this.plugin.t.callTranscript.origin;
        if (origin === null) return;
        const { hints, parts, left } = origin === 'plaud' ? { hints: 0, parts: undefined, left: undefined } : origin;
        const [heard, all] = (parts ?? '').split('/');
        const text = origin === 'plaud' ? [t.plaud] : [
            hints > 0 && parts === undefined ? plural(t.withTerms, hints) : t.azure,
            ...(parts === undefined ? [] : [t.someParts.replace('{heard}', heard).replace('{all}', all)]),
            ...(left === undefined ? [] : [plural(t.left, left)]),
        ];
        el.createEl('p', { cls: 'setting-item-description', text: text.join(' ') });
    }

    /** The inbox notes that look like the person's own from the meeting shown. */
    private joinSection(path: string): JoinSection {
        const id = this.queue[this.at];
        if (this.joins?.id !== id) {
            this.joins = { id, section: new JoinSection(this.plugin, () => this.render(), (note, start) => this.openDocuments(path, { placeholder: note, start }), { notePath: path, use: () => this.openDocuments(path) }) };
            void this.joins.section.load(id);
        }
        return this.joins.section;
    }

    /** The files window over this one; what waits is looked at again when it closes. */
    private openDocuments(path: string, options: MeetingDocumentsOptions = {}): void {
        openMeetingDocuments(this.plugin, path, { ...options, closed: () => { if (this.joins) void this.joins.section.load(this.joins.id); } });
    }

    /** "Documents: Add", while that is on: the same window as from the note, for the meeting shown here. */
    private drawDocuments(el: HTMLElement): void {
        const path = meetingDocumentsOn(this.plugin.settings) ? this.names.notePathOf(this.queue[this.at]) : null;
        if (path === null) return;
        const row = el.createDiv({ cls: 'ai-organiser-names-line' });
        row.createSpan({ text: this.plugin.t.meetingDocs.namesRow });
        this.button(row, this.plugin.t.meetingDocs.namesAdd, 'documents', () => this.openDocuments(path));
        this.joinSection(path).draw(el, this.parts);
    }

    private drawDiffering(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        el.createEl('h4', { text: t.twoAnswers });
        const box = el.createDiv({ cls: 'ai-organiser-names-answers' });
        v.differing.forEach((a, i) => {
            const card = box.createDiv({ cls: 'ai-organiser-names-answer' });
            for (const line of this.describe(a, v)) {
                const same = v.differing.every((o) => this.describe(o, v).includes(line));
                card.createDiv({ text: same ? line : `${line} (${t.differs})`, cls: same ? '' : 'ai-organiser-names-differs' });
            }
            const b = this.button(card, t.useThisOne, `use-answer-${i}`, () => { void this.act(async () => {
                const r = await this.names.useAnswer(v.meetingId, a.id, v.basis);
                await this.after(r.ok ? { ok: true, next: r.value.next } : { ok: false, code: r.error }, v, a.labels);
            }); });
            b.disabled = v.readOnly;
        });
        el.createEl('p', { cls: 'setting-item-description', text: t.orChooseAgain });
    }

    private describe(a: AnswerView, v: NamesView): string[] {
        const spoke = new Set(a.labels.map((l) => l.name));
        const others = a.present.map((p) => p.name).filter((n) => !spoke.has(n)).sort();
        return [...v.speakers.map((s) => `${s.label}: ${a.labels.find((l) => l.label === s.label)?.name ?? s.label}`), ...(others.length > 0 ? [`${this.t.alsoThere}: ${others.join(', ')}`] : []), ...(a.kind === 'suggested' ? [this.t.wereSuggested] : [])];
    }

    private drawSpeakers(el: HTMLElement, v: NamesView, panel: PanelState | null): void {
        const t = this.t;
        if (v.speakers.length === 0) return;
        if (this.audioUrl === null) el.createEl('p', { cls: 'setting-item-description', text: this.plugin.t.recordingCleanup.noRecording });
        const list = el.createDiv({ attr: { role: 'radiogroup' } });
        nameContainer(list, t.speakersHeading);
        const radio = (row: HTMLElement, value: string | null, text: string, spoken: string): HTMLElement => {
            const label = row.createEl('label', { cls: 'ai-organiser-names-slot' });
            const input = label.createEl('input', { type: 'radio', attr: { name: 'ai-organiser-names-speaker', 'data-control': `speaker-${value ?? 'none'}`, 'aria-label': spoken } });
            input.checked = this.selected === value;
            // With the arrow keys the focus stays on the speakers; a click goes on to the name.
            let pointed = false;
            this.parts.push(listen(label, 'pointerdown', () => { pointed = true; }), listen(input, 'click', () => { if (pointed && this.selected === value) this.focusField(); }));
            this.parts.push(listen(input, 'change', () => { this.selected = value; this.live.setText(value === null ? t.clickSaysThere : t.clickNames.replace('{label}', () => value)); this.render(); if (pointed) this.focusField(); }));
            label.createSpan({ text });
            return label;
        };
        for (const s of v.speakers) {
            const row = list.createDiv({ cls: `ai-organiser-names-speaker${this.selected === s.label ? ' is-selected' : ''}` });
            const line = row.createDiv({ cls: 'ai-organiser-names-line' });
            const slot = this.slots.get(s.label);
            const label = radio(line, s.label, s.label, `${s.label}: ${slot?.name ?? t.noName.toLowerCase()}`);
            label.createSpan({ cls: slot ? 'ai-organiser-names-filled' : 'ai-organiser-text-muted', text: slot?.name ?? t.noName, attr: { 'data-slot': s.label } });
            if (slot) this.button(line, t.clear, `clear-${s.label}`, () => this.clear(s.label)).setAttribute('aria-label', `${t.clear} ${s.label}`);
            const url = this.audioUrl;
            const start = s.quotes[0]?.at;
            if (url !== null && start !== undefined) {
                this.parts.push(renderSampleButton(line, { tooltip: this.plugin.t.minutes.speakerPlayPreview, speaker: s.label, onPlay: () => { this.audio.src = sampleUrl(url, start * 1000); playSample(this.audio, start * 1000); } }));
            }
            if (this.selected === s.label) this.drawGive(row, s.label);
            if (this.selected === s.label && !this.people.isEditing) this.field.draw(row, this.parts, s.label, this.people.likely([...this.ticked.values()], (key) => [...this.slots.values()].some((c) => c.key === key)));
            for (const q of s.quotes) this.drawQuote(row, v, q.at, q.text);
            if (panel) { this.panel.drawSpeaker(row, this.parts, panel, s.label, (name) => this.known(name).key === slot?.key || sameNameKey(name) === sameNameKey(slot?.name ?? '')); this.panel.drawSplit(row, this.parts, panel, s.label); }
            if (!slot) this.drawSuggestion(row, s);
        }
        const also = list.createDiv({ cls: `ai-organiser-names-speaker${this.selected === null ? ' is-selected' : ''}` });
        radio(also, null, t.alsoThereRadio, t.alsoThereRadio);
    }

    /** Who this speaker may be. A clear name of the added transcript has its own row, so it is repeated only when the invite says more. */
    private drawSuggestion(row: HTMLElement, s: SpeakerView): void {
        const t = this.t;
        const clear = this.clearNames().get(s.label);
        const guess = clear === undefined && this.guessCounts(s.label) ? s.suggested : undefined;
        const heard = clear ?? guess?.heard;
        const found = heard === undefined ? null : this.suggestFor(heard);
        if (!found || (clear !== undefined && (this.invite.invited.length === 0 || (found.kind === 'one' && found.sure && found.name === clear)))) return;
        const hint = row.createDiv({ cls: 'ai-organiser-names-suggested' });
        const say = (): void => { if (guess && guess.quote !== '') hint.createSpan({ cls: 'ai-organiser-text-muted', text: ` “${guess.quote}” (${formatClock(guess.at)})` }); };
        const use = (option: NameOption, text: string, control: string): void => {
            this.button(hint, text, control, () => { this.selected = s.label; this.pick(this.choiceOf(option)); }).setAttribute('aria-label', `${t.use} ${option.name}: ${s.label}`);
        };
        if (found.kind === 'which') {
            hint.createSpan({ text: t.whichOne });
            say();
            found.options.forEach((o, i) => use(o, o.name, `which-${s.label}-${i}`));
            return;
        }
        hint.createSpan({ text: (found.sure ? t.suggested : t.isThis).replace('{name}', () => found.name) });
        if (found.why === 'not-on-invite') hint.createSpan({ text: ` ${t.notInvited}` });
        say();
        use(found, t.use, `use-${s.label}`);
    }

    /**
     * Those who have a speaker already, beside the chosen one, so that one person heard as several speakers takes one click each: in the order
     * they were given, with how many they have in this meeting. Who was only ticked is offered under the field.
     */
    private drawGive(row: HTMLElement, label: string): void {
        const named = [...new Map([...this.slots.values()].map((c) => [c.key, c])).values()];
        if (named.length === 0) return;
        const box = row.createDiv({ cls: 'ai-organiser-names-chips', attr: { role: 'group' } });
        const heading = this.t.giveTo.replace('{label}', () => label);
        nameContainer(box, heading);
        box.createSpan({ cls: 'setting-item-description', text: heading });
        const held = [...this.slots.values()];
        for (const c of named) {
            const count = held.filter((x) => x.key === c.key).length;
            const text = plural(this.t.giveCount.replace('{name}', () => c.name), count);
            this.button(box, text, `give-${c.key}`, () => this.pick(c)).setAttribute('aria-pressed', String(this.slots.get(label)?.key === c.key));
        }
    }

    private drawQuote(row: HTMLElement, v: NamesView, at: number, text: string): void {
        const q = row.createDiv({ cls: 'ai-organiser-names-quote' });
        const link = q.createEl('a', { text: formatClock(at), attr: { href: '#', 'aria-label': `${this.t.openTranscript} ${formatClock(at)}` } });
        this.parts.push(listen(link, 'click', (e) => { e.preventDefault(); void this.openTranscript(v.transcriptPath, at); }));
        q.createSpan({ text: ` ${text}` });
    }

    /** In a window of its own, so the choices made here stay. */
    private async openTranscript(path: string, at: number): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return;
        try {
            const line = (await this.app.vault.cachedRead(file)).split('\n').findIndex((l) => l.startsWith(`[${formatClock(at)}]`));
            await this.app.workspace.getLeaf('window').openFile(file, line >= 0 ? { eState: { line } } : {});
        } catch (e) {
            logger.warn('MeetingPipeline', 'The transcript could not be opened', e);
            new Notice(this.say('unknown'), 6000);
        }
    }

    /** A finished note: which of its actions go to another person, and whose those are that nobody can place. */
    private drawActions(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        if (!v.actions) return;
        if ('left' in v.actions) { el.createEl('p', { cls: 'setting-item-description', text: `${t.actionsLeft} ${this.say(v.actions.left)}` }); return; }
        const plan = this.planned(v, this.chosenNames(), this.choices());
        const open = (this.names.planActions(v, this.chosenNames(), this.choices())?.moves ?? []).filter((m) => m.doubt || this.canAdd());
        if (!plan || plan.moves.length + open.length + plan.kept + plan.headings.length + plan.unclear.length === 0) return;
        el.createEl('h4', { text: this.plugin.t.meetingPipeline.wordActions });
        const name = (label: string): string => { const c = this.slots.get(label); return c ? `${label}: ${c.name}` : label; };
        const ask = (text: string, control: string, labels: string[], now: string, set: (label: string) => void): void => {
            const line = el.createDiv({ cls: 'ai-organiser-names-line' });
            line.createSpan({ text });
            const select = line.createEl('select', { attr: { 'data-control': control, 'aria-label': text } });
            select.createEl('option', { value: '', text: t.leaveAsIs });
            for (const l of labels) select.createEl('option', { value: l, text: name(l) });
            select.value = now;
            select.disabled = v.readOnly;
            this.parts.push(listen(select, 'change', () => { set(select.value); this.render(); }));
        };
        plan.headings.forEach((h, i) => ask(plural(t.belongsTo, h.count).replace('{name}', () => h.heading), `heading-${i}`, v.speakers.map((s) => s.label), h.label, (l) => { this.headings.set(sameNameKey(h.heading), l); }));
        plan.unclear.forEach((a) => ask(t.whoseAction.replace('{action}', () => a.text), `action-${a.id}`, a.labels, a.label, (l) => { this.actionOf.set(a.id, l); }));
        if (plan.moves.length > 0) el.createEl('p', { cls: 'setting-item-description', text: plural(t.actionsMove, plan.moves.length) });
        if (open.some((m) => m.doubt)) el.createEl('p', { cls: 'setting-item-description', text: t.actionsDoubt });
        if (open.length > 0) this.drawMoves(el, v, open);
        if (plan.kept > 0) el.createEl('p', { cls: 'setting-item-description', text: plural(t.actionsKept, plan.kept) });
    }

    /** Each action that changes hands, so one that was the named person's own can stay with them */
    private drawMoves(el: HTMLElement, v: NamesView, moves: readonly ActionMove[]): void {
        const lines = v.actions && 'parsed' in v.actions ? v.actions.parsed.lines : [];
        const lineOf = new Map(lines.map((l) => [l.blockId, l]));
        const moving = new Set(moves.map((m) => lineOf.get(m.id)?.line));
        const under = new Map<number, string[]>();
        for (const m of moves) { const u = lineOf.get(m.id)?.under; if (u !== undefined) (under.get(u) ?? under.set(u, []).get(u)!).push(m.id); }
        for (const m of moves) {
            const line = lineOf.get(m.id);
            if (!line || (line.under !== undefined && moving.has(line.under))) continue;
            const label = el.createDiv().createEl('label', { cls: 'ai-organiser-names-slot is-long' });
            const box = label.createEl('input', { type: 'checkbox', attr: { 'data-control': `move-${m.id}` } });
            box.checked = this.goes(m);
            box.disabled = v.readOnly;
            const together = [m.id, ...(under.get(line.line) ?? [])];
            this.parts.push(listen(box, 'change', () => { for (const id of together) { if (box.checked) { this.taken.add(id); this.staying.delete(id); } else { this.taken.delete(id); this.staying.add(id); } } this.render(); }));
            label.createSpan({ text: this.plugin.t.callTranscript.move.replace(/\{(\w+)\}/g, (all, k: string) => ({ to: m.to, from: m.from, action: line.text })[k] ?? all) });
        }
    }

    private sayAhead(v: NamesView): string[] {
        const t = this.plugin.t.callTranscript;
        const plan = this.ahead;
        if (!plan) return [];
        if (plan.do === 'nothing') return [t.willNothing];
        if (plan.do === 'correct') return [`${t.notYet.replace('{count}', String(plan.fixes.length))} ${t.willCorrect}`];
        // A spelling that is not wanted any more stays in the actions: only the person knows what they made of them.
        const a = v.actions && 'parsed' in v.actions ? v.actions : null;
        const still = a ? plan.gone.map((g) => ({ word: g.to, count: openActionsWith(a.parsed, a.decided, g.to) })).filter((x) => x.count > 0) : [];
        return [`${t.why[plan.reason]} ${t.willRewrite}`, ...still.map((s) => t.stillSay.replace(/\{(word|count)\}/g, (_all, k: string) => (k === 'word' ? s.word : String(s.count))))];
    }

    private drawButtons(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        const off = (...bs: HTMLButtonElement[]): void => { for (const b of bs) b.disabled = v.readOnly; };
        const row = el.createDiv({ cls: 'ai-organiser-names-buttons' });
        const confirm = this.button(row, t.confirm, 'confirm', () => this.confirm(), true);
        off(confirm);
        const says = el.createDiv({ attr: { id: `ai-organiser-names-ahead-${v.meetingId}` } });
        const more = el.createDiv({ cls: 'ai-organiser-names-choices' });
        const choice = (text: string, control: string, says: string, run: (says: HTMLElement) => void): void => {
            const line = more.createDiv({ cls: 'ai-organiser-names-line' });
            off(this.button(line, text, control, () => run(beside)));
            const beside = line.createSpan({ cls: 'setting-item-description', text: says });
        };
        const c = this.plugin.t.callTranscript;
        const again = more.createDiv({ cls: 'ai-organiser-names-line' });
        off(this.button(again, c.writeAgain, 'write-again', () => { void this.answer('named', this.chosenValue(), true); }));
        again.createSpan({ cls: 'setting-item-description', text: c.writeAgainSays });
        this.looking = v.here && v.finished && this.added !== null;
        this.drawAhead = () => {
            says.empty();
            confirm.disabled = v.readOnly || this.looking || this.busy;
            again.toggleClass('ai-organiser-hidden', this.ahead === null || this.ahead.do === 'rewrite');
            for (const text of this.sayAhead(v)) says.createEl('p', { cls: 'setting-item-description', text });
            const unnamed = unnamedLabels(v.speakers.map((s) => s.label), this.slots);
            if (unnamed.length > 0 && !v.readOnly) says.createEl('p', { cls: 'setting-item-description', text: (unnamed.length === 1 ? t.noNameOne : t.noNameMany).replace('{labels}', joinLabels(unnamed)) });
            if (this.ahead) confirm.setAttribute('aria-describedby', says.id); else confirm.removeAttribute('aria-describedby');
        };
        this.drawAhead();
        // Skip keeps what was chosen: only the speakers still without a name stay numbers. With all of them named there is nothing to skip.
        const kept = this.present().length > 0;
        const unnamed = unnamedLabels(v.speakers.map((s) => s.label), this.slots);
        if (!kept) choice(t.skip, 'skip', v.speakers.length > 0 ? t.skipSays.replace('{labels}', v.speakers.map((s) => s.label).join(', ')) : t.skipNoLabels, () => { void this.answer('labels', { present: [], labels: [] }); });
        else if (unnamed.length > 0) choice(t.skip, 'skip', t.skipSays.replace('{labels}', () => joinLabels(unnamed)), () => this.confirm());
        // Exactly the names listed here when it is pressed.
        const suggested = v.speakers.filter((s) => !this.slots.has(s.label)).flatMap((s) => { const name = this.sureName(s); return name === null ? [] : [{ label: s.label, name }]; });
        if (suggested.length > 0 && this.present().length > 0) {
            // The person has answered in part: their choice stays, the rest is filled in, and Confirm is the answer.
            choice(t.useSuggested, 'use-suggested', `${suggested.map((s) => `${s.label}: ${s.name}`).join(', ')}. ${t.suggestedFills}`, () => this.fillIn(suggested.map((s) => [s.label, s.name])));
        } else if (suggested.length > 0) {
            choice(t.useSuggested, 'use-suggested', `${suggested.map((s) => `${s.label}: ${s.name}`).join(', ')}. ${t.suggestedSays}`, () => { void this.answer('suggested', { present: [], labels: suggested.map((s) => ({ label: s.label, person: { name: s.name } })) }); });
        } else if (v.canSuggest && v.speakers.some((s) => !this.slots.has(s.label))) {
            choice(t.askSuggest, 'suggest', t.askSuggestSays, (beside) => { void this.act(async () => {
                const r = await this.names.suggest(v.meetingId);
                const now = await this.load();
                if (now) this.take(now);
                if (!r.ok) this.problem = r.error;
                this.live.setText('');
            }, { at: beside, text: t.askSuggestWorking }); });
        }
        const waiting = this.only === null ? this.names.list().filter((r) => r.state === 'waiting').length : 0;
        if (waiting > 1) choice(t.skipAll, 'skip-all', plural(t.skipAllSays, waiting), () => { void this.skipAll(); });
        if (this.names.list().some((r) => r.meetingId === v.meetingId && r.state === 'rewrite')) {
            choice(t.rewrite, 'rewrite', t.rewriteSays, () => { this.rewrite(v.meetingId, this.planned(v, v.current?.labels ?? [], this.choices())); this.next0(); });
        }
        this.button(row, t.later, 'later', () => this.next0());
    }
}

/** Used by the surfaces that only need a button to open it. */
export function openMeetingNames(plugin: AIOrganiserPlugin, meetingId: MeetingId | null = null, addFirst: boolean | SourcePick = false): void {
    const names = plugin.plaudImport?.names;
    if (names) new MeetingNamesModal(plugin.app, plugin, names, meetingId, addFirst).open();
}
