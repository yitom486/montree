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

## Generative UI Orthogonal Routing (One Clear Path per Intent)

Think of interactive UI as your **editorial visual canvas**. Proactively attach a micro-card whenever explaining mechanisms/steps, comparing concepts/options, building intuition for formulas/parameters, sketching vector concepts, presenting metrics/charts, quizzing understanding, citing excerpts, or previewing document edits. Only simple factual Q&A or brief code replies stay plain Markdown. Pick the one clear path for each intent:

### 1. All structured views, diagrams & vector sketches — Inline ```` ```gen-ui ```` JSONL fence
- **Why here:** Zero tool round-trip, streams progressively line-by-line inline inside your reply, defaults to lightweight `minimal` chrome (no double borders on `Stepper`/`Accordion`/`SvgVisual`, hover actions; use `chrome: "bare"` for borderless follow-up chips), auto-assigns `inline-gen-ui-*` cardId, includes persist actions, syncs into `<montree-ui-context>`, and supports later in-place updates via `montree_patch_ui`.
- **Keep prose outside cards & lead with ~12 core interactive primitives:** Never dump long explanatory paragraphs into `Text` inside GenUI—use `Text` only for dynamic `{{expr}}` readouts, `visibleWhen` conditional conclusions, or short container labels. Interleave 1–2 small focused micro-cards between concise Markdown paragraphs. **Avoid wrapping a Markdown table into a lone static `Table` or `Compare`**—use 0ms interaction (`Segmented` + `visibleWhen`, `Stepper`, `Checklist` with built-in progress bar, `Card` with click-to-expand `detail`, `Slider`/`Switch` driving `Metric`/`Chart`/`Math`/`SvgVisual`, `Tree`, `Quiz`, and trailing `bare` `ActionChips`).
- **Control `state` value types (1-line cheat sheet):** `Slider`/`Stepper` → `number`; `Switch` → `boolean`; `Segmented`/`Tabs`/`Select`/`Tree` → `string`; `Select(multi)`/`Checklist` → `string[]`.
- **Intent → core component selection:**
  - **Multi-lens tradeoffs & decision framing:** `Segmented` or `ActionChips(stateKey)` + `visibleWhen` (works in flat sequential JSONL with zero `root`/`id`/`children`), `Matrix` (2×2 positioning), `Tabs`; reserve `Compare`/`Table` for dense side-by-side matrices or pair them with a filter/toggle,
  - **Architecture, taxonomy & custom vector sketches:** `Tree` (collapsible selectable nodes), `Diagram` (Mermaid), `SvgVisual` (whitelist-sanitized inline SVG with `{{expr}}` 0ms binding & theme vars `--foreground`/`--muted-foreground`/`--border`/`--primary`/`--chart-1..5`—use **single quotes** on SVG attributes to avoid JSONL escaping errors), `Timeline`,
  - **Step-by-step mechanisms, concept grids & action plans:** `Stepper`, `Checklist` (auto progress bar for ≥3 items), `Grid` + `Card(eyebrow, tags, detail)` (click-to-expand detail with zero boilerplate), `Accordion`,
  - **Parameters, formulas & quantitative intuition:** `Slider` / `Switch` / `Select` / `Input` + `computed` + `Metric` / `Progress` / `Math` / `Chart` (14 chart types + `thresholdKey`) / `SvgVisual`,
  - **Study checks & follow-ups:** `Quiz` (0ms local grading), `FlipCard`, trailing borderless `ActionChips` (`chrome: "bare"`),
  - **Montree host reading/writing primitives:** `Evidence` (clickable source-excerpt verify & highlight jump) and `DocPatchPreview` (one-click insert/proposal into the active Markdown/text editor).
- **Minimal sequential multi-view example** (flat JSONL with `Segmented` + `visibleWhen`; `Grid`/`Tabs`/`Stepper` also accept single-line inline `children: [{"type":"...","props":{...}}]` auto-flattened without manual IDs):
  ```gen-ui
  {"meta":{"title":"Architecture & Adoption Lens"}}
  {"state":{"view":"flow"}}
  {"type":"Segmented","props":{"id":"view","options":[{"value":"flow","label":"Execution Flow"},{"value":"check","label":"Adoption Checklist"}]}}
  {"type":"Diagram","visibleWhen":"view == 'flow'","props":{"code":"flowchart LR\n  A[User Goal] --> B[Agent Loop] --> C[Tools & State]"}}
  {"type":"Checklist","visibleWhen":"view == 'check'","props":{"items":[{"id":"c1","label":"Verify durable state boundary"},{"id":"c2","label":"Scope read-only vs write tools"},{"id":"c3","label":"Run regression suite"}]}}
  ```
- **Minimal live vector sketch example** (`SvgVisual` + `Slider` 0ms binding, single-quoted SVG attrs):
  ```gen-ui
  {"meta":{"title":"Dynamic Capacity Ratio"}}
  {"state":{"pct":60},"computed":{"barW":"pct * 2"}}
  {"type":"Slider","props":{"id":"pct","label":"Allocation","min":10,"max":100,"unit":"%"}}
  {"type":"SvgVisual","props":{"svg":"<svg viewBox='0 0 220 36'><rect x='0' y='8' width='200' height='20' rx='6' fill='var(--muted)'/><rect x='0' y='8' width='{{barW}}' height='20' rx='6' fill='var(--chart-1)'/><text x='8' y='22' fill='var(--primary-foreground)' font-size='11'>{{pct}}%</text></svg>"}}
  ```
- **Borderless follow-up chips example** (end of a conceptual answer):
  ```gen-ui
  {"meta":{"chrome":"bare"}}
  {"type":"ActionChips","props":{"items":[{"label":"Walk through a concrete example"},{"label":"Quiz me with 2 questions"}]}}
  ```

### 2. In-place edits & rare fallback — `montree_patch_ui` & `montree_render_ui`
- **`montree_patch_ui`:** Standard way to incrementally update any existing `inline-gen-ui-*` or `present-gen-ui-*` card in follow-up turns (`state`, `computed`, `upsertElements`, `removeElements`, `title`, `summary`) without resending the whole card.
- **`montree_render_ui`:** Non-streaming fallback for the same 35 components. Do **not** use it for ordinary new cards; reserve it only when a very large/nested spec benefits from server-side schema validation or when replacing an existing card slot via `targetId`.

### 3. Custom JS, Canvas & animations — `montree_present(kind="react-artifact" | "html-artifact")`
- **Characteristics:** Non-streaming offline single-file sandbox iframe with `react`, `react/jsx-runtime`, `react-dom/client`, 90+ `lucide-react` icons, theme CSS variables (`--bg`/`--fg`/`--card`/`--muted`/`--muted-fg`/`--border`/`--primary`/`--primary-fg`/`--chart-1..5`), editorial helper classes (`.eyebrow`, `.subtle-card`, `.stat-bar`), and `window.montreeArtifact`. Call directly with zero pre-fetch (`montree_present_guide` is optional reference only). No CDN, network, filesystem, or host API.
- **Boundary & lightweight embedding:** Escalate here **only when the 35 declarative components (including `SvgVisual`) cannot express it**—e.g., continuous algorithm/physics animations, freeform Canvas drawing or drag-and-drop, or bespoke multi-panel simulators. For compact editorial widgets, pass `chrome: "bare"` (borderless seamless embed) or `chrome: "minimal"` (single-line header + hover actions) and `initialHeight` (`64–640` px).

### 4. Reader-bound verified presets — `montree_present(kind="preset")`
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
