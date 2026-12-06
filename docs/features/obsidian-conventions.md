# Obsidian Conventions

Moved out of [AGENTS.md](../../AGENTS.md) so the canonical file stays invariant-sized.
Read this before changing UI, a settings section, a modal, or a generated file format
(`.canvas`, `.base`, `.md`). AGENTS.md keeps the short tripwires; the full text is here.

## Obsidian API Quirks

Subtle Obsidian-API behaviours that the review bot and TypeScript do NOT catch. Follow these conventions to avoid regressions.

### `ButtonComponent.setIcon()` clobbers button text

Both `setIcon(name)` and `setButtonText(text)` overwrite the button's inner DOM — the one called LAST wins. Chaining `.setButtonText('Import file').setIcon('file-up')` produces an icon-only button with no visible label.

**Convention: call `setIcon()` BEFORE `setButtonText()`.** Text wins and is visible; the icon is lost, but text is the critical discoverability signal — an icon-only button is useless for first-time users who can't hover to see a tooltip.

```typescript
// ❌ Wrong — renders icon-only, empty label
new ButtonComponent(el)
    .setButtonText(t.importFile)
    .setIcon('file-up')
    .setCta();

// ✅ Right — text visible, icon sacrificed
new ButtonComponent(el)
    .setIcon('file-up')
    .setButtonText(t.importFile)
    .setCta();
```

If you genuinely need an icon + text in one button, skip the chain and build the DOM:
```typescript
const btn = new ButtonComponent(el).setButtonText(text);
const iconEl = btn.buttonEl.createSpan();
setIcon(iconEl, 'file-up');
btn.buttonEl.prepend(iconEl);
```

Caught via persona round 5: Kindle Sync modal rendered two empty-label buttons ("" + "" instead of "Import file" + "Sync from amazon"). Six buttons across four files were affected (KindleSyncModal, KindleLoginModal, SemanticSearchSettingsSection, BasesSettingsSection).

## File Format Conventions

This plugin generates `.canvas`, `.base`, and `.md` files. All implementations align with official Obsidian conventions. See [docs/format-specs.md](docs/format-specs.md) for the full audited compliance checklist.

### Authoritative Specs

- **JSON Canvas 1.0**: https://jsoncanvas.org/spec/1.0/
- **Obsidian Agent Skills** (kepano): https://github.com/kepano/obsidian-skills
- **Agent Skills Spec**: https://agentskills.io/specification

### For AI Agents

Install the official Obsidian Agent Skills for format reference when working with Obsidian vault files:
```
/plugin marketplace add kepano/obsidian-skills
```

### Key Convention Rules

- **Canvas IDs**: 16-char lowercase hex via `crypto.getRandomValues` with base36 fallback (see `canvasUtils.ts`)
- **Canvas colors**: Preset strings `'1'`-`'6'`, never hex colors
- **Canvas spacing**: `NODE_GAP` 60px (spec range 50-100), `GROUP_PADDING` 40px (spec range 20-50)
- **Bases filters**: Always use `filters:` (plural), `file.inFolder()`, `and:`/`or:` operators
- **Markdown**: Standard Obsidian Flavored Markdown (OFM) syntax only

---

## UI/UX Design Principles

Apply consistently across all UI: settings, modals, sidebars, command palettes.

### Gestalt Principles

- **Proximity**: Group related items (settings under parent features, commands by workflow)
- **Similarity**: Consistent styling (icons, headers, spacing) for similar elements
- **Common Region**: Visual containers (header levels, borders) to group related items
- **Continuity**: Logical flow — setup -> core -> advanced -> preferences

### Organize by user mental model, not implementation

Settings run setup -> core -> advanced -> preferences -> config; the command picker is
anchored on the workflow stage the user is in, not on the code that implements it. The
concrete group-by-group map, the collapsible mechanics and the picker's construction
live in [platform](docs/features/platform.md#settings-ui-map).

**Modal sections**: inputs first -> options -> actions last.

### Visual Hierarchy

- `<details>/<summary>` for collapsible top-level containers
- `h1` + icon for main sections (`createSectionHeader(title, icon, 1)`), hidden inside collapsibles via CSS
- `h2` + icon for subsections; plain `h4` for group labels
- **Icons**: every section and command needs a contextual Lucide icon; `sparkles` for AI actions
- **Buttons**: primary = `mod-cta`, destructive = `mod-warning`

### Async Rendering

Await async `display()` methods so section order is deterministic:

```typescript
await this.summarizationSection.display();  // Correct
```

### Modal UX

- **Dependency-first**: Documents -> Dictionary -> Audio (extract terms before transcription)
- **Inline controls**: place actions next to the items they affect (Gestalt proximity)
- **Progressive disclosure**: collapse advanced options

## CSS Conventions

- Use `ai-organiser-*` prefix for all CSS classes
- Modal styles in `styles.css`
- Settings section styles follow Obsidian conventions

## Mobile Considerations

Use `Platform.isMobile` from Obsidian API to detect mobile environment:

```typescript
import { Platform } from 'obsidian';

if (Platform.isMobile) {
    // Mobile-specific behavior
}
```

Key mobile constraints:
- `localhost` URLs fail (points to phone, not desktop)
- Limited RAM (~2-6GB shared)
- Vault-only file access (no external files)
- Touch interaction (sidebars are awkward)
- Battery drain from background operations

Mobile settings section in plugin settings provides:
- Tri-state provider mode (auto/cloud-only/custom)
- Fallback provider selection
- Index size limits and read-only mode
- Custom endpoint for home servers

