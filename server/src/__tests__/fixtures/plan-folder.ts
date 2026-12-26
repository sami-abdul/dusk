import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanup } from './linked-machine.js';

/** The folder of the T3 on this computer, with one plan. Its program puts all that it is asked about into one workstream, and keeps the questions. */
export function planFolder(profile: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-sorter-'));
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const [binaryPath, log] = [path.join(root, 'plan.cjs'), path.join(root, 'questions')];
  fs.mkdirSync(path.join(root, 'home'));
  fs.mkdirSync(log);
  fs.writeFileSync(path.join(root, 'environment-id'), profile);
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ providerInstances: { studio: { driver: 'claudeAgent', displayName: 'Studio Max', config: { homePath: path.join(root, 'home'), binaryPath } } } }));
  fs.writeFileSync(binaryPath, `#!${process.execPath}
    const fs = require('node:fs');
    const question = fs.readFileSync(0, 'utf8');
    fs.writeFileSync(${JSON.stringify(log)} + '/' + fs.readdirSync(${JSON.stringify(log)}).length, question);
    const { list } = JSON.parse(question.slice(question.lastIndexOf('\\n') + 1));
    process.stdout.write(JSON.stringify({ structured_output: { groups: [], workstreams: [{ name: 'Online shop', group: list[0].group, has: list.map(({ id }) => id) }] } }));`, { mode: 0o700 });
  return { root, questions: () => fs.readdirSync(log).map((name) => fs.readFileSync(path.join(log, name), 'utf8')) };
}
