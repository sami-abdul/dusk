/** What the whole screen of this Mac shows: a picture, and its words, also those of other programs. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = fileURLToPath(new URL('./screen.swift', import.meta.url));

/** Builds the helper once, since `swift` takes longer to start than to read. */
function helper(temp) {
  const program = path.join(temp, 'screen');
  if (!fs.existsSync(program)) execFileSync('swiftc', ['-O', '-o', program, SOURCE], { stdio: 'pipe', timeout: 300_000 });
  return program;
}

/**
 * Takes a picture of the screen. A code to scan in it is covered. `secret` keeps no picture at all
 * when the words speak of a code and none was found to cover.
 */
export function lookAtScreen(file, { temp, secret = false }) {
  // The job publishes its folder also when it is cut off, so a picture gets there only after it was looked at.
  const taken = path.join(temp, 'screen.jpg');
  const answer = path.join(temp, 'screen.json');
  try {
    for (const old of [taken, answer]) fs.rmSync(old, { force: true });
    execFileSync('screencapture', ['-x', '-t', 'jpg', taken], { stdio: 'pipe', timeout: 30_000 });
    // It answers in a file, since macOS writes lines of its own to what a program prints.
    execFileSync(helper(temp), [taken, answer], { stdio: 'pipe', timeout: 120_000 });
    const { codes, words } = JSON.parse(fs.readFileSync(answer, 'utf8'));
    const text = words.map((one) => one.text).join('\n');
    const kept = codes > 0 || !secret || !/\bQR\b|scan|link(ed)? (a )?device/i.test(text);
    if (kept) fs.copyFileSync(taken, file);
    return { codes, words, text, kept };
  } catch (err) {
    throw new Error(`The screen could not be read: ${String(err.stderr ?? '').trim() || err.message}`);
  } finally {
    fs.rmSync(taken, { force: true });
  }
}

/** The same for a point that is about something else. Without a picture it goes on, and `missing` says why. */
export function tryToLook(file, options) {
  try {
    return { text: lookAtScreen(file, options).text, missing: '' };
  } catch (err) {
    return { text: '', missing: `\n${err.message}` };
  }
}

/** The program that clicks and scrolls, for the Mac that is steered by hand. */
export const hand = (temp, ...args) => execFileSync(helper(temp), args.map(String), { stdio: 'pipe', timeout: 30_000 });

/** Clicks on words that `lookAtScreen` read, such as a button of another program, as a mouse does. */
export function clickOn({ text, x, y }, temp) {
  const place = [x, y].map((one) => String(Math.round(one)));
  execFileSync(helper(temp), ['click', ...place], { stdio: 'pipe', timeout: 30_000 });
  return `clicked on "${text}" at ${place.join(', ')}`;
}
