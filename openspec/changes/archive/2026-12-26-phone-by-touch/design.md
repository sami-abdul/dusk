## Context

About fifty files set heights of 20 to 32 pixels and letters of 9.5 to 11.5 pixels, each fit for a mouse. Comms and the open card ask whether the screen is a phone and pick larger sizes in code. Other work changes many of these files at the same time.

## Decisions

- **One file holds the rule.** `web/src/touch.css` sets the least size of buttons, rows, fields and text while the main pointer is a finger. New screens get it without knowing about it. Alternative rejected: larger sizes in every component, because each new one would forget it.
- **The pointer decides, not the width.** `(pointer: coarse)` is true on phones and tablets and false in a narrow window on a computer. Alternative rejected: the phone layout, because a tablet is used with a finger too.
- **A least size, not a size.** `min-height` and `min-width` only lift what is too small. What a component made larger on purpose stays as it is, and so does its height with a mouse.
- **44 pixels for everything, and 40 in a glass control.** That is what an open card and Comms have. Alternative rejected: 40 for the small buttons, because it saves a dozen pixels on a screen and leaves two rules. The glass controls are drawn at fixed sizes, and 40 is the largest of the filter in the top bar.
- **Letters get their floor when the page is built.** Sizes are written as `text-[11px]` in hundreds of places. A small step after Tailwind turns every size under 12 pixels into `max(11px, var(--least-text))`, and that variable is 0 with a mouse and 12 pixels with a finger. Alternatives rejected: changing the sizes in every file, and making the whole page larger, which also grows what is large enough.
- **What has to look small reaches past its own edge.** A switch, a small cross on a picture or a pill in a line of text keeps its look and takes a finger around it, as the switches in Settings do already. The rule leaves alone what is written like that, and the glass controls, which get their larger size where they are used.
- **The page takes the whole screen, and the shell keeps clear of its edges.** Each layer that covers the page does it for itself, because a layer may cover the notch with its colour but not with its words.

- **A turned phone gets its own arrangement of the list, and nothing else does.** It has about 390 pixels of height, and three lines of controls left room for one card. `turned` in `web/src/index.css` asks for a finger and for a low screen, so a low window on a computer keeps the lines it had. Alternative rejected: hiding the filter there, because a person who turns the phone would look for it.

## Risks / Trade-offs

- [Lists show fewer rows on a phone] → Rows of a list were tall enough before. Only menus and rows of buttons grow.
- [A button inside a line of text would tear the line apart] → Those few reach past their edge.
- [A drawing with small letters would grow too] → It sets the floor to 0 for itself.
