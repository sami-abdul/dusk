# Access from another machine

Dusk listens only on the computer it runs on. There are two ways to open it from a phone or another computer. With Tailscale you need no password. With an access token you open Dusk to a network yourself. Either way, a phone signs in with a code that Dusk shows.

## With Tailscale

Tailscale gives your computer an address that your own devices can open. Dusk goes on listening on `127.0.0.1`, and Tailscale on the same computer passes your devices on to it.

Press **Set up the address** on the last screen of setup, or in **Settings**, **Phones and browsers**, **Add a phone**. The button runs this command, which you can also type yourself:

```bash
tailscale serve --bg 8470
```

It goes on working after a restart of the computer. The first time, Tailscale may want you to allow this for your account, and Dusk then leads you to the page. On Linux, Tailscale may take such a command only from an administrator, and Dusk then shows it with `sudo`.

If Dusk uses another port, or something else answers at the address already, the command on the screen says so. The button never changes an address that something else uses, and never opens one to the internet.

On a Mac the command `tailscale` comes with the app and has to be switched on once. In Tailscale's settings, find **CLI integration**, choose **Show me how**, then **Install Now**. With Tailscale from the App Store, type `/Applications/Tailscale.app/Contents/MacOS/Tailscale` in place of `tailscale`.

Dusk finds the address by itself, also when you typed the command. There is nothing to set.

Dusk now opens on every device that is signed in to Tailscale as you. Nobody else gets in without a code, neither other people on your Tailscale network nor anyone who comes through Tailscale Funnel or another proxy. They see a page that says this Dusk is private.

### Let somebody else in

Show them [a code](#sign-in-with-a-code), or name their Tailscale login in [the settings file](settings.md). They can then do everything you can.

```json
{ "tailscaleUsers": ["sam@example.com"] }
```

Then start Dusk again:

```bash
sh ~/dusk/scripts/keep-running.sh start
```

If you installed Dusk with `--no-service`, press `Ctrl+C` in its terminal and run `sh ~/dusk/scripts/start.sh` instead.

A computer with a Tailscale tag, such as a server, belongs to nobody. It lets you in by itself only when your Tailscale network carries your login as its name and nobody else is on it. Otherwise name your own login in the same way.

### What does not work

Do not use the `--tcp` form of the command, or a proxy that adds no headers. Dusk cannot tell such a visitor from your own computer. If you use one, set an access token.

## Sign in with a code

In **Settings**, under **Phones and browsers**, press **Add a phone** and point the phone's camera at the code. The last screen of setup shows one too. Without a camera, open the address beside it and type the letters. Each code works once, and for ten minutes. The phone then shows how to put Dusk on its Home Screen, which an iPhone needs for alerts.

A browser that signed in stays signed in until you press **Sign out** in the same place, until nobody has used it for 90 days, or until the access token changes. After you sign it out, it gets no more alerts, and it drops everything it holds as soon as it reaches Dusk again.

Sign out a lost phone there, also when you take it off your Tailscale network. Taking somebody off `tailscaleUsers` does not end a sign-in they made with a code.

## With an access token

Dusk needs a token to listen beyond its own computer. Every browser then signs in once, with the token or with a code.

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

## An address of your own

When a web server of yours leads to Dusk over https, tell Dusk its address. Dusk keeps it in its settings and starts again. A phone signs in there with a code, and an access token is needed only when that server runs on another computer.

```bash
sh ~/dusk/scripts/address.sh https://dusk.example.com
```

## Alerts

Only a browser that would be let in gets alerts. One that signed in with a code gets them until you sign it out, also when you took it off your Tailscale network. A change of the token ends the alerts of every device. A browser that is let in again gets its alerts back when it opens Dusk. Dusk sends alerts to the services that browser makers run for them, and to no other address.
