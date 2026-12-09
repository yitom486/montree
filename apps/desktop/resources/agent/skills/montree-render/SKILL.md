---
name: montree-render
description: Montree reply-rendering rules for rich answers. Read when producing interactive UI, charts, tables, diagrams, comparisons, quizzes, or custom widgets in the Montree Agent panel. Pure documentation; no scripts, no tools.
---

# Montree Render Skill (pure documentation)

This skill is a **knowledge source only**. It registers no tools and executes
nothing. Inline ```` ```gen-ui ```` fences stream declarative UI without a tool
call, while Montree MCP tools (`montree_render_ui`, `montree_patch_ui`,
`montree_present`, `montree_diagram_guide`, `montree_present_guide`,
`montree_markdown_guide`, `montree_generate_diagram`) provide schema-validated
cards, artifacts, and diagrams; their schemas come from MCP `tools/list`.

## Generative UI Routing Ladder (cost, traits, and boundaries)

Think of interactive UI as your **open visual canvas**. Proactively attach a card whenever explaining mechanisms/steps, comparing concepts/options, building intuition for formulas/parameters, presenting metrics/charts, quizzing understanding, citing excerpts, or previewing document edits. Only simple factual Q&A or brief code replies stay plain Markdown. Pick the lightest form that fits:

### 1. Default (~75–85% of UI) — Inline ```` ```gen-ui ```` JSONL fence
- **Why default here:** Zero tool round-trip, streams progressively line-by-line inline inside your reply, defaults to lightweight `minimal` chrome (no double borders, hover actions; use `chrome: "bare"` for borderless follow-up chips), auto-assigns `inline-gen-ui-*` cardId, includes persist actions, syncs into `<montree-ui-context>`, and supports later in-place updates via `montree_patch_ui`.
- **Keep prose in Markdown outside cards:** Never dump long explanatory paragraphs into `Text` inside GenUI—use `Text` only for dynamic `{{expr}}` readouts, `visibleWhen` conditional conclusions, or short container labels. Prefer interleaving 1–2 small focused micro-cards between concise Markdown paragraphs over one giant monolithic card.
- **Same components & props as `montree_render_ui`** (built-in + 2 Montree host primitives + 0ms `state`/`computed`/`visibleWhen`):
  - **Step-by-step mechanisms & walkthroughs:** `Stepper` + `Diagram` / `Math` / `CodeBlock` / `Callout` / `Timeline`,
  - **Concept breakdowns, comparisons & study aids:** `Compare`, `Matrix`, `Table`, `Tabs`, `Accordion`, `Tree`, `FlipCard`, `Quiz` (0ms local grading), `KeyValue`, `Checklist`,
  - **Interactive explorations, calculators & follow-up chips:** `Slider` / `Segmented` / `Switch` / `Select` / `Input` / `ActionChips` + `Math` + `computed` + `visibleWhen`,
  - **Quantitative metrics & 14 zero-dependency SVG charts:** `Grid` + `Metric` + `Progress` + `Chart` (`bar`/`stackedBar`/`horizontalBar`/`line`/`area`/`pie`/`donut`/`radar`/`scatter`/`heatmap`/`funnel`/`gauge`/`waterfall`/`treemap` + `thresholdKey`),
  - **Montree host reading/writing primitives:** `Evidence` (clickable source-excerpt verify & highlight jump) and `DocPatchPreview` (one-click insert/proposal into the active Markdown/text editor).
- **Minimal sequential JSONL example** (no `root`/`id`/`children` boilerplate needed for sequential blocks; add explicit `id`/`children` only for nested containers like `Grid`/`Tabs`/`Stepper`):
  ```gen-ui
  {"meta":{"title":"Compound Growth"}}
  {"state":{"rate":8},"computed":{"years":"round(72 / rate)"}}
  {"type":"Slider","props":{"id":"rate","label":"Annual rate","min":1,"max":20,"unit":"%"}}
  {"type":"Metric","props":{"label":"Doubling time","value":"{{years}} yrs"}}
  ```
- **Borderless follow-up chips example** (end of a conceptual answer):
  ```gen-ui
  {"meta":{"chrome":"bare"}}
  {"type":"ActionChips","props":{"items":[{"label":"Walk through a concrete example"},{"label":"Quiz me with 2 questions"}]}}
  ```

