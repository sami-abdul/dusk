/** What the whole screen of this Mac shows: a picture, and its words, also those of other programs. */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const READER = fileURLToPath(new URL('./screen.swift', import.meta.url));

/** Builds the reader once, since `swift` takes longer to start than to read. */
function reader(temp) {
  const program = path.join(temp, 'read-screen');
  if (!fs.existsSync(program)) execFileSync('swiftc', ['-O', '-o', program, READER], { stdio: 'pipe' });
  return program;
}

/**
 * Takes a picture of the screen. A code to scan in it is covered. `secret` keeps no picture at all
 * when the words speak of a code and none was found to cover.
 */
export function lookAtScreen(file, { temp, secret = false }) {
  spawnSync('screencapture', ['-x', '-t', 'jpg', file]);
  const { status, stdout, stderr } = spawnSync(reader(temp), [file], { encoding: 'utf8', timeout: 120_000 });
  if (status !== 0) {
    fs.rmSync(file, { force: true });
    throw new Error(`The screen could not be read: ${stderr.trim()}`);
  }
  // macOS writes lines of its own there too, such as those of its text recognition.
  const { codes, words } = JSON.parse(stdout.split('\n').findLast((line) => line.startsWith('{')));
  const kept = codes > 0 || !secret || !/\bQR\b|scan|link(ed)? (a )?device/i.test(words.join(' '));
  if (!kept) fs.rmSync(file, { force: true });
  return { codes, words, text: words.join('\n'), kept };
}
