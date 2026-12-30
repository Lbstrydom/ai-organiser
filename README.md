# AI Organiser for Obsidian

**Your notes deserve more than storage.** AI Organiser turns Obsidian into a thinking partner — summarize anything, research the web, build presentations, record meetings, sync Kindle highlights, and let AI tag and connect your knowledge. One plugin, 14 providers, works locally or in the cloud.

![AI Organiser — build presentations, summarize anything, and organise your vault with AI](docs/screenshots/1-coffee-deck.png)

## What does it actually do?

**Drop in a URL** and get a structured summary with tags — or paste five URLs and get a single synthesized note. **Record a meeting** and walk away with structured minutes, action items in GTD format, and a Word document ready to send. **Ask "what do I know about X?"** and get answers grounded in your own vault, with citations. **Say "make me a deck about Q3 results"** and watch slides appear in a live preview, then export to PowerPoint.

Everything works from a single **Command Picker** — press one hotkey, pick a place, or type what you want. No menus to memorize.

---

## Highlights

### AI Chat — 6 modes, one modal

Chat about your active note, search your vault with semantic RAG, research the web with source scoring and citations, build slide decks in conversation, or just talk. Conversations persist across sessions, support file attachments, and remember context through projects and global memory.

### Summarize anything

URLs, PDFs, YouTube videos, audio recordings, Office documents — individually or in bulk. Choose from 5 built-in personas (Student, Executive, Technical, Researcher, Casual) or write your own. Every write shows an inline diff preview so you approve changes before they land.

### Web Research

Ask a question and the plugin decomposes it into sub-queries, searches multiple providers, scores source quality, extracts findings, and synthesizes an answer with numbered citations. Academic mode adds DOI extraction and author-year formatting. Budget guardrails stop you from accidentally burning through your API credits.

### Presentation Builder

Describe what you want in plain language and watch slides appear in a live, sandboxed preview with a side-rail workspace and thumbnail filmstrip. Chat to refine the whole deck or **polish individual slides**. Export to **editable PowerPoint** — native shapes, tables, and charts (2×2 matrices, Harvey balls, waterfalls, line charts, pyramids), not flat images — or to self-contained HTML.

Turn on **consultant-quality mode** to get a McKinsey/BCG-style workflow: the plugin first drafts a **grounded, MECE storyline** (action titles, evidence-bound visuals) that you review and sign off on *before* any slide is designed. Optional **brand fidelity** reads a brand pack from your vault (colours, fonts, logos, icons) so both PPTX and Word exports come out on-brand and template-ready.

### Meeting Minutes

Record audio in-plugin or paste a transcript. Get structured minutes with agenda items, decisions, and action items — optionally classified by GTD context (`@office`, `@call`, `@errand`). Terminology dictionaries keep names and acronyms consistent. Export to Word with one click.

### Newsletter Digest

Connect your Gmail via a simple Apps Script. The plugin fetches unread newsletters, triages each one with AI, writes individual notes with key links, and synthesizes a thematic daily brief that groups stories across sources. Optional audio podcast generation reads you the brief.

