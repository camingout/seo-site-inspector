# SEO Site Inspector — Design System

> Product design contract for the private technical SEO workspace. This document is the source of truth for visual decisions. It adapts Carbon's data-oriented patterns, Apple HIG hierarchy, Fluent 2's 4 px spacing discipline, and Material 3's adaptive layout principles. It is not a mandate to copy any vendor's visual language.

## 1. Product and audience

SEO Site Inspector is a pocket-sized technical SEO tool for owners and operators of small and medium websites. It complements specialist crawlers; it must not look or behave like an enterprise BI console.

Primary user need: understand what is wrong, where it occurs, and what to do next without needing to be an SEO specialist.

Design priorities, in order:

1. Clarity before density: show the short actionable summary before diagnostic detail.
2. Trust: distinguish confirmed failures, hypotheses, recommendations, and insufficient data.
3. Progressive disclosure: concise first screen; evidence, URLs, and raw checks remain available below or behind disclosure.
4. Calm technical workspace: dark neutral surfaces, restrained accent color, severity colors only for meaningful status.
5. Responsive continuity: same information and capabilities across widths; composition changes, not product semantics.

## 2. Design-system decision

### Primary foundation: IBM Carbon (adapted)

Carbon is the best structural fit for technical findings, dense tables, status communication, and enterprise-like data without forcing a generic dashboard aesthetic. Use its spacing, grouping, productive typography, and data-table discipline as references, not its full component package.

### Adopted principles from the other systems

- Apple HIG: strongest content first; align related content; use negative space to establish hierarchy; adapt to available window size; respect text scaling and safe interaction areas.
- Material 3: use compact / medium / expanded layout classes; prefer fluid layouts that can reorganize between breakpoints; use list-detail and supporting-pane patterns where they genuinely help.
- Fluent 2: use a 4 px base spacing rhythm; proximity communicates relationship; allow responsive spacing changes; keep interactive targets comfortably usable.

### What we deliberately do not adopt

- No wholesale Carbon/Material/Fluent component dependency.
- No arbitrary shadows, gradients, glass effects, or decorative cards.
- No color-only severity communication.
- No fixed desktop canvas on mobile; no horizontal page overflow.
- No device detection when a container or viewport breakpoint is sufficient.

## 3. Design tokens

The existing dark navy / slate / sky visual language is retained and formalized. Tokens below are the default contract for new or refactored UI. Existing component styles may be migrated incrementally; do not trigger a site-wide visual rewrite as part of an unrelated task.

### 3.1 Color

| Token | Value | Usage |
|---|---|---|
| `--color-canvas` | `#0B1020` | App background |
| `--color-surface-1` | `#0F172A` | Primary panel / section surface |
| `--color-surface-2` | `#111C32` | Raised / nested surface, use sparingly |
| `--color-surface-3` | `#1E293B` | Hover, selected, subtle emphasis |
| `--color-border` | `#334155` | Default separators and outlines |
| `--color-border-strong` | `#475569` | Stronger boundaries |
| `--color-text-primary` | `#E8EDF7` | Primary text |
| `--color-text-secondary` | `#A8B4C7` | Supporting text |
| `--color-text-muted` | `#718096` | Tertiary metadata; never essential instructions |
| `--color-accent` | `#38BDF8` | Primary action, links, focus accent |
| `--color-accent-strong` | `#0EA5E9` | Hover / active accent |
| `--color-accent-contrast` | `#071521` | Text/icons on accent fill |
| `--color-success` | `#34D399` | Passed / healthy |
| `--color-warning` | `#FBBF24` | Caution / incomplete |
| `--color-danger` | `#F87171` | Confirmed error / critical |
| `--color-info` | `#60A5FA` | Informational state |

Severity colors must be accompanied by text, icon, or explicit status label. Do not use danger red for hypotheses or ordinary recommendations. Preserve accessible contrast; verify actual foreground/background pairs rather than assuming token names guarantee contrast.

### 3.2 Typography

- Preferred stack: `Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`.
- Do not add a remote font request as a prerequisite for rendering. If Inter is not locally available, system fallback is intentional.
- Base body size: 14 px on dense desktop UI, 16 px for explanatory / introductory copy.
- Body line-height: 1.5; compact data labels may use 1.35.
- Use a restrained scale: 12 / 14 / 16 / 20 / 24 / 30 / 36 px.
- Page title: 24–30 px, semibold; section heading: 18–20 px; card/region heading: 16 px; body: 14–16 px; metadata: 12 px.
- Use tabular numerals for scores, counts, dates, and measurements when alignment matters.
- Do not shrink essential mobile text to fit a row. Wrap, stack, or allow a local horizontal scroller for genuinely tabular data.

### 3.3 Spacing

4 px base unit, inspired by Fluent 2 and Carbon's flexible increments.

