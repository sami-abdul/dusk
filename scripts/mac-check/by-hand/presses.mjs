/** What a hand can do on this Mac. Each press returns what it did, as text, or throws with why it could not. */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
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

/** The program in front with the number of its windows, and whether macOS asks if an app may be opened. */
function front() {
  const { stdout } = spawnSync('osascript', ['-e', `tell application "System Events"
    set asked to 0
    if exists process "CoreServicesUIAgent" then set asked to count of windows of process "CoreServicesUIAgent"
    tell (first process whose frontmost is true) to return name & linefeed & (count of windows) & linefeed & asked
  end tell`], { encoding: 'utf8', timeout: 20_000 });
  const [name = '', windows, asked] = (stdout ?? '').trim().split('\n');
  return { name, windows: Number(windows), asked: Number(asked) > 0 };
}
/** Opens an app, a folder, a file or an address, and waits until it is there. What is typed before that goes elsewhere. */
export async function open(what, seconds = 60) {
  const place = what.replace(/^~/, home);
  const isPlace = /^(https?:|\/)/.test(place);
  if (place.startsWith('/') && !fs.existsSync(place)) throw new Error('There is no such file or folder.');
  // It ends only when macOS got its answer about a new app, so nobody waits for it here.
  const opening = spawn('open', isPlace ? [place] : ['-a', what], { stdio: ['ignore', 'ignore', 'pipe'] });
  let [wrong, failed] = ['', false];
  opening.stderr.on('data', (data) => { wrong += data; });
  opening.on('close', (status) => { failed = status !== 0; });
  const wanted = place.startsWith('http') ? 'safari' : !isPlace ? what.toLowerCase() : fs.statSync(place).isDirectory() ? 'finder' : null;
  for (const from = Date.now(); Date.now() - from < seconds * 1000; await sleep(500)) {
    if (failed) throw new Error(wrong.trim());
    const { name, windows, asked } = front();
    if (asked) return 'macOS checks it first, and then asks something.';
    if (wanted ? name.toLowerCase() === wanted && (windows > 0 || wanted === 'finder') : Date.now() - from > 3000) return sleep(1000).then(() => '');
  }
  throw new Error(`It was started, and after ${seconds} seconds its window is not in front. In front is ${front().name}.`);
}

/**
 * Where to click: a place such as `640,400`, or words on the screen, with a number before them for the second,
 * the third... What stands alone on its line comes before what is part of one, and `Allow` before `to allow`.
 */
function find(what, last) {
  const place = /^(\d+)\s*,\s*(\d+)$/.exec(what.trim());
  if (place) return { x: Number(place[1]), y: Number(place[2]), text: what.trim() };
  const [, nth = '1', wanted] = /^(?:(\d+)\s+)?(.*)$/s.exec(what.trim());
  const { words } = lookAtScreen(path.join(temp, 'to-find.jpg'), { temp });
  const plain = (text) => text.replace(/[“”]/g, '"').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  const target = plain(wanted);
  const there = words.flatMap(({ y, parts }) => {
    const line = parts.map((part) => plain(part.text)).join(' ');
    const out = [];
    for (let at = line.toLowerCase().indexOf(target.toLowerCase()); at >= 0; at = line.toLowerCase().indexOf(target.toLowerCase(), at + 1)) {
      const end = at + target.length;
      let begins = 0;
      const its = parts.filter(({ text }) => {
        const [from, to] = [begins, begins + plain(text).length];
        begins = to + 1;
        return from < end && to > at;
      });
      const [edges, same] = [/[\p{L}\p{N}]/u, line.slice(at, end) === target];
      const whole = !edges.test(line[at - 1] ?? '') && !edges.test(line[end] ?? '');
      out.push({ x: (its[0].from + its.at(-1).to) / 2, y, line, rank: line.length === target.length ? 0 : same && whole ? 1 : whole ? 2 : 3 });
    }
    return out;
  });
  const all = there.toSorted((a, b) => a.rank - b.rank || a.y - b.y || a.x - b.x);
  const one = last ? all.findLast(({ rank }) => rank === all[0].rank) : all[Number(nth) - 1];
  if (!one) {
    throw new Error(all.length > 0 ? `"${wanted}" is only ${all.length} times on the screen.` : `"${wanted}" is not on the screen. If you see it in the picture, click on its place: click 640,400`);
  }
  const more = all.length > 1 ? ` It is there ${all.length} times: ${all.map((other, i) => `${i + 1} at ${Math.round(other.x)},${Math.round(other.y)}`).join(', ')}.` : '';
  return { x: one.x, y: one.y, text: one.line, more };
}
export const click = (what, { times = 1, right = false, last = false } = {}) => {
  const { x, y, text, more = '' } = find(what, last);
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
  'double-click': (what) => click(what, { times: 2 }),
  'right-click': (what) => click(what, { right: true }),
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