**Google Tasks export** (optional, off by default). Sends the sweep tasks you approved to your own Google Tasks through a Google Apps Script that you deploy in your own account. The plugin contacts only your script at script.google.com, and no third party or server of ours is involved. The script holds a secret; whoever holds that secret and the link can read your list titles and create tasks in approved lists, and with automatic lists can also approve other lists. It cannot read, edit, complete or delete your other tasks. [What it can and cannot do](docs/google-script/README.md#what-the-script-can-and-cannot-do).

### Audio Narration

Turn any note into a spoken-audio MP3 — "read this note to me" — with an optional LLM pre-pass that summarises diagrams and large tables and expands acronyms for natural listening. A built-in player offers speed and skip controls. Cost is shown and confirmed before any API call.

### Intelligent Tagging

Auto-tag notes using your own taxonomy with 3-tier hierarchical tags. Match existing tags, generate new ones, or use a hybrid. Batch-tag entire folders. Visualize your tag network as an interactive D3.js graph.

### Semantic Search & RAG

7 embedding providers including a zero-setup local option (no API key needed). Find related notes in a persistent sidebar. Export search results as new notes. Every AI response can be grounded in your vault context.

---

## More features

<details>
<summary><strong>Smart Digitisation</strong> — extract text from photos of handwritten notes, whiteboards, and diagrams</summary>

- 5 modes: auto, handwriting, diagram, whiteboard, mixed
- Built-in sketch pad with pressure-sensitive drawing (perfect-freehand)
- Image compression with backlink-safe vault replacement
</details>

<details>
<summary><strong>Kindle Sync</strong> — import highlights from My Clippings.txt or Amazon cloud</summary>

- Differential sync (only new highlights)
- 4 highlight styles: blockquote, callout, bullet, plain
- Color grouping and cover images
- AI auto-tagging after import
</details>

<details>
<summary><strong>Mermaid Chat</strong> — conversational diagram editing with live preview</summary>

- Version history and line-level diff view
- Template library (built-in + custom)
- Multi-format export (SVG, PNG, .mermaid, canvas)
- Staleness detection when note content changes
- Convert between 12 diagram types
</details>

<details>
<summary><strong>Canvas Toolkit</strong> — 3 board types for visual thinking</summary>

- **Investigation Board** — RAG-based related note visualization
- **Context Board** — map embedded content (YouTube, PDF, web, audio)
- **Cluster Board** — tag-based grouping with LLM clustering
</details>

<details>
<summary><strong>Document Export</strong> — PDF, Word, PowerPoint, flashcards</summary>

- 5 color scheme presets + custom colors
- Configurable font family and size
- Flashcard export for Anki and Brainscape
</details>

<details>
<summary><strong>Translation</strong> — notes, selections, or multi-source</summary>

- 20+ target languages
- Smart dispatch: selection > multi-source > full note
- Translate URLs, YouTube, PDFs, documents, and audio
</details>

<details>
<summary><strong>Vault Tools</strong> — Quick Peek, Web Reader, Find Embeds, Bases integration</summary>

- **Quick Peek** — fast 1-paragraph triage of any embedded source
- **Web Reader** — batch URL triage and note creation
- **Find Embeds** — vault hygiene scan for orphaned assets
- **Keep for later** — park links, files and texts in a note, and work them in beside your own sentences
- **Obsidian Bases** — structured metadata and dashboard generation
</details>

---

## Supported Providers

Works with **14 cloud providers** and **5+ local options** — pick what fits your budget and privacy needs.

<details>
<summary>Full provider list</summary>

| Provider | Example Models |
|----------|---------------|
| **Anthropic** | Claude Opus 5.6, Sonnet 5.6, Haiku 5.5 |
| **OpenAI** | GPT-5.4, GPT-4o, o3, o4-mini |
| **Google Gemini** | Gemini 2.5 Pro, 2.5 Flash |
| **DeepSeek** | R1, V3 |
| **Groq** | Llama, Mixtral (fast inference) |
| **Mistral** | Large, Codestral |
| **Cohere** | Command R+ |
| **Grok** | Grok-2 |
| **OpenRouter** | 200+ models |
| **Requesty** | Multi-provider routing |
| **Amazon Bedrock** | Claude, Llama, Titan |
| **Google Vertex AI** | Gemini models |
| **Alibaba (Aliyun)** | Qwen models |
| **SiliconFlow** | Open-source models |

**Local**: Ollama, LM Studio, LocalAI, Jan, KoboldCpp

**Enterprise**: Azure AI Foundry — Claude + GPT + embeddings + Whisper under one resource, with flexible per-capability routing (use an Azure deployment, bring your own provider, or off) so any corporate Foundry works without silent fallbacks.

**Embeddings**: OpenAI, Gemini, Ollama, Cohere, Voyage AI, OpenRouter, Local ONNX (zero-setup, no API key)

</details>

---

## Privacy, network use and accounts

**No telemetry and no ads.** The plugin has no server of its own. Your notes stay on your device until you use a feature that sends text, audio or pictures to a service you chose. Folders you exclude are left out of search indexing, and protected folders are never changed.

**Accounts and cost.** The plugin is free. AI features need an account and an API key with a provider you choose, and most providers charge for use. With a local model (Ollama, LM Studio and similar) no account is needed.

**Online services.** Each one is contacted only when you use the feature named.

| Service | Why it is used |
|---|---|
| The AI provider you choose (see [Supported Providers](#supported-providers)), or your own Azure resource | Summaries, chat, tags, translation, minutes, transcription, spoken audio, reading pictures and PDFs, and the search index |
| Deepgram | Telling speakers apart in a recording, if you turn it on |
| Voyage AI, Cohere | Search index and picture search, if you choose them |
| Web pages, PDF links and Google Drive links | Fetching what you ask to summarise or read |
| Jina Reader (`r.jina.ai`) | Reading a web page that cannot be read directly. It receives the page address |
| Bright Data, Tavily, Claude web search | Web research, with your own key |
| YouTube, DuckDuckGo | Video captions, and finding resources |
| Amazon | Kindle highlights, if you connect your Amazon account |
| Your own Google Apps Scripts (`script.google.com`) | Newsletters from Gmail, Google Tasks and Drive folder lists, if you set them up |
| Plaud | Bringing in your recordings, through Plaud's own command-line tool |
| Hugging Face, jsDelivr | Downloading the built-in search model and the files that run it, only after you turn that model on |

**Files outside your vault (desktop only).** Each of these is off, or does nothing, until you choose the file or folder or start the action.

- **Files you pick** in a system window (audio, documents, OneDrive files) are read, and exports are saved where you choose.
- **Audio**: long recordings are cut and compressed in the system's temporary folder with FFmpeg, if you have it installed. The temporary files are removed afterwards.
- **Kindle Scribe and Import from Claude** read new files from the folder you choose. The Kindle clean-up moves older copies to the bin only when you ask it to.
- **Large-file offload** copies a file into your Google Drive for desktop folder, then moves the vault copy to the bin.
- **Live pack** keeps one file up to date in a Google Drive for desktop folder, for a project you choose to share with an AI app.
- **Plaud** starts Node.js and Plaud's command-line tool on your computer. The setup window can install that tool (`npm install -g @plaud-ai/cli`) and sign you in, only when you click.
- **Read-only connector** is a small local program that you can add to an AI app yourself. It reads only the notes inside the scope you set, and it can save new files to your vault only if you turn that on.

---

## Mobile

Works on iOS and Android — cloud providers, touch-optimized modals, audio recording with automatic codec negotiation, RAM-aware indexing.

## Languages

**English** interface. Output language is configurable independently — generated content (summaries, tags, minutes, translations) can target 20+ languages.

---

## Getting Started

1. **Install** — Community Plugins > Browse > search **AI Organiser** > Install > Enable
2. **Configure** — Settings > AI Organiser > select a provider and enter your API key
3. **Go** — Open the Command Picker (set a hotkey) and explore

<details>
<summary>Manual installation</summary>

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/Lbstrydom/ai-organiser/releases)
2. Create `<vault>/.obsidian/plugins/ai-organiser/`
3. Copy the three files into the folder
4. Reload Obsidian and enable in Settings > Community Plugins
</details>

---

<!-- arch-map-discoverability:start -->
## Architecture

See [`docs/architecture-map.md`](docs/architecture-map.md) — a generated
index of every symbol in this repo, grouped by domain, with Mermaid
diagrams. Regenerated on `/ship` or via `npm run arch:render`.
<!-- arch-map-discoverability:end -->

---

## Contributing

```bash
git clone https://github.com/Lbstrydom/ai-organiser.git
npm install
npm run dev    # watch mode
npm test       # 5700+ unit tests
npm run build  # production
```

See [AGENTS.md](AGENTS.md) for architecture documentation.

## License

GPL-3.0 — see [LICENSE](LICENSE).

## Support & feedback

- 🐛 **Found a bug or want a feature?** [Open an issue](https://github.com/Lbstrydom/ai-organiser/issues) — the best way to reach me. Issues are tracked and searchable, so others benefit from the answer too.
- ☕ **Enjoying it?** [Buy me a coffee](https://buymeacoffee.com/lbstrydom)