| Token | Value | Typical use |
|---|---:|---|
| `space-0` | 0 px | Reset |
| `space-1` | 4 px | Icon/text micro-gap |
| `space-2` | 8 px | Tight control spacing |
| `space-3` | 12 px | Compact component padding |
| `space-4` | 16 px | Default component gap |
| `space-5` | 20 px | Dense section gap |
| `space-6` | 24 px | Standard panel padding |
| `space-8` | 32 px | Section separation |
| `space-10` | 40 px | Large group separation |
| `space-12` | 48 px | Page-level breathing room |
| `space-16` | 64 px | Exceptional hero / page spacing |

Prefer these steps. Values 2, 6, and 10 px are permitted for optical alignment, icon boxes, and borders only—not as an alternate spacing scale.

### 3.4 Grid and content width

- Main content max width: 1280 px (existing `max-w-7xl`).
- Desktop: 12-column conceptual grid; 24 px gutters; 32 px outer page padding.
- Tablet: 8-column conceptual grid; 20–24 px gutters; 24 px outer padding.
- Mobile: 4-column conceptual grid; 16 px gutters; 16 px outer padding (12 px only for compact header/control groups).
- Long-form explanatory text should target 60–80 characters per line where practical.
- Use fluid columns with `minmax(0, 1fr)`; always apply `min-w-0` to flex/grid children that contain long URLs, tables, or user content.
- A table may scroll inside its own bounded region; the document/page must not scroll horizontally.

### 3.5 Breakpoints

Use content-driven breakpoints, not device labels. Tailwind defaults are the implementation baseline:

| Token | Width | Layout behavior |
|---|---:|---|
| `sm` | 640 px | Compact controls can gain labels / horizontal alignment |
| `md` | 768 px | Tablet composition; split simple two-column regions when viable |
| `lg` | 1024 px | Expanded workspace; desktop report composition |
| `xl` | 1280 px | Full content width / multi-column data views |
| `2xl` | 1536 px | Keep content capped; do not stretch text lines indefinitely |

Test at 390 px (mobile), 768 px (tablet), and 1440 px (desktop). Also check the 320 px minimum and one in-between width when a layout is complex. Breakpoints may be adjusted only when the content itself demonstrates the need.

### 3.6 Radius, borders, and elevation

| Token | Value | Usage |
|---|---:|---|
| `radius-sm` | 6 px | Inputs, compact badges |
| `radius-md` | 8 px | Buttons, small controls |
| `radius-lg` | 12 px | Standard panels |
| `radius-xl` | 16 px | Major feature region only |
| `radius-pill` | 9999 px | Status chips / tags |
| `border-width` | 1 px | Default |
| `shadow-header` | subtle | Fixed header separation only |
| `shadow-panel` | none by default | Prefer surface contrast and border |

Avoid nested card-in-card outlines. A section inside a panel should usually use spacing, a heading, or a divider—not another full border and shadow. Use elevation only to communicate real stacking or interaction.

### 3.7 Component dimensions

- Primary button: minimum 40 px high desktop; 44 px high mobile.
- Icon-only button: at least 40 × 40 px desktop; 44 × 44 px mobile.
- Inputs: 40–44 px high; multiline controls grow with content.
- Status chip: 24–28 px high, readable label.
- Standard panel padding: 24 px desktop, 20 px tablet, 16 px mobile.
- Dense table row: 44 px minimum; allow expansion for wrapped content.
- Focus ring: 2 px accent with visible offset; never remove keyboard focus indication.
- Disabled, hover, active, focus, loading, and error states must be designed—not inferred from color alone.

## 4. Layout patterns for this product

### Audit workspace

- Keep the fixed header compact and stable.
- On wide screens, arrange new-audit controls and the main result as a balanced workspace only when content allows; on narrow screens stack form before result.
- Preserve the short actionable summary at the top of the report, before technical deep detail.
- Keep site URL, audit type, status, and key outcome easy to identify.
- Avoid decorative panels around every group.

### Actionable report

- First viewport answers: what is wrong, where to start, and what is the next action?
- Group findings by a defensible shared signature or page role. Do not infer a common root cause from URL similarity alone.
- Confirmed issue, hypothesis, recommendation, and insufficient data must be visually distinct and textually explicit.
- Show one representative URL and a count/list of similar URLs; expose evidence on demand.
- Keep raw checks and technical evidence available. Do not remove data to simplify the surface.

### Tables and long technical values

- Use stable column alignment, clear headers, and readable row density.
- Long URLs and code-like values must wrap or use a local overflow container with an accessible label.
- Keep controls reachable when a table scrolls; sticky headers are acceptable if they do not obscure content.
- Mobile may transform a row into a stacked key/value layout when this preserves meaning better than horizontal scrolling.

## 5. Responsive behavior

Responsive changes should follow this order:

