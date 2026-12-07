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

## Generative UI Philosophy (you own the design)

Think of interactive UI as your **open visual canvas**, not a fixed chart template. Whenever visual, structured, or interactive presentation helps the user understand better, proactively use Generative UI and choose the form freely with no fixed pattern:

- **Inline ```` ```gen-ui ```` JSONL fences:** Stream line-by-line inline with zero tool round-trip (`{"meta":{"title":"...","root":"r"}}`, `{"state":{...},"computed":{...}}`, `{"id":"r","type":"...","children":[...]}`, `{"op":"remove","id":"..."}`, or full spec JSON); same 31 built-in + 2 Montree host components (`Evidence`, `DocPatchPreview`) and 0ms `state`/`computed`/`visibleWhen`, auto `inline-gen-ui-*` cardId.
- **`montree_render_ui` & `montree_patch_ui`:** Schema-validated declarative UI (`present-gen-ui-*`) and in-place incremental patches (`targetId` supports both `present-gen-ui-*` and `inline-gen-ui-*`):
  - Step-by-step mechanisms & algorithm walkthroughs (`Stepper` + `Diagram` / `Math` / `CodeBlock` / `Callout`),
  - Concept breakdowns, comparisons & study aids (`Accordion`, `FlipCard`, `Compare`, `Matrix`, `Tree`, `Quiz`, `KeyValue`, `Tabs`, `Table`),
  - Interactive explorations & calculators (`Segmented` / `Switch` / `Slider` / `Select` / `Checklist` + `Math` + `computed` + `visibleWhen`),
  - Quantitative metrics & 14 zero-dependency SVG charts (`Grid` + `Metric` + `Chart` with `bar`/`stackedBar`/`horizontalBar`/`line`/`area`/`pie`/`donut`/`radar`/`scatter`/`heatmap`/`funnel`/`gauge`/`waterfall`/`treemap` + `thresholdKey`),
  - Montree host reading/writing primitives (`Evidence` for clickable source-excerpt jump & highlight; `DocPatchPreview` for one-click insert/proposal into the active Markdown/text editor).
- **`montree_present(kind="react-artifact" | "html-artifact")`:** Offline single-file sandbox iframe with `react`, `react/jsx-runtime`, `react-dom/client`, 90+ `lucide-react` icons, theme CSS variables (`--bg`/`--fg`/`--card`/`--muted`/`--muted-fg`/`--border`/`--primary`/`--primary-fg`/`--chart-1..5`), and `window.montreeArtifact` (`requestAnalysis`, `hostAction`, `callTool`, `updateModelContext`, `openLink`). Call directly with zero pre-fetch (`montree_present_guide` is optional reference only). No CDN, network, filesystem, or host API.
- **`montree_present(kind="preset")` & `montree_generate_diagram`:** Fixed-schema reading cards (`chapter-comparison` for 2–6 already-read chapters, `citation-guide`, `reading-quiz`) and parameterized SVG / Mermaid diagrams (`preset="diagram"`, check `montree_diagram_guide(diagramType)` first).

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
