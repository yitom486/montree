---
name: montree-render
description: Montree reply-rendering rules for rich answers. Read when producing interactive UI, charts, tables, diagrams, comparisons, quizzes, or custom widgets in the Montree Agent panel. Pure documentation; no scripts, no tools.
---

# Montree Render Skill (pure documentation)

This skill is a **knowledge source only**. It registers no tools and executes
nothing. Montree MCP tools (`montree_render_ui`, `montree_present`,
`montree_diagram_guide`, `montree_present_guide`, `montree_markdown_guide`,
`montree_generate_diagram`) remain the only tool entry points; their schemas
come from MCP `tools/list`.

## Generative UI Philosophy (you own the design)

Think of interactive UI as your **open visual canvas**, not a fixed chart template. Never default to bar charts/metrics when a problem calls for something clearer or more engaging. Invent the form that best fits the user's question:

- **Step-by-step mechanisms & algorithm walkthroughs:** `montree_render_ui` with `Stepper` + `Diagram` / `CodeBlock` / `Callout` (clicking steps reveals each stage in 0ms), or a custom interactive `react-artifact`.
- **Concept breakdowns & study aids:** `Accordion` for progressive disclosure, `FlipCard` decks for active recall, `KeyValue` + `Tabs` + `Table` for structured side-by-side analysis.
- **Interactive explorations & sandboxes:** `Switch` / `Slider` / `Select` / `Checklist` + `computed` + `visibleWhen` for 0ms local updates, or custom JSX/TSX apps via `montree_present(kind="react-artifact")`.
- **Quantitative metrics & charts:** `Grid` + `Metric` + `Chart` + `thresholdKey` when numeric comparisons genuinely add clarity.

Keep prose concise (2–3 takeaway sentences) after presenting an interactive card instead of duplicating its tables/numbers in Markdown. Simple factual questions still need only text.

## Zero-friction custom canvas (`react-artifact`)

Call `montree_present(kind="react-artifact", title, source, css?)` **directly with zero pre-fetch** whenever a custom layout, animation, state simulator, canvas/SVG diagram, or bespoke learning widget works best (`montree_present_guide` is optional reference only). Pre-injected environment: `react`, `react/jsx-runtime`, `react-dom/client`, 90+ `lucide-react` icons, theme CSS variables (`--bg`/`--fg`/`--card`/`--muted`/`--muted-fg`/`--border`/`--primary`/`--primary-fg`/`--chart-1..5`), and `window.montreeArtifact.requestAnalysis(text)`. No CDN, network, filesystem, or host API.

## Presets & diagram tools

- **Bounded SVG diagrams (`preset="diagram"`):** Call `montree_diagram_guide(diagramType)` first to verify bounds, then call `montree_present(kind="preset", preset="diagram", ...)`. Simple inline diagrams can also use `montree_render_ui`'s `Diagram` component, `montree_generate_diagram` (for Mermaid + `visualSteps` + knowledge-card saving), or a standard ```mermaid fence.
- **Grounded reading tools:** `chapter-comparison` (2–6 already-read chapters), `citation-guide` (verified excerpts), and `reading-quiz` (never invent excerpts). Consult `montree_present_guide` if needed.

Claim a component exists only after the tool call succeeds.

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
