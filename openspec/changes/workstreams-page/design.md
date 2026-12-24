## Context

`find-workstreams` gives the list, the detail of one workstream, the changes and a way back. This change draws it. Comms already has a list, a panel that folds, menus, sizes for a mouse and for fingers, and words that several parts share. The page takes over these parts and their rules.

## Decisions

- **One wide list with a panel, not three columns.** A person comes here for an overview. Comms has a middle column because a conversation is read there. Here a row opens in place for its tasks.
- **Quiet ones fold inside their group.** The group stays whole, and moving work between groups needs all of it. One fold at the end of the page would tear groups apart.
- **Pinned ones have a part of their own on top**, with their group beside the standing. Pinned inside the group would not bring them to the top.
- **The first one that needs the person is chosen when the page opens, and nothing is unfolded.** The whole list is in view, and the panel already says something.
- **The server's order and words stand.** `standing`, `status`, `next`, `waitsOn` and `waits` come from the server, so the page, setup and the search say the same. The page orders by `standing` and keeps the server's order among equals.
- **Changes show at once.** A change is drawn over the server's list until the server answers, so a list that arrives meanwhile does not undo it on screen. A refused change goes away again, with the server's words.
- **One Undo.** The server gives a token with each change. The note after a change holds it. The next change replaces it.
- **The list does not jump.** New data while someone reads it keeps the chosen one, the unfolded one and the place of the row under the mouse.
- **What belongs to no workstream opens in the panel, not in the list.** A group can hold hundreds of such tasks and pull requests. Below the group they would push every other group away. The panel has room for a search, and a phone shows it as a page. Up to eight stand there without a search.
- **What a row holds is read when somebody comes near it.** The list carries numbers only. The tasks of a row are read once the mouse rests on it, when it is chosen, and for a search in all of them, four at a time. A search says how many are still to come.
- **The older board until the first look.** The page needs a list. On an install where nothing was looked for yet, the board of tracker projects stays, so nobody loses what they have today.

## Risks

- A list from rules alone can be long and flat. The fold, the search and the tabs carry that. A made-up list of 60 workstreams is looked at.
- Names from the person's life are long and in any language. They are cut with dots at one line in the list, and whole in the panel.
- Dragging has no equal on a phone and for the keyboard. Everything it does is in the menu too.