1. Reflow: move columns into a vertical sequence.
2. Resize: reduce outer padding and gaps by one spacing step.
3. Simplify: hide nonessential metadata behind disclosure; never hide a critical warning or primary action.
4. Adapt interaction: use larger touch targets and avoid hover-only affordances.
5. Localize overflow: if data is inherently tabular, scroll the table region—not the whole page.

Do not use fixed widths for primary content. Avoid fixed heights for text containers. Use `min-height` only where it stabilizes a meaningful region. Test long Ukrainian labels, long domains, long URLs, empty states, error states, and large counts.

## 6. Accessibility and interaction

- Semantic headings must follow a logical order.
- Controls require accessible names; icon-only controls require an accessible label.
- Keyboard focus must be visible; interactive elements must be keyboard operable.
- Status must not rely on color alone.
- Respect reduced-motion preferences; animation is feedback, not decoration.
- Do not disable browser zoom or text resizing.
- Support Ukrainian text length and preserve layout for translated content.
- Keep touch targets at least 44 × 44 px where practical on mobile.

## 7. Implementation mapping

- CSS custom properties in `apps/web/src/app/globals.css` are the source of truth for semantic tokens.
- Tailwind utility classes may consume tokens; do not scatter new raw hex values, arbitrary spacing, or inconsistent radii through components.
- Keep existing component APIs and behavior stable unless the task explicitly changes them.
- Do not introduce a UI framework solely to implement these tokens.
- Prefer shared primitives only when at least two real use cases exist; avoid premature abstraction.

## 8. Visual QA: required workflow

Every page-level design change and every meaningful component layout change must follow this loop:

1. **Read** this document and the relevant official reference section(s) before implementation. Read `SKILL.md` for the agent workflow.
2. **Inspect** the current page and component composition. Record the target states and content lengths.
3. **Design** the hierarchy and responsive behavior before changing markup.
4. **Implement** using the tokens and existing stack.
5. **Run validation**: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, relevant tests, and `pnpm build` as applicable.
6. **Render** the actual running page, not a mock or a guessed screenshot.
7. **Capture** desktop 1440 × 1000, tablet 768 × 1024, and mobile 390 × 844. Also test 320 px when mobile layout is sensitive.
8. **Inspect** every screenshot at readable scale. Check alignment, hierarchy, whitespace, clipping, overflow, text wrapping, control size, contrast, and sticky/fixed overlays.
9. **Fix** every reproducible visual defect found. Repeat rendering and screenshot review until the three target sizes pass.
10. **Report** what was rendered, exact viewport sizes, screenshots/artifacts, checks run, and any limitation. Never claim visual verification if screenshots were not actually inspected.

### Local rendering and screenshot commands

Start the app with the project's configured environment:

```bash
pnpm install --frozen-lockfile
pnpm dev
```

In a second terminal, install the browser once and capture the page:

```bash
npx --yes playwright@1.56.1 install chromium
mkdir -p artifacts/visual
npx --yes playwright@1.56.1 screenshot --browser chromium --viewport-size="1440,1000" http://localhost:3000 artifacts/visual/desktop-1440.png
npx --yes playwright@1.56.1 screenshot --browser chromium --viewport-size="768,1024" http://localhost:3000 artifacts/visual/tablet-768.png
npx --yes playwright@1.56.1 screenshot --browser chromium --viewport-size="390,844" --full-page http://localhost:3000 artifacts/visual/mobile-390.png
npx --yes playwright@1.56.1 screenshot --browser chromium --viewport-size="320,800" --full-page http://localhost:3000 artifacts/visual/mobile-320.png
```

If the page requires a saved audit or a particular state, prepare that state using a safe test fixture or a non-production test environment. Never mutate production audit data just to obtain a screenshot.

### Visual acceptance checklist

- [ ] Main content is aligned to one consistent page grid.
- [ ] Primary result and next action are visually obvious within the first viewport.
- [ ] Related content is grouped by spacing and hierarchy, not excessive nested cards.
- [ ] No page-level horizontal overflow at 320 / 390 / 768 / 1440 px.
- [ ] No clipped text, overlapping controls, or obscured sticky content.
- [ ] Long URLs, domains, and Ukrainian labels remain readable.
- [ ] Desktop, tablet, and mobile preserve the same product meaning and primary actions.
- [ ] Touch targets and keyboard focus are usable.
- [ ] Severity/status is communicated by text as well as color.
- [ ] Screenshots were actually opened and inspected after the final change.

## 9. Official reference material

- Apple Human Interface Guidelines — Layout: https://developer.apple.com/design/human-interface-guidelines/layout
- Material Design 3 — Canonical layout examples: https://m3.material.io/foundations/layout/canonical-examples/overview
- Fluent 2 — Layout: https://fluent2.microsoft.design/layout
- IBM Carbon — Spacing: https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview

For new work, consult the specific official topic relevant to the component (for example Carbon data table, Material adaptive layouts, Apple typography/accessibility, Fluent component states). This document is the product-specific synthesis; official guidance remains the reference for platform principles.
