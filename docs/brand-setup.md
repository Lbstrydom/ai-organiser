# Set up your own brand

AI Organiser can match every presentation and document export to *your* brand —
colours, fonts, minimum font sizes, layout zones, logos, and icons. This is
optional: without a brand pack the plugin uses a neutral built-in example. Add a
brand pack and tick **On-brand** per deck to apply it.

This guide is generic — no company names, no proprietary numbers. Copy the
example below and fill in your own values.

## 1. Create a brand folder

Make a folder anywhere in your vault, e.g. `999_Brand`. Put your brand pack
inside it. Then point the **Brand folder** setting at it:

> Settings → AI Organiser → Slides, documents and diagrams → Brand → **Brand folder path**

The folder path field is a browse-style picker — start typing and pick the
folder from the list.

## 2. Add `brand-guidelines.md`

This is the only required file. It is plain Markdown with four sections.

### `## Colors`

A Markdown table mapping a **role** to a **hex** value. Roles are matched by
keyword (primary, secondary, accent, background, text, link), so the exact
wording is flexible.

| Role        | Hex      |
|-------------|----------|
| Primary     | #1A3A5C  |
| Secondary   | #0F3460  |
| Accent      | #F5C842  |
| Background  | #FFFFFF  |
| Text        | #2D3748  |
| Link        | #1A3A5C  |

### `## Typography`

A bullet list. `Font` is required; the rest are optional and fall back to
sensible defaults.

- Font: Inter
- Font fallback: Helvetica
- Body pt: 14
- Min body pt: 12
- Min caption pt: 10
- Min table pt: 11

The `Min * pt` values override the **universal minimum font sizes** you set in
Settings → Slides, documents and diagrams → Brand. (The footer / slide-number strip is auto-placed and is the one
exception — it is not user-editable.)

### `## Layout`

Optional. Safe-area zones in inches on the 16:9 (13.33 × 7.5 in) slide canvas.
Each value reserves space so generated content never collides with your master
template's header, footer, or logo.

- Header band in: 1.0
- Content top in: 1.6
- Footer band in: 7.0
- Logo reserve in: 2.0
- Side margin in: 0.3

### `## Composition Rules`

Optional. A bullet list of plain-language rules. These are fed to the generator
as guidance and used as an on-brand audit checklist.

- Keep one idea per slide.
- Never put body text below 12 pt.
- Use the accent colour sparingly, for emphasis only.

## 3. Optional: logos

Drop logo files in the brand folder:

- `logo-light.png` or `logo-light.svg` — for light backgrounds
- `logo-dark.png` or `logo-dark.svg` — for dark backgrounds

Either file format works; the plugin picks whichever variant exists.

## 4. Optional: icons

Add an `icons/` subfolder with one `.svg` per concept, plus an optional
`index.json` mapping concept keywords to filenames:

```
999_Brand/
  brand-guidelines.md
  logo-light.svg
  logo-dark.svg
  icons/
    index.json
    growth.svg
    security.svg
```

`icons/index.json` example:

```json
{
  "growth": "growth.svg",
  "security": "security.svg"
}
```

A concept named like a built-in icon (for example `leaf` or `trending-up`)
replaces that icon. Any other name adds an icon of your own: an on-brand deck is
told the name and may use it on a figure card or a process step. Both the
preview and the PowerPoint file draw your file.

- Use lowercase words joined by hyphens, at most 40 characters, not starting
  with `icon-`. Other characters are cleaned from the name first.
- The file must sit directly in `icons/`, be an `.svg`, and be at most 256 KB.
- Up to 100 added names are offered, in alphabetical order.
- Only the icons a deck uses are read. A missing or unreadable file means no
  icon.
- Name icons by what they show. The names are sent to your AI provider with the
  deck request; the files are not.
- Single-colour line icons work best: they are recoloured to suit the slide.
- A deck draws at most 50 brand icons. Past that, further names are left to the
  built-in icon, or to none, in the preview and the PowerPoint file alike.
- Brand icons are read when the brand file (`brand-guidelines.md`) is readable.

## 4b. Optional: embedded fonts

