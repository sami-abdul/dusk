# Dusk

Your coding agents work in [T3 Code](https://t3.codes) while you do something else, and now and then one of them needs a decision from you. Dusk puts those questions in one inbox, next to the people who wait for an answer in your mail and chats, and you answer from there.

![Dusk's inbox: on the left what waits on you, on the right one question with its conversation and a field for the reply](docs/inbox.webp)

Dusk runs on your own computer, without an account. The people and projects in the picture are made up.

## What you need

- A Mac, or a computer with Linux. Dusk does not run on Windows itself. It may run inside [WSL](https://learn.microsoft.com/windows/wsl/install), which nobody has tried yet.
- [Node.js](https://nodejs.org/en/download) 24 or newer.
- T3 Code, to see your own threads. Dusk also opens without it and shows a sample inbox.
- 700 MB of free space, and internet access while Dusk installs.

You need no git, no compiler and no administrator rights.

## Install

Open a terminal. On a Mac that is the app named Terminal. Run these commands:

```bash
node --version
mkdir -p ~/dusk
curl -L https://github.com/sami-abdul/dusk/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 -C ~/dusk
sh ~/dusk/scripts/install.sh
```

The first one must print `v24` or a higher number. The last one says what it will do and asks before it changes anything.

If somebody gave you Dusk as a file, use `tar -xf ~/Downloads/dusk*.tar* -C ~/dusk` in place of the third command. The stars fit the name that your browser gave it, since Safari saves `dusk.tar.gz` as `dusk.tar`. Delete an older one from Downloads first.

## What happens next

The command fetches the packages Dusk needs, builds it and starts it. That takes a few minutes. It ends with the address of your Dusk, <http://127.0.0.1:8470>. Open it in your browser. From now on Dusk starts by itself whenever you log in. A Mac tells you that `node` was added as a background item. That is Dusk.

Dusk begins with a sample inbox to try. Then choose **Set up mine**. Dusk connects to T3 Code, asks which plan may tidy up, offers to connect your tools, shows what comes in, and asks when it may alert you. **Skip** leaves all of that for later. You find it again in **Settings** under **Run setup again**.

[What Dusk can do](docs/features.md) goes through the screens.

## Access from another machine

You can open Dusk on your phone and on your other computers. [Tailscale](https://tailscale.com/download) connects them to each other, and nobody else gets in.

Install Tailscale on this computer and on the phone, and sign in on both with the same account. In Dusk, open **Settings**, go to **Phones and browsers** and press **Add a phone**. The first time, press **Set up the address**, which runs this command for you:

```bash
tailscale serve --bg 8470
```

Then point the phone's camera at the code, and one press signs the phone in. It shows how to put Dusk on its Home Screen.

[More about access](docs/access.md) covers a lost phone, other people, Tailscale's command on a Mac, an address of your own, and an access token for a network without Tailscale.

## Where your data is

All of it is on this computer.

| What | Where |
|---|---|
| Your inbox, the accounts you connected, the files you added | `data` in Dusk's folder, here `~/dusk` |
| Copies that Dusk made before a change | `backups` in Dusk's folder |
| Your settings | `~/.config/command-inbox` |
| What starts Dusk when you log in | Mac: `~/Library/LaunchAgents/command-inbox.plist`<br>Linux: `~/.config/systemd/user/command-inbox.service` |
| The log | Mac: `~/Library/Logs/command-inbox.log`<br>Linux: `journalctl --user -u command-inbox` |

`command-inbox` is the name Dusk had before. Dusk reads the files of T3 Code and never writes to them.

## What leaves your computer

Dusk has no server of its own and counts nothing about you. Something leaves your computer only in these cases:

| When | What goes where |
|---|---|
| You install or update Dusk | It fetches its code from GitHub and packages from npm. |
| T3 Code links other computers | Their threads come to Dusk and your replies go to them, directly or through T3 Connect. |
| You connect a tool such as GitHub, Slack or Missive | Dusk asks that tool what waits on you. A message to a person leaves only after you confirm it. |
| You open a thread on `app.t3.codes`, T3's page on the web | Its address holds the IDs of the computer and the thread, nothing from inside it. Dusk uses that page on a device that does not reach your T3, or when you choose it. |
| You pick a plan for tidying | Open questions, failed checks and conversations that wait on you go to that plan, for example Claude, with sender, channel, subject and day. When it cannot run, they go to another of your plans. |
| You turn on alerts | The title and the first words go to your phone or browser, encrypted, through the service its maker runs for alerts. |
| You set dictation up | It fetches packages from PyPI and a speech model from Hugging Face. What you say stays here. |

## Update

```bash
sh ~/dusk/scripts/update.sh
```

It says what is new and asks before it goes on. It builds the new version next to the old one, tries it on a copy of your inbox, and then changes over in a few seconds. When the new version does not start, the old one comes back by itself.

This takes you back to the version before the last update, with your inbox as it was then:

```bash
sh ~/dusk/scripts/update.sh --back
```

## Start over, move or remove Dusk

Each of these commands says what it will do and asks first.

This gives Dusk an empty inbox. The old one goes to `backups`, and the command says how to take it back.

```bash
sh ~/dusk/scripts/start-over.sh
```

This moves Dusk with everything in it to a folder that is not there yet. From then on, that folder takes the place of `~/dusk` in the commands on this page.

```bash
sh ~/dusk/scripts/move.sh ~/dusk-moved
```

This takes Dusk off your computer. It first copies your inbox and settings to a folder in your home folder. With `--keep-nothing` at the end it keeps no copy.

```bash
sh ~/dusk/scripts/remove.sh
```

## When something fails

Every command says in a line or two what is wrong and what to do. The most frequent cases:

| What you see | What to do |
|---|---|
| `command not found` for `node`, or Dusk asks for a newer Node.js | Install it from [nodejs.org](https://nodejs.org/en/download). Open a new terminal and run the command again. |
| `error while loading shared libraries: libatomic.so.1` | On Ubuntu and Debian run `sudo apt install libatomic1`. Node.js 24 does without it. |
| `command not found` for `curl` | On Ubuntu and Debian run `sudo apt install curl` first. |
| The download stopped | Run the same commands again. |
| Another program uses port 8470 | Run the command Dusk prints. It names a free port. |
| macOS keeps Dusk out of Desktop, Documents or Downloads | Run the command Dusk prints. It moves the folder. |
| The page does not open | `sh ~/dusk/scripts/keep-running.sh install` starts Dusk again. If that does not help, the end of the log says why. |
| Dusk does not find T3 Code | Open T3 Code once, then choose **Try again**. Dusk can also be told [where T3 is](docs/t3.md#where-dusk-looks-for-t3). |
| T3 on this computer is not the one Dusk was set up with | Open the T3 you used before. For the new one, see [Use another T3](docs/t3.md#use-another-t3). |
| A command was interrupted | Run it again. It finishes what it began. |
| It worked before the last update | `sh ~/dusk/scripts/update.sh --back` |

If none of this helps, [open an issue](https://github.com/sami-abdul/dusk/issues) with what the command printed. Everybody can read it, so leave out names and addresses.

## More

- [What Dusk can do](docs/features.md)
- [Keyboard shortcuts](docs/shortcuts.md)
- [T3 Code and your computers](docs/t3.md)
- [Access from another machine, with and without Tailscale](docs/access.md)
- [Settings](docs/settings.md)
- [Install by hand, keep Dusk running, bring an old copy up to date](docs/running.md)
- [Work on the code](docs/development.md)
- [The work of others in Dusk](NOTICES.md)
