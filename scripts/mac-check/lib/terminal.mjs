/**
 * A Terminal window a script can type into. Each command is typed as a person types or pastes it,
 * into a login zsh that has only what macOS gives a new window. zsh itself reports when a command
 * ends and how, so nothing is guessed from the text on the screen.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'terminal.py');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Text as a person reads it: no colour codes, no cursor moves, no redrawn progress lines. */
export function plain(text) {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b[[(][0-9;?<>=]*[A-Za-z]/g, '')
    .replace(/\u001b[=>78]/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

export class Terminal {
  /** `log` is the file that keeps everything the window showed. Fails when the window gives no prompt in `promptMs`. */
  static async open({ log, home = os.homedir(), folder = home, promptMs = 20_000 }) {
    const window = new Terminal();
    window.screen = '';
    window.events = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mac-check-terminal-')), 'events');
    fs.writeFileSync(window.events, '');
    fs.mkdirSync(path.dirname(log), { recursive: true });
    window.log = log;
    window.child = spawn('/usr/bin/python3', [HELPER, home, folder], { stdio: ['pipe', 'pipe', 'inherit'] });
    window.closed = new Promise((resolve) => window.child.once('close', resolve)).then(() => {
      window.gone = true;
    });
    // A window whose shell has ended takes no more keys, and then gives no prompt.
    window.child.stdin.on('error', () => {});
    window.child.stdout.setEncoding('utf8');
    window.child.stdout.on('data', (text) => {
      window.screen += text;
      fs.writeFileSync(log, plain(window.screen));
    });
    await sleep(1500);
    // The first lines only make zsh say when a command has ended, and with which status.
    window.child.stdin.write(` precmd() { print -r -- "done $?" >> ${window.events}; }\r`);
    if (await window.#ended(1, promptMs) === null) {
      // Its first prompt would count as the end of the first command.
      await window.close();
      throw new Error(`The Terminal window gave no prompt within ${promptMs / 1000} seconds. It showed:\n${window.text()}`);
    }
    return window;
  }

  /** What a command printed: without the command itself, and without the prompt that follows. */
  #shown(command, from) {
    const lines = plain(this.screen.slice(from)).split('\n');
    const typed = command.split('\n').at(-1);
    const at = lines.findIndex((line) => line.trimEnd().endsWith(typed));
    if (at !== -1) lines.splice(0, at + 1);
    if (/ [%#] ?$/.test(lines.at(-1) ?? '')) lines.pop();
    return lines.join('\n').trim();
  }

  /** Everything the window showed since it opened. */
  text() {
    return plain(this.screen).trim();
  }

  #count() {
    return fs.readFileSync(this.events, 'utf8').split('\n').filter(Boolean);
  }

  async #ended(count, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const lines = this.#count();
      if (lines.length >= count) return Number(lines[count - 1].split(' ')[1]);
      // Nothing ends any more in a window that is closed.
      if (this.gone) return null;
      await sleep(100);
    }
    return null;
  }

  #type(command) {
    // Several lines go in as one paste, so zsh runs them as one entry, as Terminal does.
    this.child.stdin.write(command.includes('\n') ? `\u001b[200~${command}\u001b[201~\r` : `${command}\r`);
  }

  /** Types a command and waits until it ends. `status` is null when it did not end in time. */
  async run(command, { timeoutMs = 60_000 } = {}) {
    const before = this.#count().length;
    const from = this.screen.length;
    const started = Date.now();
    this.#type(command);
    const status = await this.#ended(before + 1, timeoutMs);
    if (status === null) {
      // It has to end before the next command is typed, or its end would count as that one's.
      this.running = before + 1;
      await this.interrupt();
    }
    await sleep(150);
    return { status, seconds: (Date.now() - started) / 1000, output: this.#shown(command, from) };
  }

  /**
   * Types a command that keeps running, such as `pnpm start`, and waits until it shows `until`. One that
   * shows it and ends, such as a start that is refused, is not ready.
   */
  async start(command, until, { timeoutMs = 60_000 } = {}) {
    const before = this.#count().length;
    const from = this.screen.length;
    const deadline = Date.now() + timeoutMs;
    this.running = before + 1;
    this.#type(command);
    while (Date.now() < deadline && !this.gone) {
      const output = this.#shown(command, from);
      if (until.test(output)) {
        const status = await this.#ended(before + 1, 1000);
        return { ready: status === null, status, output };
      }
      if (this.#count().length > before) return { ready: false, status: await this.#ended(before + 1, 1000), output };
      await sleep(100);
    }
    return { ready: false, status: null, output: this.#shown(command, from) };
  }

  /** Types an answer to what the running command asks, and waits until that command has ended. */
  async answer(text, { timeoutMs = 60_000 } = {}) {
    const from = this.screen.length;
    const started = Date.now();
    this.#type(text);
    const status = await this.#ended(this.running, timeoutMs);
    if (status === null) await this.interrupt();
    await sleep(150);
    return { status, seconds: (Date.now() - started) / 1000, output: this.#shown('', from) };
  }

  /** Presses Ctrl+C, unless the command has ended by itself, and waits until it has ended. */
  async interrupt({ timeoutMs = 20_000 } = {}) {
    if (this.#count().length < this.running) this.child.stdin.write('\u0003');
    return this.#ended(this.running, timeoutMs);
  }

  /** Closes the window, whatever runs in it. */
  async close() {
    this.child.stdin.end();
    await Promise.race([this.closed, sleep(10_000)]);
  }
}
