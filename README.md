# Dusk

Your coding agents work in [T3 Code](https://t3.codes) while you do something else, and now and then one of them needs a decision from you. Dusk puts those questions in one inbox, next to the people who wait for an answer in Slack, Missive, Zoho Mail or WhatsApp, and you answer from there.

![Dusk's inbox: on the left what waits on you, on the right one question with its conversation and a field for the reply](docs/inbox.webp)

Dusk runs on your own computer, without an account. The people and projects in the picture are made up.

## What you need

- A Mac, or a computer with Linux. On Windows it may run inside [WSL](https://learn.microsoft.com/windows/wsl/install), which nobody has tried yet.
- [Node.js](https://nodejs.org/en/download) 24 or newer. On a Mac take the installer from that page, the file that ends in .pkg. It asks for your password once.
- [T3 Code](https://t3.codes/download), the free app that runs your coding agents. Setup helps you get it. Without it Dusk shows what waits for you in the tools you connect.
- 700 MB of free space, and internet access while Dusk installs: it fetches the packages it is built from.

Dusk itself needs no git, no compiler and no administrator rights.

One Dusk is enough for several computers. It shows the threads of every computer that [your T3 Code is linked to](docs/t3.md), so install it on the one that is always on. With Dusk on two, an answer closes the card on both. A card that you close without an answer closes only there.

## Install

Open a terminal. On a Mac that is the app named Terminal. Run these commands:

```bash
node --version
mkdir -p ~/dusk
curl -L https://github.com/sami-abdul/dusk/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 -C ~/dusk
sh ~/dusk/scripts/install.sh
```

The first one must print `v24` or a higher number. The last one says what it will do and asks before it changes anything.

If somebody gave you Dusk as a file, use `tar -xf ~/Downloads/dusk*.tar* -C ~/dusk` in place of the third command. That command is right even if you already opened the file with a double click: it puts Dusk into the folder where it stays. Delete an older one from Downloads first.

## What happens next

The command builds Dusk and starts it, which takes a few minutes. It ends with the address of your Dusk, <http://127.0.0.1:8470>. Open it in your browser. From now on Dusk starts by itself whenever you log in. A Mac tells you that `node` was added as a background item. That is Dusk.

Dusk begins with a sample inbox to try. Then choose **Set up mine**:

1. Dusk connects to T3 Code. When you have none yet, this step gets it, and Dusk connects by itself once you have opened it.
2. Pick a plan for tidying or press **Go on without a plan**. You can pick one later in **Settings > General**. A plan is the subscription your agents run on, such as Claude or ChatGPT. Tidying sorts your work, closes cards that no longer need you and sums up who waits for you. Without it nothing goes to a plan, Dusk sorts only by T3 project, and you close more cards yourself. Setup leaves this step out while no T3 Code is on this computer.
3. You connect the tools you use: GitHub, GitLab, Linear, Jira, Plane, Slack, Missive, Zoho Mail and, on a Mac, WhatsApp.
4. Dusk shows what you work on, sorted into groups. You rename, move or merge what is not right, and dismiss what is over.
5. You choose how Dusk alerts you in this browser, with or without a sound, and when.

**Skip** leaves the rest for later. Dusk keeps the T3 connection you made and renews it in its last week. You find it again in **Settings** under **Run setup again**.

Dusk shows your own threads and not those that agents open for each other. To T3, a script or an agent that types `t3 thread start` looks like you, so what it asks shows up too. [Which threads show up](docs/t3.md#which-threads-show-up) has the whole rule.

Dusk can also stand [in the window of T3's desktop app](docs/t3.md#dusk-in-t3s-window). Open **Settings**, go to **Dusk in T3** and press **Set it up**. This is unofficial, and T3 Tools, Inc. has no part in it.

[What Dusk can do](docs/features.md) goes through the screens.

## Access from another machine

You can open Dusk on your phone and on your other computers. [Tailscale](https://tailscale.com/download) connects them to each other, and nobody else gets in.

Install Tailscale on this computer and on the phone, and sign in on both with the same account. In Dusk, open **Settings**, go to **Phones and browsers** and press **Add a phone**. The first time, press **Set up the address**, which runs this command for you:

```bash
tailscale serve --bg 8470
```

Then point the phone's camera at the code, and one press signs the phone in. It shows how to put Dusk on its Home Screen.

[More about access](docs/access.md) covers Tailscale's command on a Mac, a lost phone, other people, an address of your own, and a network without Tailscale.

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
| You connect a tool such as GitHub, Slack or Missive | Dusk asks that tool once or twice a minute what waits on you, and marks nothing as read. While you have Dusk open, it also asks GitHub how the pull requests on your threads stand. A message to a person leaves only after you confirm it. |
| You open a thread on `app.t3.codes`, T3's page on the web | Its address holds the IDs of the computer and the thread, nothing from inside it. Dusk uses that page on a phone, where T3's app takes the thread from it, on a computer that does not reach your T3, or when you choose it. |
| You set Dusk up in T3's window | It fetches the part for your version of T3 Code from GitHub, and looks there a few times a day whether there is a newer one. |
| You pick a plan for tidying | Open questions, failed checks and conversations that wait on you go to that plan, with sender, channel, subject and day, and for a mail whether you ever wrote to its sender. With your agreement, the plan also reads the last message of a finished run and a few earlier messages to find questions that would be missed. The plan also gets what you write to the maintenance agent in the chat beside Tidy now, the recent turns of that chat, the sentences you asked it to remember, and the titles and state of your cards, plus the text of the open one or one it looks into, without links or keys. When your plan cannot run, Dusk sends these questions and messages only to another fixed-price plan. If none can run, Dusk waits. You can pick a plan billed by use yourself. To sort your work, the plan you picked also gets the titles of threads, tasks and pull requests, the names of groups (each a client or a venture), workstreams (each one piece of work with its threads, tasks and pull requests), projects and repositories, the account, team or initiative behind them, how much is open in each, and any context you add. |
| You turn on alerts | The title and the first words go to your phone or browser, encrypted, through the service its maker runs for alerts. |
| You set dictation up | It fetches packages from PyPI and a speech model from Hugging Face. What you say stays here. |

## Update

```bash
sh ~/dusk/scripts/update.sh
```

It says what is new and asks before it goes on. It tries the new version on a copy of your inbox, and then changes over in a few seconds. An open page follows by itself. When the new version does not start, the old one comes back by itself.

If you got the new version as a file, name it: `sh ~/dusk/scripts/update.sh ~/Downloads/dusk.tar.gz`. **Settings** says under **About** which version you have.

This takes you back to the version before the last update, with your inbox as it was then:

```bash
sh ~/dusk/scripts/update.sh --back
```

## Stop, start over, move or remove Dusk

`sh ~/dusk/scripts/keep-running.sh stop` stops Dusk until you type the same with `start`. The commands below say what they will do and ask first.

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

If you put Dusk in T3's window, choose **View > Restore Bundled Frontend** in T3 first. That lets Dusk remove the copy of T3's interface in `~/.dusk-inside-t3`. If T3 still uses it or Dusk cannot tell, the folder stays.

## When something fails

Every command says in a line or two what is wrong and what to do. The most frequent cases:

| What you see | What to do |
|---|---|
| `command not found` for `node`, or Dusk asks for a newer Node.js | Install it from [nodejs.org](https://nodejs.org/en/download). Open a new terminal and run the command again. |
| `error while loading shared libraries: libatomic.so.1` | On Ubuntu and Debian run `sudo apt install libatomic1`. Node.js 24 does without it. |
| `command not found` for `curl` | On Ubuntu and Debian run `sudo apt install curl` first. |
| A download or a command stopped halfway | Run it again. It finishes what it began. |
| The page does not open | `sh ~/dusk/scripts/keep-running.sh start` starts Dusk again. If that does not help, the end of the log says why. |
| Dusk does not find T3 Code | Open T3 Code once, then choose **Try again**. Dusk can also be told [where T3 is](docs/t3.md#where-dusk-looks-for-t3). |
| T3 on this computer is not the one Dusk was set up with | Open the T3 you used before. For the new one, see [Use another T3](docs/t3.md#use-another-t3). |

If none of this helps, [open an issue](https://github.com/sami-abdul/dusk/issues) with what the command printed. Everybody can read it, so leave out names and addresses.

## More

- [What your agents write, and the lines that make their cards exact](docs/agents.md)
- [Keyboard shortcuts](docs/shortcuts.md)
- [T3 Code and your computers](docs/t3.md)
- [Settings](docs/settings.md)
- [Give Flow a list of work](docs/flow.md)
- [Install by hand, keep Dusk running, bring an old copy up to date](docs/running.md)
- [Work on the code](docs/development.md)

## Licence

Dusk is under the [MIT License](LICENSE), so anybody may use it, change it and pass it on together with that text. The parts made by others keep their own licences, the logos of tools and plans belong to the companies they name, and [NOTICES.md](NOTICES.md) lists them all.
