/**
 * Command Picker View Model
 * Pure functions for command picker logic — no DOM or Obsidian dependencies.
 * Fully testable in isolation.
 */

import type { CommandCategory, PickerCommand } from './CommandPickerModal';
import type { FeatureId } from '../../core/features';
import type { WorkflowStage } from '../../core/workflowStages';
import { actionFeatureOn } from '../../core/actionAvailability';
import { ActionSearch, type LooseMatch } from '../../core/actionSearch';

/** Predicate: is the feature owning a leaf enabled? Supplied by the modal. */
export type FeatureLeafPredicate = (feature: FeatureId) => boolean;

/**
 * Drop leaves whose owning feature is disabled, then drop any group/category left
 * with zero visible leaves (FT-10ii empty-category suppression). Pure — returns a new
 * tree, never mutates. Fail-closed: a leaf with no `feature` is hidden (an untagged
 * leaf is a bug the completeness test catches; hiding it can't leak a feature).
 * Group containers (rows with `subCommands`) carry no `feature` themselves — they
 * survive iff ≥1 of their children survives.
 */
export function filterCategoriesByFeature(
	categories: CommandCategory[],
	isEnabled: FeatureLeafPredicate,
): CommandCategory[] {
	// An off leaf the builder placed under "Available to turn on" is kept on purpose: it is
	// listed so it can be turned on, and the modal never runs it.
	const keepLeaf = (leaf: PickerCommand): boolean => leaf.featureOff === true || leaf.contextItem === true || leaf.jobItem === true || actionFeatureOn(leaf, isEnabled);
	const out: CommandCategory[] = [];
	for (const cat of categories) {
		const commands: PickerCommand[] = [];
		for (const cmd of cat.commands) {
			if (cmd.subCommands && cmd.subCommands.length > 0) {
				const subs = cmd.subCommands.filter(keepLeaf);
				if (subs.length > 0) commands.push({ ...cmd, subCommands: subs });
			} else if (keepLeaf(cmd)) {
				commands.push(cmd);
			}
		}
		if (commands.length > 0) out.push({ ...cat, commands });
	}
	return out;
}

export interface VisibleItem {
	kind: 'group' | 'leaf' | 'sub-leaf' | 'category-header';
	command: PickerCommand;
	category: string;
	categoryIcon: string;
	categoryId: string;
	/** Set for sub-leaf items — the parent group's stable ID */
	parentGroupId?: string;
	/** 0 = top-level, 1 = sub-command */
	depth: number;
	/** True for `category-header` rows when the category is expanded. */
	categoryExpanded?: boolean;
	/** Number of leaf descendants — shown next to the category-header label. */
	categoryLeafCount?: number;
}

/**
 * Flatten single-child groups: promote the lone child to a standalone command.
 * Returns a new array — does not mutate the input.
 *
 * Audit M11 fix: preserve parent metadata so the parent's name and aliases
 * stay searchable. Without this merge, a user searching for the parent
 * group's name would no longer find the promoted child — silent
 * discoverability regression for any future single-child group. The child's
 * own name/aliases take precedence; the parent's contribute as additional
 * search vocabulary.
 */
export function flattenSingleChildGroups(categories: CommandCategory[]): CommandCategory[] {
	return categories.map(cat => ({
		...cat,
		commands: cat.commands.flatMap(cmd => {
			if (cmd.subCommands && cmd.subCommands.length === 1) {
				const child = cmd.subCommands[0];
				return [{
					...child,
					...(child.words ? { words: [...child.words, cmd.name] } : {}),
					aliases: [
						...(child.aliases ?? []),
						cmd.name,
						...(cmd.aliases ?? []),
					],
				}];
			}
			return [cmd];
		})
	}));
}

/**
 * The list while nothing is typed: a tree with expandable categories and groups. What a typed text finds is `searchActions`.
 */
