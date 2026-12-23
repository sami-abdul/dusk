/**
 * Dictation on a Mac, set up as the README says. This Mac speaks a sentence into a file. Chrome takes it
 * as the microphone and records it on Dusk's page, and the server gets it once more as Safari records it.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { APP } from '../../lib/product.mjs';
import { api, BASE } from '../lib/app.mjs';
import { installBrowsers, openPage, walkSetup } from '../lib/browsers.mjs';
import { agree, said, takeAway } from '../lib/commands.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { readme } from '../lib/readme.mjs';
import { check } from '../lib/report.mjs';
import { openT3 } from '../lib/t3-mac.mjs';
import { sleep, Terminal } from '../lib/terminal.mjs';

export const title = 'Dictation';

const SENTENCE = 'Please send the new invoice tomorrow morning.';

export default async function run(report, { repo, out, home, temp }) {
  const folder = path.join(home, 'dusk');
  const sound = (kind) => path.join(temp, `spoken.${kind}`);
  let terminal;
  const openTerminal = async (name) => {
    await terminal?.close();
    terminal = await Terminal.open({ log: path.join(out, `${name}.txt`), home });
    await terminal.run(`cd ${JSON.stringify(folder)}`);
  };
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
    await openTerminal('terminal');
    const answer = await agree(terminal, 'sh scripts/install.sh');
    check(answer.status === 0, said(answer));
  });

  // Homebrew has no ready uv for an Intel Mac and would build it for an hour. Its maker has one.
  const tool = 'uv, as its maker says';
  await report.point(tool, async () => {
    const answer = await terminal.run('curl -LsSf https://astral.sh/uv/install.sh | sh', { timeoutMs: 5 * 60_000 });
    check(answer.status === 0, said(answer));
    await openTerminal('terminal-with-uv');
    return (await terminal.run('whence -p uv && uv --version')).output;
  }, { needs: installed });

  const prepared = "The README's command for dictation";
  await report.point(prepared, async () => {
    const [[command]] = readme(path.join(repo, 'README.md')).commandsOf('Dictation');
    const from = Date.now();
    const answer = await terminal.run(command, { timeoutMs: 10 * 60_000 });
    check(answer.status === 0 && answer.output.includes('Dictation is ready.'), said({ ...answer, output: answer.output.split('\n').slice(-25).join('\n') }));
    const size = await terminal.run('du -sh voice/.venv ~/.cache/huggingface; voice/.venv/bin/python --version');
    return `${command}\nafter ${((Date.now() - from) / 1000).toFixed(0)} s\n${size.output}`;
  }, { needs: tool });

  const ready = `${APP} takes dictation without a restart`;
  await report.point(ready, async () => {
    let status;
    for (let i = 0; i < 90 && !(status = (await api('/api/snapshot')).voiceStatus).available; i++) await sleep(1000);
    check(status.available, JSON.stringify(status));
    return JSON.stringify(status);
  }, { needs: prepared });

  const spoken = 'This Mac speaks a sentence into a file';
  await report.point(spoken, () => {
    execFileSync('say', ['-o', sound('aiff'), `[[slnc 800]] ${SENTENCE} [[slnc 800]]`]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', sound('aiff'), sound('wav')]);
    execFileSync('afconvert', ['-f', 'mp4f', '-d', 'aac', sound('aiff'), sound('mp4')]);
    return ['wav', 'mp4'].map((kind) => `${kind}: ${Math.round(fs.statSync(sound(kind)).size / 1024)} KB`).join(', ');
  });

  let t3;
  let browser;
  let page;
  let faults;
  const shot = (name) => page.screenshot({ quality: 80, path: path.join(out, `${name}.jpg`) });
  // The microphone belongs to the reply field of a card, so a thread in T3 has to ask something.
  const connected = 'Chrome with that sentence as its microphone, and T3 for Mac connected in setup';
  await report.point(connected, async () => {
    let version;
    ({ t3, version } = await openT3({ home, temp }));
    await t3.addAgent('/usr/local/bin/node');
    await t3.content('one-ask');
    browser = await installBrowsers(temp).chrome.launch({
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${sound('wav')}%noloop`],
    });
    ({ page, faults } = await openPage(browser));
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await walkSetup(page, { shot });
    return `T3 ${version}`;
  }, { needs: [installed, spoken] });

  await report.point('The sentence as Chrome records it', async () => {
    const lines = [];
    // The first one loads the model.
    for (const time of ['first', 'second']) {
      const recorded = await page.evaluate(async () => {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
        const pieces = [];
        recorder.ondataavailable = (event) => pieces.push(event.data);
        const ended = new Promise((resolve) => {
          recorder.onstop = resolve;
        });
        recorder.start();
        await new Promise((resolve) => setTimeout(resolve, 6000));
        recorder.stop();
        await ended;
        stream.getTracks().forEach((track) => track.stop());
        const form = new FormData();
        form.append('file', new Blob(pieces, { type: recorder.mimeType }), 'voice.webm');
        const from = Date.now();
        const response = await fetch('/api/voice/transcribe', { method: 'POST', body: form });
        return { status: response.status, answer: await response.json(), from };
      });
      check(recorded.status === 200, `It answered ${recorded.status}: ${JSON.stringify(recorded.answer)}`);
      lines.push(`the ${time} time: ${heard(recorded.answer.text, recorded.from)}`);
    }
    return lines.join('\n');
  }, { needs: [ready, connected] });

  await report.point('Dictate an answer on a card', async () => {
    await page.goto(`${BASE}/?view=inbox`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-card-id]').first().click({ timeout: 15_000 });
    const microphone = page.locator('[data-voice-button]').first();
    await microphone.or(page.getByLabel(/^Reply to /)).first().waitFor({ timeout: 15_000 });
    await shot('card');
    check((await microphone.count()) > 0, 'Its reply field has no microphone.');
    const field = page.locator('[data-prompt-composer] textarea').first();
    await microphone.click({ timeout: 10_000 });
    await page.waitForTimeout(6000);
    await shot('recording');
    await microphone.click({ timeout: 10_000 });
    const from = Date.now();
    await page.waitForFunction((one) => one.value || /not captured/i.test(document.body.innerText), await field.elementHandle(), { timeout: 60_000 }).catch(() => {});
    await shot('words');
    const text = await field.inputValue();
    check(text, `Nothing came after ${((Date.now() - from) / 1000).toFixed(0)} s. The page met: ${faults.join(', ') || 'no fault'}`);
    return heard(text, from);
  }, { needs: [ready, connected] });

  await report.point('The same sentence as Safari records it', async () => {
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(sound('mp4'))], { type: 'audio/mp4' }), 'voice.webm');
    const from = Date.now();
    const response = await fetch(`${BASE}/api/voice/transcribe`, { method: 'POST', body: form, signal: AbortSignal.timeout(200_000) });
    const answer = await response.json();
    check(response.ok, `It answered ${response.status}: ${JSON.stringify(answer)}`);
    return heard(answer.text, from);
  }, { needs: [ready, spoken] });

  await report.point('A long recording, a damaged one, and one that names an address', async () => {
    const asked = [];
    const site = http.createServer((request, response) => {
      asked.push(request.url);
      response.end();
    });
    await new Promise((done) => site.listen(0, '127.0.0.1', done));
    const file = (name, bytes) => {
      fs.writeFileSync(path.join(temp, name), bytes);
      return path.join(temp, name);
    };
    // The header of a WAV file with one channel, and 130 seconds of silence at 8 kHz.
    const silence = 130 * 16_000;
    const head = Buffer.from(`RIFF....WAVEfmt ${'.'.repeat(20)}data....`, 'latin1');
    [[4, 36 + silence], [16, 16], [24, 8000], [28, 16_000], [40, silence]].forEach(([at, value]) => head.writeUInt32LE(value, at));
    [[20, 1], [22, 1], [32, 2], [34, 16]].forEach(([at, value]) => head.writeUInt16LE(value, at));
    const hurt = fs.readFileSync(sound('mp4'));
    hurt.fill(0xff, hurt.length / 2, hurt.length / 2 + 100);
    const address = `http://127.0.0.1:${site.address().port}/a.ts`;
    const files = [
      file('long.wav', Buffer.concat([head, Buffer.alloc(silence)])),
      file('hurt.mp4', hurt),
      file('list.webm', `#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n${address}\n#EXT-X-ENDLIST\n`),
    ];
    const read = `import json, sys
from transcribe import load_audio
def seconds(file):
    try: return round(len(load_audio(file)) / 16000, 1)
    except Exception as fault: return type(fault).__name__
print(json.dumps([seconds(file) for file in sys.argv[1:]]))`;
    try {
      const answer = await promisify(execFile)(path.join(folder, 'voice', '.venv', 'bin', 'python'), ['-c', read, ...files], { cwd: path.join(folder, 'voice'), timeout: 60_000 });
      const [long, damaged, list] = JSON.parse(answer.stdout);
      const story = `of 130 s it takes ${long} s, of the damaged one ${damaged} s, the list ends with ${list}, and ${asked.length} requests reached the address`;
      check(long === 120 && damaged > 2 && list === 'InvalidDataError' && asked.length === 0, story);
      return story;
    } finally {
      site.close();
    }
  }, { needs: [prepared, spoken] });

  await browser?.close();
  await t3?.stop();
  await terminal?.close();
  await takeAway(home);
}
