/** What a hand can do on this Mac. Each press returns what it did, as text, or throws with why it could not. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { everyProcess, holdStill } from '../lib/processes.mjs';
import { hand, lookAtScreen } from '../lib/screen.mjs';
import { T3OnMac } from '../lib/t3-mac.mjs';
import { sleep } from '../lib/terminal.mjs';

const temp = process.env.RUNNER_TEMP;
const home = os.homedir();
const CODES = { return: 36, enter: 36, tab: 48, space: 49, delete: 51, backspace: 51, escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126, home: 115, end: 119, pageup: 116, pagedown: 121 };
const HELD = { cmd: 'command down', command: 'command down', shift: 'shift down', alt: 'option down', option: 'option down', ctrl: 'control down', control: 'control down' };

const apple = (lines, ...args) => {
  const { status, stderr } = spawnSync('osascript', [...lines.flatMap((line) => ['-e', line]), ...args], { encoding: 'utf8', timeout: 60_000 });
  if (status !== 0) throw new Error(`macOS says: ${stderr.trim() || 'nothing for a minute'}`);
};

/** The program in front, and how many windows it has. */
export function front() {
  const { stdout } = spawnSync('osascript', ['-e', 'tell application "System Events" to tell (first process whose frontmost is true) to get (name) & linefeed & (count of windows)'], { encoding: 'utf8', timeout: 20_000 });
  const [name = '', windows = '0'] = (stdout ?? '').trim().split('\n');
  return { name, windows: Number(windows) };
}
/** Opens an app, a folder, a file or an address, and waits until it is there. What is typed before that goes elsewhere. */
export async function open(what, seconds = 60) {
  const place = what.replace(/^~/, home);
  const { status, stderr } = spawnSync('open', /^(https?:|\/)/.test(place) ? [place] : ['-a', what], { encoding: 'utf8', timeout: 90_000 });
  if (status !== 0) throw new Error(stderr.trim() || 'It did not open within 90 seconds.');
  const wanted = /^https?:/.test(place) ? 'Safari' : !place.startsWith('/') ? what : fs.statSync(place).isDirectory() ? 'Finder' : null;
  for (const from = Date.now(); wanted && Date.now() - from < seconds * 1000; await sleep(500)) {
    const { name, windows } = front();
    if (name.toLowerCase() !== wanted.toLowerCase() || windows === 0) continue;
    await sleep(1000);
    return '';
  }
  if (!wanted) return sleep(3000);
  throw new Error(`It was started, and after ${seconds} seconds its window is not in front. In front is ${front().name}.`);
}

/** Where to click: a place such as `640,400`, or words on the screen, with a number before them for the second, the third... */
function find(what) {
  const place = /^(\d+)\s*,\s*(\d+)$/.exec(what.trim());
  if (place) return { x: Number(place[1]), y: Number(place[2]), text: what.trim() };
  const [, nth = '1', wanted] = /^(?:(\d+)\s+)?(.*)$/s.exec(what.trim());
  const { words } = lookAtScreen(path.join(temp, 'to-find.jpg'), { temp });
  const plain = (text) => text.toLowerCase().replace(/[“”]/g, '"').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  const target = plain(wanted);
  const whole = words.filter((one) => plain(one.text) === target);
  const parts = words.filter((one) => plain(one.text).includes(target));
  const all = (whole.length >= Number(nth) ? whole : parts).toSorted((a, b) => a.y - b.y || a.x - b.x);
  const one = all[Number(nth) - 1];
  if (!one) {
    throw new Error(all.length > 0 ? `"${wanted}" is only ${all.length} times on the screen.` : `"${wanted}" is not on the screen. If you see it in the picture, click on its place: click 640,400`);
  }
  // Words in the middle of a longer line are somewhere in it, about where their letters are.
  const at = plain(one.text).indexOf(target);
  const share = (at + target.length / 2) / plain(one.text).length;
  const x = one.x - one.width / 2 + one.width * share;
  const more = all.length > 1 ? ` It is there ${all.length} times: ${all.map((other, i) => `${i + 1} at ${Math.round(other.x)},${Math.round(other.y)}`).join(', ')}.` : '';
  return { x, y: one.y, text: one.text, more };
}
export const click = (what, times = 1, right = false) => {
  const { x, y, text, more = '' } = find(what);
  hand(temp, 'click', Math.round(x), Math.round(y), times, ...(right ? ['right'] : []));
  return `on "${text}" at ${Math.round(x)},${Math.round(y)}.${more}`;
};

