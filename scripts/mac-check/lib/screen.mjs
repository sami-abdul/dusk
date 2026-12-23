/** What the whole screen of this Mac shows: a picture, and its words, also those of other programs. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = fileURLToPath(new URL('./screen.swift', import.meta.url));

/** Builds the helper once, since `swift` takes longer to start than to read. */
function helper(temp) {
  const program = path.join(temp, 'screen');
  if (!fs.existsSync(program)) execFileSync('swiftc', ['-O', '-o', program, SOURCE], { stdio: 'pipe' });
  return program;
}

/**
 * Takes a picture of the screen. A code to scan in it is covered. `secret` keeps no picture at all
 * when the words speak of a code and none was found to cover.
 */
export function lookAtScreen(file, { temp, secret = false }) {
  const answer = path.join(temp, 'screen.json');
  let read;
  try {
    fs.rmSync(answer, { force: true });
    execFileSync('screencapture', ['-x', '-t', 'jpg', file], { stdio: 'pipe', timeout: 30_000 });
    // It answers in a file, since macOS writes lines of its own to what a program prints.
    execFileSync(helper(temp), [file, answer], { stdio: 'pipe', timeout: 120_000 });
    read = JSON.parse(fs.readFileSync(answer, 'utf8'));
  } catch (err) {
    // Nothing looked at this picture, so it may show a code.
    fs.rmSync(file, { force: true });
    throw new Error(`The screen could not be read: ${String(err.stderr ?? '').trim() || err.message}`);
  }
  const { codes, words } = read;
  const text = words.map((one) => one.text).join('\n');
  const kept = codes > 0 || !secret || !/\bQR\b|scan|link(ed)? (a )?device/i.test(text);
  if (!kept) fs.rmSync(file, { force: true });
  return { codes, words, text, kept };
}

/**
 * Clicks on words that `lookAtScreen` read, such as a button of another program. macOS may swallow a
 * click that a program makes, so there are two ways: as a mouse, and through System Events.
 */
export function clickOn(word, { temp, way = 'mouse' }) {
  const place = [word.x, word.y].map((one) => String(Math.round(one)));
  if (way === 'mouse') execFileSync(helper(temp), ['click', ...place], { stdio: 'pipe', timeout: 30_000 });
  else execFileSync('osascript', ['-e', `tell application "System Events" to click at {${place.join(', ')}}`], { stdio: 'pipe', timeout: 30_000 });
  return `clicked on "${word.text}" at ${place.join(', ')}, ${way}`;
}
