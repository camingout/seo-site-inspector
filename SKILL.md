# SEO Site Inspector — UI Design & Visual QA Skill

## Mandatory preflight

Before changing a page, route, layout, or visually meaningful component:

1. Read `DESIGN.md` in full.
2. Read the relevant official source section linked from its reference list. At minimum, choose the source that best matches the task:
   - hierarchy / whitespace / safe areas / resizing: Apple HIG Layout;
   - adaptive panes / responsive rearrangement: Material 3 canonical layouts;
   - spacing rhythm / grid / proximity: Fluent 2 Layout;
   - dense tables / enterprise data / information hierarchy: IBM Carbon.
3. Inspect the existing page, shared components, and styles before editing. Preserve existing behavior and data contracts.
4. State the intended hierarchy and desktop/tablet/mobile behavior in the implementation plan. Do not start with arbitrary CSS adjustments.

This is a required workflow, not optional background reading. If the document or official source cannot be accessed, say so and do not claim it was reviewed.

## Product-specific design rules

- Product: private technical SEO workspace for small and medium website owners; explain findings without hiding technical depth.
- Design foundation: adapted IBM Carbon for data/report structure; Apple HIG for hierarchy and breathing room; Fluent 2 4 px spacing; Material 3 adaptive composition.
- Preserve existing dark navy / slate / sky visual language.
- Use semantic design tokens from `DESIGN.md`. Avoid introducing raw hex colors, arbitrary spacing, new shadows, or inconsistent radii.
- Keep the actionable summary high in the report. The first viewport should communicate the result and the next action.
- Progressive disclosure: summary first, evidence and technical details remain accessible.
- Distinguish confirmed issues, hypotheses, recommendations, and insufficient data.
- Do not infer root causes or page roles from superficial URL similarity.
- Avoid nested card-in-card borders. Use alignment, spacing, and separators first.
- Keep the same meaning and core actions across breakpoints. Reflow, resize, then selectively disclose secondary content.
- Long URLs and text must not cause page-level horizontal overflow.
- Do not reduce essential text size to force content into a row.
- Use accessible labels, keyboard focus, text status labels, and mobile touch targets.
- Do not add a component framework or alter audit behavior merely to satisfy visual styling.

## Required implementation loop

1. Read and inspect.
2. Define expected states and responsive behavior.
3. Implement with tokens and existing Next.js / React / Tailwind stack.
4. Run relevant tests plus formatting, lint, typecheck, and build.
5. Start the real application with its valid development environment.
6. Render the actual route and capture screenshots at:
   - desktop: 1440 × 1000;
   - tablet: 768 × 1024;
   - mobile: 390 × 844;
   - narrow mobile: 320 × 800 when layout sensitivity warrants it.
7. Open and inspect every screenshot. A successful build is not visual verification.
8. Fix visible defects (misalignment, poor spacing, hierarchy, clipping, overflow, wrapping, overlap, contrast, touch target) and repeat capture + inspection.
9. Only finish when all target viewports pass or a concrete blocker is documented.

Use the exact Playwright CLI screenshot commands in `DESIGN.md`. Do not invent screenshots, use mockups as proof, or claim that an unrendered page was checked.

## Safe testing

- Prefer local development or an isolated test deployment with fixture data.
- Do not restart or modify production audits or production data for visual testing.
- Do not add schema changes or dependencies without a clear need and explicit approval where required.
- Keep screenshots in `artifacts/visual/`; do not commit sensitive production data, tokens, private URLs, or customer content.
- If a state cannot be rendered without production data, document the limitation and use a sanitized fixture rather than changing production.

## Completion report

Report:
- files/components changed;
- relevant official guidance consulted;
- validation commands and results;
- actual viewport sizes rendered;
- screenshot locations and visual defects fixed;
- remaining issues or blockers.

Never state "visually verified" unless the screenshots were actually rendered and inspected.