By default your brand font is only **named** in CSS — so the slide preview and the
exported PDF render it correctly only on machines where that font is installed (e.g.
Windows has no Noto Sans). Drop the font files into a `fonts/` subfolder to **embed**
the real face so it renders identically everywhere.

```
999_Brand/
  fonts/
    noto-sans-400.woff2
    noto-sans-700.woff2
```

- **Format: `woff2` only** (smallest format; the only one read).
- **Filename: `<slug>-<weight>[-italic].woff2`** — weight + style come from the name:
  `noto-sans-400.woff2` → 400 normal; `noto-sans-700.woff2` → 700; `noto-sans-400-italic.woff2`
  → 400 italic. No parseable weight → 400 / normal.
- The faces bind to your brand's **primary font family** (the first family of the
  `Font:` line). Make sure the files actually are that family.
- **Limits:** 2 MB per file, 8 MB total; oversized files are skipped (the deck still
  renders with the named font + fallback).

**Where it applies:** live preview ✅ and exported **PDF** ✅. PowerPoint (`.pptx`) names
the font (renders true only where it's installed). Filmstrip thumbnails + the dom-to-pptx
raster fallback show the fallback face — a known v1 limitation (those rasterise the slide
as an SVG `<img>`, which can't see the embedded `@font-face`).

**Installing Noto Sans:** source the OFL woff2 files (e.g. from `@fontsource/noto-sans`'s
`files/` dir, or Google Fonts) and copy `noto-sans-400.woff2` + `noto-sans-700.woff2`
into `999_Brand/fonts/`. Font files live in the **vault** (Obsidian-Sync-distributable),
not the plugin bundle.

**Security:** embedded fonts are inlined as `data:` URIs in the preview iframe, authorised
by a `font-src data:` CSP directive. The CSP stays `data:`-only (no network fonts) and
scripts remain blocked.

## 5. Turn it on

1. Settings → AI Organiser → Slides, documents and diagrams → Brand → set **Brand folder path** to your folder.
2. The **Detected** block confirms what was found (guidelines / logo / icons / fonts).
3. Toggle **On-brand by default** to apply it to new decks automatically, or
   tick **On-brand** per deck when generating.

## 6. Optional: use your own PowerPoint template

If your organisation has a PowerPoint template (`.potx` or `.pptx`), decks can be exported
straight into it: its own masters, layouts, footers, logo and end slide, fully editable.

1. Put the template file anywhere in your vault.
2. Settings → AI Organiser → Slides, documents and diagrams → Brand → **Use your own PowerPoint template** → turn it on.
3. **Choose file** and pick the template. The plugin reads it on your device (desktop and
   mobile); nothing is uploaded.
4. **Review layouts** shows which of the template's layouts it will use for each kind of slide
   (cover, content, section divider, content with subtitle, two columns, end slide). Change any match that is
   wrong, then confirm. The cover and content layouts are required.
5. Export a deck to PowerPoint with **On-brand** ticked. Titles and text go into the template's
   own placeholders; timelines, trees and other drawings are drawn inside the content area.
   A slide with little content gets larger text and taller tables and charts; a full slide keeps
   its normal sizes, and what does not fit continues on the next slide.

With a template on, the template decides the colours and fonts. `brand-guidelines.md` becomes
optional: when present, only its minimum font sizes, icons and house style still apply. If the
template file changes, the plugin asks you to review the layouts again before the next export,
and an export that cannot use the template stops with guidance rather than falling back to a
deck without it.

## Minimal copy-paste `brand-guidelines.md`

```markdown
## Colors

| Role       | Hex      |
|------------|----------|
| Primary    | #1A3A5C  |
| Secondary  | #0F3460  |
| Accent     | #F5C842  |
| Background  | #FFFFFF  |
| Text       | #2D3748  |
| Link       | #1A3A5C  |

## Typography

- Font: Inter
- Font fallback: Helvetica
- Body pt: 14
- Min body pt: 12
- Min caption pt: 10
- Min table pt: 11

## Layout

- Header band in: 1.0
- Content top in: 1.6
- Footer band in: 7.0
- Logo reserve in: 2.0
- Side margin in: 0.3

## Composition Rules

- Keep one idea per slide.
- Never put body text below 12 pt.
- Use the accent colour sparingly, for emphasis only.
```