/** T3 for Mac as it is there now. */
export function t3OfThisMac() {
  const app = fs.readdirSync('/Applications').find((name) => /^T3 Code.*\.app$/.test(name));
  if (!app) throw new Error('This Mac has no T3 Code.');
  return new T3OnMac({ app: path.join('/Applications', app), home, temp });
}

export const PRESSES = {
  open: (what) => open(what),
  type: (what) => apple(['on run argv', 'tell application "System Events" to keystroke (item 1 of argv)', 'end run'], what),
  paste: (what) => {
    execFileSync('pbcopy', { input: what });
    apple(['tell application "System Events" to keystroke "v" using {command down}']);
  },
  press: (what) => {
    for (const one of what.trim().split(/\s+/)) {
      const keys = one.toLowerCase().split('+');
      const key = keys.pop();
      const held = keys.map((name) => HELD[name] ?? (() => { throw new Error(`There is no key "${name}".`); })());
      if (CODES[key] === undefined && key.length !== 1) throw new Error(`There is no key "${key}". These have names: ${Object.keys(CODES).join(', ')}`);
      apple([`tell application "System Events" to ${CODES[key] === undefined ? `keystroke ${JSON.stringify(key)}` : `key code ${CODES[key]}`}${held.length > 0 ? ` using {${held.join(', ')}}` : ''}`]);
    }
  },
  click: (what) => click(what),
  'double-click': (what) => click(what, 2),
  'right-click': (what) => click(what, 1, true),
  scroll: (what) => {
    const [, way, count = '10'] = /^(up|down)\s*(\d+)?$/.exec(what.trim()) ?? [];
    if (!way) throw new Error('It is "scroll down 10" or "scroll up 10". It turns the wheel over the place of the last click.');
    hand(temp, 'scroll', way === 'down' ? count : `-${count}`);
  },
  wait: async (what) => {
    await sleep(Math.min(Number(what) || 5, 600) * 1000);
  },
  look: () => '',
  run: (what) => {
    const { status, signal, stdout, stderr } = spawnSync('/bin/zsh', ['-l', '-c', what], { cwd: home, encoding: 'utf8', timeout: 600_000, env: { HOME: home, USER: os.userInfo().username, LOGNAME: os.userInfo().username, SHELL: '/bin/zsh', TERM: 'dumb', LANG: 'en_US.UTF-8' } });
    return `${`${stdout}${stderr}`.trim().slice(-6000)}\nended with ${status ?? signal}`;
  },
  agent: async (what) => {
    const [title, ...rest] = what.split('|');
    const says = rest.join('|').trim();
    if (!says) throw new Error('It is: agent <title of the thread> | <what the agent says at the end>');
    const t3 = t3OfThisMac();
    try {
      await t3.thread({ title: title.trim(), project: 'Website', text: `${title.trim()}, please.`, steps: [{ say: says.replaceAll('\\n', '\n') }] });
    } finally {
      t3.disconnect();
    }
    return 'T3 on this Mac has that thread now, in the project Website.';
  },
  sleep: async (what) => {
    const seconds = Math.min(Number(what) || 1, 30) * 60;
    // All that a person's own programs are. The rest of macOS goes on, or nothing would wake it.
    const theirs = [...everyProcess()].filter(([id, one]) => id !== process.pid && (/^\/(Applications|System\/Applications)\/|\/Safari\.app\//.test(one.command) || /server\/dist\/|scripts\/(start|lib)/.test(one.command)));
    const wake = holdStill(theirs.map(([id]) => id));
    try {
      await sleep(seconds * 1000);
    } finally {
      wake();
    }
    return `${theirs.length} programs stood still for ${seconds / 60} minutes and go on now.`;
  },
};

/** Does one line, such as `click Allow`. */
export async function press(line) {
  const [, name, what] = /^(\S+)\s*([^]*)$/.exec(line.trim()) ?? [];
  if (!Object.hasOwn(PRESSES, name ?? '')) throw new Error(`There is no "${name}". It is one of ${Object.keys(PRESSES).join(', ')}.`);
  return (await PRESSES[name](what)) ?? '';
}