export function buildVisibleItems(
	categories: CommandCategory[],
	expandedGroups: Set<string>,
	expandedCategories?: Set<string>,
	isFeatureLeafEnabled?: FeatureLeafPredicate,
): VisibleItem[] {
	// Feature gating runs FIRST (FT-4), and empty groups/categories are suppressed before any
	// header rows are emitted (FT-10ii). Omitting the predicate = legacy "show all"
	// (keeps existing pure-view-model tests unchanged).
	const gated = isFeatureLeafEnabled
		? filterCategoriesByFeature(categories, isFeatureLeafEnabled)
		: categories;
	return buildBrowseTree(gated, expandedGroups, expandedCategories);
}

/**
 * Browse mode: build tree with expandable category headers + groups.
 *
 * Each category renders as a `category-header` row. When the category is
 * expanded (per `expandedCategories`), its commands render below — with
 * groups collapsed by default unless their id is in `expandedGroups`.
 *
 * `expandedCategories === undefined` means "show all" (legacy behaviour
 * for callers that haven't migrated).
 */
function buildBrowseTree(
	categories: CommandCategory[],
	expandedGroups: Set<string>,
	expandedCategories: Set<string> | undefined,
): VisibleItem[] {
	const items: VisibleItem[] = [];
	// `expandedCategories === undefined` is the legacy contract: no
	// category-header rows, all categories' contents inlined. Callers
	// that opt into collapsibility (the modal) pass a Set explicitly.
	for (const cat of categories) {
		const isCategoryExpanded = !expandedCategories || expandedCategories.has(cat.id);
		if (expandedCategories) {
			items.push(buildCategoryHeader(cat, isCategoryExpanded));
		}
		if (!isCategoryExpanded) continue;
		for (const cmd of cat.commands) {
			pushCategoryEntry(items, cat, cmd, expandedGroups);
		}
	}
	return items;
}

function buildCategoryHeader(cat: CommandCategory, isExpanded: boolean): VisibleItem {
	return {
		kind: 'category-header',
		// Synthesize a placeholder PickerCommand so callers that read
		// `command.id` etc. don't break. The toggle handler keys off
		// `categoryId`.
		command: { id: `__category__${cat.id}`, name: cat.name, icon: cat.icon, callback: () => {} },
		category: cat.name,
		categoryIcon: cat.icon,
		categoryId: cat.id,
		depth: 0,
		categoryExpanded: isExpanded,
		categoryLeafCount: countCategoryLeaves(cat),
	};
}

function pushCategoryEntry(
	items: VisibleItem[],
	cat: CommandCategory,
	cmd: PickerCommand,
	expandedGroups: Set<string>,
): void {
	const isGroup = !!(cmd.subCommands && cmd.subCommands.length > 0);
	if (!isGroup) {
		items.push({
			kind: 'leaf', command: cmd, category: cat.name,
			categoryIcon: cat.icon, categoryId: cat.id, depth: 0,
		});
		return;
	}
	items.push({
		kind: 'group', command: cmd, category: cat.name,
		categoryIcon: cat.icon, categoryId: cat.id, depth: 0,
	});
	if (!expandedGroups.has(cmd.id)) return;
	for (const sub of cmd.subCommands!) {
		items.push({
			kind: 'sub-leaf', command: sub, category: cat.name,
			categoryIcon: cat.icon, categoryId: cat.id,
			parentGroupId: cmd.id, depth: 1,
		});
	}
}

function countCategoryLeaves(cat: CommandCategory): number {
	let count = 0;
	for (const cmd of cat.commands) {
		if (cmd.subCommands && cmd.subCommands.length > 0) count += cmd.subCommands.length;
		else count++;
	}
	return count;
}

/** The parts of the search, in the order they are shown. */
export const SEARCH_PARTS = ['ready', 'notReady', 'off', 'settings'] as const;
export type SearchPart = typeof SEARCH_PARTS[number];

export interface ActionResults {
	readonly parts: Readonly<Record<SearchPart, readonly VisibleItem[]>>;
	/** An action has every typed word in its name */
	readonly named: boolean;
	/** Features that a found action would turn on */
	readonly off: ReadonlySet<FeatureId>;
}

/**
 * What can be found, each action once. An action stands in Pinned, in All actions and perhaps under "For this note": the row for that thing stays
 * (`sameAs`). The chip names the action's own home.
 */
