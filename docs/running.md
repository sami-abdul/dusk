# Install by hand, keep running, older copies

[The README](../README.md) has the short way for all of this. This page is for the cases it leaves out. If your Dusk is not in `~/dusk`, put its folder there in these commands.

## What the install command does

`sh ~/dusk/scripts/install.sh` fetches the packages, builds Dusk in a folder of its own under `.versions`, starts it, and has it started again whenever you log in. It builds with your pnpm when that is version 10 or newer, and otherwise fetches one for the build. All it fetches stays in `.versions`, so an update needs less and a removal takes it along. Only a copy that has packages in pnpm's own folder, from an earlier version or a build of yours, goes on there.

| Option | What it does |
|---|---|
| `--port <number>` | Uses another port than 8470 and keeps it in the settings |
| `--no-service` | Does not start Dusk when you log in. You start it with `sh ~/dusk/scripts/start.sh` |
| `--yes` | Does it without a question |

## Build and run by hand

You need this only to work on the code. It takes pnpm 10, 11 or 12. If you have none, this gets one for your account without administrator rights. Repeat the `export` line in each new terminal.

```bash
npm install -g --prefix "$HOME/.local" pnpm@10
export PATH="$HOME/.local/bin:$PATH"
```

Then run these one after the other:

```bash
cd ~/dusk
pnpm install
pnpm build
pnpm start
```

Dusk prints its address and runs until you press `Ctrl+C` or close the terminal.

## Keep Dusk running

`sh ~/dusk/scripts/install.sh` does this for you. After a build by hand, stop the `pnpm start` you ran and type:

```bash
sh ~/dusk/scripts/keep-running.sh start
```

On a Mac this writes a launchd agent, on Linux a systemd unit of your user. Neither needs `sudo`. It starts Dusk when you log in and again when it stops. On Linux run `loginctl enable-linger` once if Dusk should go on after you log out.

A Mac lists it in System Settings, General, **Login Items**, by the name of the program that runs it: `node`, from Node.js Foundation if you got it from nodejs.org. Switch it off there and Dusk stops.

It keeps the `node` and the `PATH` of the terminal you typed it in, so type it again after you change Node.js. It never replaces a file it did not write. `--name <name>` gives it another name than `command-inbox`.

`stop` takes the file away again, so Dusk stays off until you type `start`, also when you log in. `status` says how it is now.

```bash
sh ~/dusk/scripts/keep-running.sh stop
sh ~/dusk/scripts/keep-running.sh status
```

Dusk's messages also say `install` and `uninstall`. They do the same as `start` and `stop`.

## More about updates

`sh ~/dusk/scripts/update.sh` works in the same way for a folder you unpacked and for a git checkout. It copies your inbox and settings to `backups` before it changes over, and keeps the version before for `sh ~/dusk/scripts/update.sh --back`.

**Pages that are open.** For the few seconds without an answer a page says that Dusk is being updated. Then it reloads by itself, once nothing is typed or open. Until then it has a button for that.

**A version you have as a file.** Name it: `sh ~/dusk/scripts/update.sh ~/Downloads/dusk.tar.gz`. Safari saves it as `dusk.tar`, and that name works too. While an older one is still in Downloads, the browser gives the new one another name, such as `dusk-2.tar`. Name that one then.

**Files of Dusk that you changed.** The command names them and stops. With `--set-aside` it copies them to `backups` and goes on.

**A copy from before this command.** If your folder has no `scripts/update.sh`, bring it along once. In the folder of a git checkout run `git pull && sh scripts/update.sh`. For a folder you unpacked, get the new version into a folder of its own and let it update the old one:

```bash
mkdir ~/dusk-new
curl -L https://github.com/sami-abdul/dusk/archive/refs/heads/main.tar.gz | tar -xz --strip-components=1 -C ~/dusk-new
sh ~/dusk-new/scripts/update.sh --folder ~/dusk
```

After that you can delete `~/dusk-new`. Your inbox stays in `~/dusk/data`.

## More about removing

`sh ~/dusk/scripts/remove.sh` deletes the login service, the code, your inbox and your settings, after it copied what is yours to one folder in your home folder. Files in Dusk's folder that did not come with it stay. So does a git checkout with work in it that is nowhere else. At the end it names what only you can take away, such as the access you gave Dusk in T3 Code. Packages in pnpm's own folder stay, and it names that folder.

If you put Dusk in T3's window, choose **View > Restore Bundled Frontend** in T3 first. Dusk checks the usual T3 profiles and any you named in your settings or terminal. When none uses `~/.dusk-inside-t3`, Dusk shows the folder and its size before asking to remove it. If T3 still uses it or Dusk cannot tell, the folder stays. If you added a file inside a build, the command names it and leaves the build in place. It also stays while a build is running or another copy of Dusk shares it.

If you chose a different folder with `inside-t3.sh --folder`, Dusk has no record of it. After restoring T3's own window, run `sh ~/dusk/scripts/inside-t3.sh --take-away --folder <folder>` with that same path before removing Dusk.
