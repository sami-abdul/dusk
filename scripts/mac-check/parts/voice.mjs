/**
 * Dictation on a Mac, set up as the README says. This Mac speaks a sentence into a file. Chrome takes it
 * as the microphone and dictates it on the page, and the server gets it once more as Safari records it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { api, BASE } from '../lib/app.mjs';
import { installBrowsers, openPage } from '../lib/browsers.mjs';
import { agree, said, takeAway } from '../lib/commands.mjs';
import { BREW_PROFILE, installNodeFromItsSite } from '../lib/node.mjs';
import { readme } from '../lib/readme.mjs';
import { check } from '../lib/report.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'Dictation';

const SENTENCE = 'Please send the new invoice tomorrow morning.';
const NEEDS = 'Dictation needs `uv sync` in `voice/` and `ffmpeg`.';

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const sound = (kind) => path.join(temp, `spoken.${kind}`);
  let terminal;
  /** What came of a sentence, with the time it took. Fails when it is another sentence. */
  const heard = (text, from) => {
    const line = `"${text}" after ${((Date.now() - from) / 1000).toFixed(1)} s`;
    check(/send the new invoice tomorrow morning/i.test(text), `It heard ${line}, and the Mac said "${SENTENCE}".`);
    return line;
  };

  const installed = `${APP}, installed with one command`;
  await report.point(installed, async () => {
    await installNodeFromItsSite(temp);
    await takeAway(home);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder);
    execFileSync('git', ['-C', repo, 'archive', '--format=tar', '-o', path.join(temp, 'voice.tar'), 'HEAD']);
    execFileSync('tar', ['-xf', path.join(temp, 'voice.tar'), '-C', folder]);
    fs.writeFileSync(path.join(home, '.zprofile'), `${BREW_PROFILE}\n`);
    terminal = await Terminal.open({ log: path.join(out, 'terminal.txt'), home });
    await terminal.run(`cd ${JSON.stringify(folder)}`);
    const answer = await agree(terminal, 'sh scripts/install.sh');
    check(answer.status === 0, said(answer));
    await api('/api/onboarding/complete', { method: 'POST', body: { skipped: true } });
  });

  const tools = 'uv and ffmpeg from Homebrew';
  await report.point(tools, async () => {
    check(readme(path.join(repo, 'README.md')).all.some((one) => one.text.includes(NEEDS)), `The README no longer says: ${NEEDS}`);
    const answer = await terminal.run('brew install uv ffmpeg', { timeoutMs: 15 * 60_000 });
    check(answer.status === 0, answer.output.split('\n').slice(-20).join('\n'));
    return (await terminal.run('uv --version; ffmpeg -version | head -1')).output;
  }, { needs: installed });

  const synced = '`uv sync` in voice/';
  await report.point(synced, async () => {
    const answer = await terminal.run('(cd voice && uv sync)', { timeoutMs: 10 * 60_000 });
    check(answer.status === 0, said({ ...answer, output: answer.output.split('\n').slice(-25).join('\n') }));
    return answer.output.split('\n').slice(0, 3).join('\n');
  }, { needs: tools });

  const ready = `${APP} takes dictation without a restart`;
  await report.point(ready, async () => {
    let status;
    for (let i = 0; i < 90 && !(status = (await api('/api/snapshot')).voiceStatus).available; i++) await sleep(1000);
    check(status.available, JSON.stringify(status));
    return JSON.stringify(status);
  }, { needs: synced });

  const spoken = 'This Mac speaks a sentence into a file';
  await report.point(spoken, () => {
    execFileSync('say', ['-o', sound('aiff'), `[[slnc 800]] ${SENTENCE} [[slnc 800]]`]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', sound('aiff'), sound('wav')]);
    execFileSync('afconvert', ['-f', 'mp4f', '-d', 'aac', sound('aiff'), sound('mp4')]);
    return ['wav', 'mp4'].map((kind) => `${kind}: ${Math.round(fs.statSync(sound(kind)).size / 1024)} KB`).join(', ');
  });

  await report.point('Dictate it in Chrome, on the page that starts a thread', async () => {
    const browser = await installBrowsers(temp).chrome.launch({
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${sound('wav')}%noloop`],
    });
    try {
      const { page, faults } = await openPage(browser);
      const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${name}.jpg`) });
      await page.goto(`${BASE}/?view=inbox`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1500);
      await page.keyboard.press('Meta+k');
      await page.getByText('Start a new thread').first().click({ timeout: 10_000 });
      const field = page.locator('#nw-message');
      const lines = [];
      // The first one loads the model, which has to be downloaded once.
      for (const time of ['first', 'second']) {
        await field.fill('');
        await page.getByRole('button', { name: 'Dictate' }).click({ timeout: 10_000 });
        await page.waitForTimeout(6000);
        await shot(`${time}-recording`);
        await page.getByRole('button', { name: 'Stop recording' }).click({ timeout: 10_000 });
        const from = Date.now();
        await page.waitForFunction(() => document.querySelector('#nw-message').value || /failed|No speech/i.test(document.body.innerText), null, { timeout: 200_000 }).catch(() => {});
        await shot(`${time}-text`);
        const text = await field.inputValue();
        check(text, `Nothing came after ${((Date.now() - from) / 1000).toFixed(0)} s. The page met: ${faults.join(', ') || 'no fault'}`);
        lines.push(`the ${time} time: ${heard(text, from)}`);
      }
      return lines.join('\n');
    } finally {
      await browser.close();
    }
  }, { needs: [ready, spoken] });

  await report.point('The same sentence as Safari records it', async () => {
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(sound('mp4'))], { type: 'audio/mp4' }), 'voice.webm');
    const from = Date.now();
    const response = await fetch(`${BASE}/api/voice/transcribe`, { method: 'POST', body: form, signal: AbortSignal.timeout(200_000) });
    const answer = await response.json();
    check(response.ok, `It answered ${response.status}: ${JSON.stringify(answer)}`);
    return heard(answer.text, from);
  }, { needs: [ready, spoken] });

  await terminal?.close();
  await takeAway(home);
}
