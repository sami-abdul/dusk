# Command Inbox — Design System

## Mode & Point of View

- **Impeccable Mode:** Operate. Scanability, restraint, earned familiarity, and speed in task flow outrank ornament.
- **Visual World:** "The Calm Register" — warm archival paper in daylight (`#FAF8F4` canvas, `#F2EFE9` rail/chrome, `#FFFFFF` active card surface, `#E5E0D7` hairline borders, `#171614` ink, `#666159` secondary ink), paired with a deep obsidian charcoal dark mode (`#111110` canvas, `#181816` rail, `#1F1E1C` elevated card, `#2E2D29` hairline, `#F3F1EC` ink, `#9D978E` muted ink) for late-night triage.
- **Status Discipline:** Zero decorative color on quiet rows. Healthy systems recede into neutral muted ink. Crimson (`#C6332C` light / `#F0645B` dark) is reserved strictly for broken connectors, failed auth, or overdue urgent items. Amber (`#B86B11` / `#E5A040`) marks waiting-on-others or near-limit subscriptions. Slate-indigo (`#3255A4` / `#7C9EEB`) marks active selection and primary actions.

## Typography

- **Primary UI & Data Family:** `Inter` variable (`opsz` axis enabled so Fluid Functionalism ghost-span weight shifts incur zero reflow).
- **Editorial View Title Accent:** `Newsreader` serif strictly for top-level view headings ("Needs you", "You're caught up", "Workstreams") — never in buttons, badges, tables, or labels.
- **Data / Monospace:** `IBM Plex Mono` strictly for issue keys, PR numbers, timestamps (PKT), quota percentages, and command snippets, with `font-variant-numeric: tabular-nums`.
- **Scale:** Fixed `rem` scale (no fluid `clamp()` headings on Operate surfaces); body prose constrained to 65–72ch.

## Motion & Tactile Controls

- **Fluid Functionalism (`@fluid`):** Every list, sidebar nav, and row selection uses `useFluidHover` + `FluidHoverHighlight` and the three spring tokens (`spring.fast`, `spring.moderate`, `spring.slow`) wrapped in `<MotionConfig reducedMotion="user">`. Exits use each tier's `.exit` tween token.
- **Liquid Glass (`@/components/liquid-glass`, installed verbatim and unedited):** Used strictly for the tactile decision verbs where physical weight prevents mistakes or elevates flow:
  - `GlassSlideToConfirm`: irreversible human-confirm gates (approve outbound client draft, execute high-impact action).
  - `GlassActionButton`: async promise-bound dispatch buttons (`Take Default`, `Send to Thread`, `Switch Account`).
  - `GlassButtonGroup`: floating bottom card action dock (`Reply [R]`, Voice Mic `[Space]`, `Done [E]`, `Priority [P]`, `Hide [X]`).
  - `GlassTabs`: workspace lens switcher (`All`, `Workspace A`, `Workspace B`, `Personal`).
  - `GlassDateReel`: snooze and due-date picker.
  - `GlassToaster`: non-blocking confirmations with Undo.

## Craft Floor Rules

- No eyebrow kickers above headings.
- No nested cards or same-size stat-card grids standing in for real content.
- No one-sided colored bars down the edge of rounded boxes.
- No emoji or raw Unicode glyphs standing in for icons (use consistent stroke Lucide icons throughout).
- Theme browser defaults (`::selection`, `caret-color`, `:focus-visible`, subtle scrollbars, `tabular-nums`).