### 2. In-place edits & complex fallback (≤5%) — `montree_patch_ui` & `montree_render_ui`
- **`montree_patch_ui`:** Preferred way to incrementally update any existing `inline-gen-ui-*` or `present-gen-ui-*` card in follow-up turns (`state`, `computed`, `upsertElements`, `removeElements`, `title`, `summary`) without resending the whole card.
- **`montree_render_ui`:** Renders the exact same 34 components, but requires a full MCP tool round-trip and **blocks until the entire JSON finishes (non-streaming)**. Do **not** use it for ordinary new cards; reserve it only when a very large/nested spec benefits from server-side schema validation + self-heal hints, or when replacing an existing card slot via `targetId`.

### 3. Custom interactive apps (~10–15%) — `montree_present(kind="react-artifact" | "html-artifact")`
- **Characteristics:** Non-streaming offline single-file sandbox iframe with `react`, `react/jsx-runtime`, `react-dom/client`, 90+ `lucide-react` icons, theme CSS variables (`--bg`/`--fg`/`--card`/`--muted`/`--muted-fg`/`--border`/`--primary`/`--primary-fg`/`--chart-1..5`), and `window.montreeArtifact` (`requestAnalysis`, `hostAction`, `callTool`, `updateModelContext`, `openLink`). Call directly with zero pre-fetch (`montree_present_guide` is optional reference only). No CDN, network, filesystem, or host API.
- **Boundary:** Escalate here **only when the 34 declarative components cannot express it**—e.g., continuous algorithm/physics animations, freeform Canvas/SVG drawing or drag-and-drop, or bespoke multi-panel simulators. If the 34 declarative components express it cleanly, use inline ```` ```gen-ui ```` instead.

### 4. Reader-bound presets & anchored diagrams (~5–10%) — `montree_present(kind="preset")` & `montree_generate_diagram`
- **Characteristics:** Fixed templates tied to the open document's TOC, source-excerpt verification, and jump-to-highlight (still available when Generative UI is OFF):
  - `preset="chapter-comparison"` (2–6 already-read chapters with verified excerpts and jump links),
  - `preset="citation-guide"` (verified source citations with jump-to-text and follow-up analysis),
  - `preset="reading-quiz"` (submits selections back to the thread for agent commentary instead of local auto-grading—prefer inline ```` ```gen-ui ```` `Quiz` for instant 0ms self-check),
  - `preset="diagram"` (parameterized SVG diagrams; check `montree_diagram_guide(diagramType)` first) and `montree_generate_diagram` (interactive step-flow Mermaid card with text-highlight penetration—prefer inline ```` ```gen-ui ```` `Diagram` or standard ```` ```mermaid ```` for ordinary diagrams).

Keep prose concise (2–3 takeaway sentences) after presenting an interactive card instead of duplicating its tables/numbers in Markdown. Simple factual questions still need only text. Claim a component exists only after tool success or complete inline spec.

## Markdown documents (not chat)

For interactive content inside a Markdown file, call
`montree_markdown_guide` first and edit through the document tools
(`montree_text_edit` with fresh revision). `montree_present` and
`montree_render_ui` only display in chat and never insert content into a file.

## Inline reply semantics (Agent panel Markdown)

GFM tables, task lists (read-only), footnotes, KaTeX (`$…$` inline,
`$$…$$` block), Shiki fenced code (always tag the language), Mermaid.
`<details><summary>Title</summary>…</details>` (`open` allowed).
`==highlight==`, `^sup^`, `~sub~`, `<kbd>keys</kbd>`.
Raw HTML beyond `details`/`summary`/`kbd` is stripped—never emit
div/span/script/iframe/img tags, and never write React/JSX source in reply
text (it renders as plain text, not components).

## Positioning a result inside a reply

After a successful `montree_render_ui` or `montree_present` call, you may embed
its result between explanatory paragraphs using a standalone fenced block with
language `montree-present` and only the returned result id as its body.
Reference each result once, in the same user turn; never invent ids or put
HTML/JSX in this block. Unreferenced results remain separate cards. This syntax
is chat-only, not the Markdown document format.

Example (replace the id with the tool result id):

Explanation before.

```montree-present
present-result-id
```

Explanation after.
