# Command Inbox: Design System

## Mode & Visual World

- **Impeccable Mode:** Operate. Scanability, crisp urgency hierarchy, cool atmospheric depth, and tactile speed in task flow outrank decorative noise.
- **Visual World ("Nocturne" Dark Default + "Ice" Cool Light):**
  - **Nocturne (`.dark`, default):** Deep midnight indigo canvas (`#070A13`), rail (`#0A0E1A`), solid surfaces (`#10152A` / `#161C36`), crisp hairlines (`#14192B` / `#1F253D`), luminous cool ink (`#EDF1FF` / `#AAB3D0` / `#7F8AAD`), electric sapphire accent (`#7C9DFF`), cyan (`#4FD6F0`), violet (`#A990FF`), emerald (`#3FDBA0`), layered over a fixed sapphire/violet/cyan ambient radial aura (`body::before`) that shifts bottom glow to rose (`data-queue-tone="urgent"`) when urgent asks are open.
  - **Ice (`:root`, light):** Cool frost canvas (`#F2F5FC`), slate-blue rail (`#E8EDF8`), crisp white surfaces (`#FFFFFF`), cobalt accent (`#2B55E0`), cool hairlines (`#DCE1EC`).
- **Urgency Color Discipline:** Priority and time are distinct visual channels with WCAG-AA contrast across both themes:
  - **Urgent:** Crimson-rose (`#FF4D6A` dark / `#E11D48` light), floating 3x24px capsule, 8px glowing dot with 2.4s ping ring, tinted kind icon, and `"Urgent"` pill.
  - **High:** Amber (`#FFB224` dark / `#DB5205` light), floating 3x24px capsule, 8px static glow dot, tinted kind icon.
  - **Normal:** Ice blue (`#5CB0FF` dark / `#1F6FDB` light), 60% capsule, 6px dot.
  - **Low:** Slate (`#66719A` dark / `#7A84A0` light), 6px muted dot, no capsule.
  - **Due Chips:** Overdue uses crimson soft/ink (`Overdue 2h`), due within 24h uses amber soft/ink (`Due 3h`), later uses neutral mono (`Sat 11:00`).

## Typography

- **Self-hosted Variable Fonts (zero external font CDN requests):**
  - **UI & Body:** `Inter Variable` (`@fontsource-variable/inter/opsz.css`, optical sizing enabled for zero-reflow weight shifts).
  - **Display Headings & Empty States:** `Mona Sans Variable` (`@fontsource-variable/mona-sans/wdth.css`, `wght 620, wdth 112`).
  - **Counters, Timestamps & Keys:** `Geist Mono Variable` (`@fontsource-variable/geist-mono`, `tabular-nums`).

## Motion & Tactile Controls

- **Fluid Functionalism (`@fluid`):** Navigation rails, lists, and row selection use `useFluidHover` + `FluidHoverHighlight`, gliding `layoutId` pills (`rail-active`, `queue-selected`), and the three spring tiers (`spring.fast`, `spring.moderate`, `spring.slow`) inside `<MotionConfig reducedMotion="user">`.
- **Liquid Glass (`@/components/liquid-glass`, installed verbatim and unedited):** Used purposefully over the cool ambient aura:
  - `GlassCounter`: rolling digit drums on left-rail notification badges.
  - `GlassTabs`: workspace isolation switcher (`All`, workspaces).
  - `GlassActionButton`: async promise-bound dispatch controls (`Take Default`, `Send`, `Unlock session`).
  - `GlassButtonGroup`: header/dock action group (`Done`, `Snooze`, `Priority`, `Hide`).
  - `GlassSlideToConfirm`: irreversible human-confirm gates for outbound drafts.
  - `GlassToaster`: non-blocking confirmations with Undo.
- **Reduced Motion:** `prefers-reduced-motion: reduce` disables ambient pings, breathing dots, aura transitions, and drum blur while keeping clarity intact.

## Craft Floor Rules

- No eyebrow kickers above headings.
- No nested cards or stat-card walls standing in for real content.
- No full-height one-sided border stripes on rounded boxes (floating rounded capsules inset from the edge are allowed).
- No emoji or raw Unicode glyphs standing in for icons (use consistent stroke Lucide icons).
- Theme browser defaults (`::selection`, `caret-color`, `:focus-visible`, subtle scrollbars, `tabular-nums`).
