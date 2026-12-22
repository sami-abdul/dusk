## Context

The WhatsApp desktop app for macOS is a Catalyst build of the iOS app and keeps its messages in a Core Data SQLite store, `ChatStorage.sqlite`, inside the app group container `group.net.whatsapp.WhatsApp.shared`. Its schema is the one public forensic write-ups and open-source exporters describe for iOS:

- `ZWACHATSESSION`: one row per chat. `Z_PK`, `ZCONTACTJID` (`<phone>@s.whatsapp.net` for a person, `<id>@g.us` for a group, `status@broadcast` for Status, `<id>@lid` for a person known only by a linked ID), `ZPARTNERNAME`, `ZLASTMESSAGEDATE`, `ZSESSIONTYPE` (0 person, 1 group, 2 broadcast list, 3 status), and on most versions `ZARCHIVED`, `ZHIDDEN`, `ZREMOVED`.
- `ZWAMESSAGE`: one row per message. `Z_PK`, `ZCHATSESSION`, `ZISFROMME`, `ZTEXT`, `ZMESSAGEDATE`, and usually `ZMESSAGETYPE`, `ZGROUPMEMBER`, `ZSTANZAID`, `ZFROMJID`.
- `ZWAGROUPMEMBER`: `Z_PK`, `ZMEMBERJID`, `ZCONTACTNAME`, `ZFIRSTNAME`.
- `ZWAPROFILEPUSHNAME`: `ZJID`, `ZPUSHNAME`.

Dates are seconds since 1 January 2001 (Core Data's reference date). The operator's Mac has the app and the file; its schema on that version is not verified, and this host is Linux with no WhatsApp, so every test uses synthetic fixture databases.

## Goals / Non-Goals

Goals: a newcomer on a Mac connects WhatsApp in a few clicks, picks chats, sees waiting chats in Comms, and replies through WhatsApp itself. WhatsApp is never disturbed and never sent to.

Non-goals: sending messages, reading media files, a WhatsApp Web or linked-device session, the WhatsApp Business API, and any other operating system.

## Decisions

### Read the live file read-only, briefly

The reader opens the database with `node:sqlite` in read-only mode, runs its queries and closes it within the same call. It never runs a `PRAGMA` that writes, never checkpoints and never changes the journal mode. In WAL mode a reader does not block WhatsApp's writer, and a short read does not hold back its checkpoints for long. It reads again only when the size or modification time of the database or its `-wal` file changed since the last read; otherwise the last result is reused.

Rejected: copying the database to a temporary folder before each read, because the file can be hundreds of megabytes and changes with every message, and a copy taken while WhatsApp writes can be torn. Rejected: SQLite's `immutable=1`, because it promises SQLite the file never changes and can return torn reads while WhatsApp writes.

### Check the schema before reading

Before each read the reader lists the columns of the tables it uses. Required: `ZWACHATSESSION` with `Z_PK`, `ZCONTACTJID`, `ZPARTNERNAME`, `ZLASTMESSAGEDATE`, `ZSESSIONTYPE`, and `ZWAMESSAGE` with `Z_PK`, `ZCHATSESSION`, `ZISFROMME`, `ZTEXT`, `ZMESSAGEDATE`. Everything else is optional and its query part is left out when absent. A missing required table or column gives the state `schema_mismatch` with the missing names, and the status says WhatsApp's storage looks different from what Dusk knows, so nothing is read. The inbox keeps what it stored.

### Consent first, then Full Disk Access

Until the user presses Connect, the status looks only at the platform and whether the app or its container folder exists; it never opens the database. Connect stores the consent time and tries the read. On macOS, a process without Full Disk Access gets `EPERM` or `EACCES` when it opens a file in another app's group container, which gives the state `needs_full_disk_access`. The status then names the app to grant: the terminal from `TERM_PROGRAM` or `__CFBundleIdentifier` when Dusk was started from one, otherwise the Node.js binary (`process.execPath`) that runs Dusk as a background service, with the System Settings link `x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles`. macOS applies the grant only to a process started after it, so the steps end with restarting Dusk.

### Chat selection

The settings live in the `meta` table under one key: the consent time, `allChats`, and the chosen chat IDs (the JIDs). The picker's Select all sets `allChats`, which also covers chats that start later; picking chats one by one stores the list. Status and broadcast lists are never listed. Archived chats are listed and marked. Changing the selection removes the stored conversations of chats no longer chosen, and Disconnect clears the settings and removes every stored WhatsApp desktop conversation, because the user withdrew their permission.

### Inbox items

Each chosen chat with a message in the last 7 days becomes one `CommsItem` with channel `WhatsApp`, conversation key `whatsapp-mac:<jid>`, no source file and no thread. The newest 40 messages are kept. `ZISFROMME` marks the user's own messages, so attention does not depend on configured operator names. Messages of type 6 (group events) are skipped, and media with no text is shown as a short label such as `[Photo]`. Attention comes from `classifyCommsAttention`, the same rule as the vault logs. The workspace comes from `classifyWorkspace` on the chat name. Items without a source file are left alone by the vault snapshot pruning in `db.ts`.

### Replies

`whatsappReplyTarget` in `packages/shared/src/whatsapp.ts` reads the conversation key. A person's chat with a phone JID gives `whatsapp://send?phone=<digits>&text=<reply>`, which opens the chat with the reply typed in; the user presses Send. A group (`@g.us`) or a linked-ID chat (`@lid`) has no link that fills a reply into that chat, so Dusk copies the reply to the clipboard and opens `whatsapp://`, and tells the user to open the chat, paste and press Send. Rejected for groups: an invite link, because it joins a group instead of opening it and needs an admin's code; `wa.me` links, because they send the reply text through a web page.

Once the user's reply is in WhatsApp's database, the next read sees `ZISFROMME` as the newest message and the conversation stops waiting.

### Where it shows

`/api/whatsapp` (status), `/api/whatsapp/connect`, `/api/whatsapp/chats`, `/api/whatsapp/selection` and `/api/whatsapp/disconnect`, all behind the server's existing sign-in hook. The web component `WhatsAppConnectPanel` holds the status, the Full Disk Access steps and the picker, so setup's step 4 can show it once its per-integration Connect action lands (another change rebuilds that step). Settings, Connectors shows it now.

### The catalog entry

The OAuth catalog lists services signed into over OAuth. WhatsApp on the Mac has no sign-in, so its placeholder entry is removed rather than given a fake OAuth block, and WhatsApp gets its own section. The vault freshness check `connector:whatsapp-bridge` in `collectors/health.ts` stays, because it watches the operator's existing bridge logs on hosts with a vault.

## Risks / Trade-offs

- The schema on the operator's WhatsApp version may differ. The reader fails safe with the missing names, and the operator's report says what to check.
- A WhatsApp update can rename columns at any time. The same check catches it.
- Full Disk Access is broad. Dusk asks for it only after Connect, says why, and reads only the chosen chats.
- Contacts' names come from the chat name WhatsApp shows; group members without a saved name show as their push name or number.

## Corrected at archive, 2026-12-22

Later pull requests changed the code after this change merged. Its spec delta was corrected to match main at 816461b before archiving:

- `whatsapp-mac`: the Full Disk Access steps end with Try again, a group's sender without the member table is `Group member`, a sticker neither waits nor counts as a reply, and the read-again rule applies to the sync.
