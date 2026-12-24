# Access from another machine

Dusk listens only on the computer it runs on. There are two ways to open it from a phone or another computer. With Tailscale you need no password. With an access token you open Dusk to a network yourself.

## With Tailscale

Tailscale gives your computer an address that your own devices can open. Dusk goes on listening on `127.0.0.1`, and Tailscale on the same computer passes your devices on to it.

```bash
tailscale serve --bg 8470
```

If Dusk uses another port, name that one. The first time, Tailscale may print a link where you allow this for your account. The command goes on working after a restart of the computer.

On a Mac the command `tailscale` comes with the app and has to be switched on once. In Tailscale's settings, find **CLI integration**, choose **Show me how**, then **Install Now**. With Tailscale from the App Store, type `/Applications/Tailscale.app/Contents/MacOS/Tailscale` in place of `tailscale`.

Then tell Dusk the address that the command printed. It keeps it in its settings and starts again.

```bash
sh ~/dusk/scripts/address.sh https://laptop.example.ts.net
```

Dusk now opens on every device that is signed in to Tailscale as you. Everybody else sees a page that says this Dusk is private. That is also true for people on your Tailscale network, and for anyone who comes through Tailscale Funnel or another proxy.

### Let somebody else in

Name their Tailscale login in [the settings file](settings.md). They can then do everything you can.

```json
{ "tailscaleUsers": ["sam@example.com"] }
```

Then start Dusk again:

```bash
sh ~/dusk/scripts/keep-running.sh install
```

If you installed Dusk with `--no-service`, press `Ctrl+C` in its terminal and run `sh ~/dusk/scripts/start.sh` instead.

A computer with a Tailscale tag, such as a server, belongs to nobody. It lets you in by itself only when your Tailscale network carries your login as its name and nobody else is on it. Otherwise name your own login in the same way.

### What does not work

Do not use the `--tcp` form of the command, or a proxy that adds no headers. Dusk cannot tell such a visitor from your own computer. If you use one, set an access token.

## With an access token

Dusk needs a token to listen beyond its own computer, and then asks for it on every device.

Make sure that only you can read the settings file before the token goes in:

```bash
mkdir -p ~/.config/command-inbox
touch ~/.config/command-inbox/workspaces.json
chmod 600 ~/.config/command-inbox/workspaces.json
```

If your `workspaces.json` is in `~/.config/dusk/`, use that folder in all three commands. A second file in `command-inbox` would hide the one you have.

Open the file in an editor and add these two entries, with a long random token of your own between the empty quotes. Dusk does not start on a network without one.

```json
{ "apiToken": "", "host": "0.0.0.0" }
```

Then tell Dusk the address you type in the browser. It starts again with all three:

```bash
sh ~/dusk/scripts/address.sh http://192.168.1.5:8470
```

Dusk itself answers only to `http://`. Name an address with `https://` when a proxy of yours stands in front of it.

When a browser says "Host not allowed" or "Origin not allowed", the address in the browser is not the one Dusk was told.

If you start Dusk in a terminal, you can set `COMMAND_INBOX_API_TOKEN`, `COMMAND_INBOX_HOST` and `COMMAND_INBOX_PORT` there instead. The login service does not see them.

## Alerts

Only a browser that would be let in gets alerts. A phone that you took off your Tailscale network gets none, and neither does any device after you change the token. A browser that is let in again gets its alerts back when it opens Dusk.