function searchableItems(categories: readonly CommandCategory[]): VisibleItem[] {
	const byId = new Map(categories.map((c) => [c.id, c]));
	const found = new Map<string, VisibleItem>();
	for (const cat of categories) {
		for (const leaf of cat.commands.flatMap((c) => (c.subCommands && c.subCommands.length > 0 ? c.subCommands : [c]))) {
			// The row of the action itself says where it stands
			if (leaf.unsearched) continue;
			const key = leaf.sameAs ?? leaf.id;
			if (found.has(key) && found.get(key)?.categoryId !== 'pinned') continue;
			const home = byId.get(leaf.canonicalCategoryId ?? '') ?? cat;
			// Taken out first, so that it stands where All actions has it: a star does not decide between equal ones
			found.delete(key);
			found.set(key, { kind: 'leaf', command: leaf, category: home.name, categoryIcon: home.icon, categoryId: home.id, depth: 0 });
		}
	}
	return [...found.values()];
}

/** The search over one set of categories. Made once for an open window: the words of every action are prepared here. */
export function prepareActionSearch(categories: readonly CommandCategory[]): ActionSearch<VisibleItem> {
	return new ActionSearch(searchableItems(categories), ({ command: c }) => ({
		name: c.name,
		words: c.words ?? c.aliases ?? [],
		more: [c.description ?? '', ...(c.aliases ?? [])],
	}), ({ command: c }) => (c.contextItem ? 4 : c.rare ? -1 : 0));
}

/** What a typed text finds: first what can run, then what is not ready, then what is turned off, then set-up and tools. */
export function searchActions(search: ActionSearch<VisibleItem>, query: string, loose: LooseMatch | null, isReady: (command: PickerCommand) => boolean): ActionResults {
	const parts: Record<SearchPart, VisibleItem[]> = { ready: [], notReady: [], off: [], settings: [] };
	const found = search.find(query, loose);
	const off = new Set<FeatureId>();
	for (const { item } of found) {
		const c = item.command;
		if (c.featureOff) {
			parts.off.push(item);
			if (c.feature) off.add(c.feature);
		} else if (c.setupItem) parts.settings.push(item);
		else parts[isReady(c) ? 'ready' : 'notReady'].push(item);
	}
	// Set-up and tools last here too
	parts.off.sort((a, b) => Number(!!a.command.setupItem) - Number(!!b.command.setupItem));
	return { parts, named: found.some((f) => f.named), off };
}

/**
 * Keep only one stage's actions in one section (the All actions stage chips). Groups keep the
 * matching children and disappear when none match. Pure.
 */
export function filterSectionByStage(categories: CommandCategory[], sectionId: string, stage: WorkflowStage): CommandCategory[] {
	return categories.map((cat) => {
		if (cat.id !== sectionId) return cat;
		const commands: PickerCommand[] = [];
		for (const cmd of cat.commands) {
			if (cmd.subCommands && cmd.subCommands.length > 0) {
				const subs = cmd.subCommands.filter((c) => c.stage === stage);
				if (subs.length > 0) commands.push({ ...cmd, subCommands: subs });
			} else if (cmd.stage === stage) {
				commands.push(cmd);
			}
		}
		return { ...cat, commands };
	});
}

/**
 * What the picker lists while a stage chip is pressed: only that section, filtered to the stage.
 * The other sections (For this context, Pinned, Jobs, Setup) sit above it and do not follow the
 * chips, so leaving them in place made a chip look as if it did nothing. Pure.
 */
export function stageFilterView(categories: CommandCategory[], sectionId: string, stage: WorkflowStage): CommandCategory[] {
	return filterSectionByStage(categories, sectionId, stage).filter((cat) => cat.id === sectionId);
}

/** The stage chip a row shows: every All actions row names its own declared stage. */
export function stageChipFor(item: Pick<VisibleItem, 'categoryId' | 'kind' | 'command'>): WorkflowStage | null {
	if (item.categoryId !== 'all' || item.kind === 'category-header' || item.kind === 'group') return null;
	return item.command.stage ?? null;
}
