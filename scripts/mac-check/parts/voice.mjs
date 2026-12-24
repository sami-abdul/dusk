/**
 * Dictation on a Mac, set up as docs/features.md says. This Mac speaks a sentence into a file. Chrome takes it
 * as the microphone and records it on Dusk's page, and the server gets it once more as Safari records it.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { APP } from '../../lib/product.mjs';
import { api, BASE, job } from '../lib/app.mjs';
import { installBrowsers, openPage, walkSetup } from '../lib/browsers.mjs';
import { agree, said, takeAway } from '../lib/commands.mjs';
import { installNodeFromItsSite } from '../lib/node.mjs';
import { installWith } from '../lib/outside.mjs';
import { readme } from '../lib/readme.mjs';
import { check, Skip } from '../lib/report.mjs';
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
    await installWith(terminal, 'curl -LsSf https://astral.sh/uv/install.sh | sh', { timeoutMs: 5 * 60_000 });
    await openTerminal('terminal-with-uv');
    const found = await terminal.run('whence -p uv && uv --version');
    check(found.status === 0, said(found));
    return found.output;
  }, { needs: installed });

  const prepare = () => readme(path.join(repo, 'docs', 'features.md')).commandsOf('Dictation')[0][0];
  await report.point('The command for dictation, stopped with Ctrl+C on its way', async () => {
    const mark = path.join(folder, 'voice', '.venv', 'preparing');
    const from = Date.now();
    const running = terminal.start(prepare(), /Dictation is ready/, { timeoutMs: 10 * 60_000 });
    while (!fs.existsSync(mark) && Date.now() - from < 5 * 60_000) await sleep(50);
    // The packages are there now, and the speech model is not.
    const ended = await Promise.race([running, sleep(1500)]);
    const onItsWay = fs.existsSync(mark) && !ended;
    await terminal.interrupt();
    const { output } = await running;
    const form = new FormData();
    form.append('file', new Blob([Buffer.alloc(1000)]), 'voice.webm');
    const { status } = await fetch(`${BASE}/api/voice/transcribe`, { method: 'POST', body: form });
    const story = `stopped after ${((Date.now() - from) / 1000).toFixed(0)} s. A recording then gets the answer ${status}.\n${output.split('\n').slice(-8).join('\n')}`;
    check(onItsWay && status === 503, `${onItsWay ? '' : 'It was not on its way any more.\n'}${story}`);
    return story;
  }, { needs: tool });

  const prepared = 'The command for dictation';
  let pid;
  await report.point(prepared, async () => {
    const command = prepare();
    pid = job()?.pid;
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
    check(status.available && pid && job()?.pid === pid, `${JSON.stringify(status)}, by process ${job()?.pid} and before by ${pid}`);
    return JSON.stringify(status);
  }, { needs: prepared });

  const spoken = 'This Mac speaks a sentence into a file';
  await report.point(spoken, () => {
    execFileSync('say', ['-o', sound('aiff'), `[[slnc 800]] ${SENTENCE} [[slnc 800]]`]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', sound('aiff'), sound('wav')]);
    execFileSync('afconvert', ['-f', 'mp4f', '-d', 'aac', sound('aiff'), sound('mp4')]);
    // In this one the sound gets another rate and a second channel on the way.
    const halves = [['22050', '1'], ['44100', '2']].map(([rate, channels]) => {
      execFileSync('afconvert', ['-f', 'adts', '-d', `aac@${rate}`, '-c', channels, sound('aiff'), sound('part')]);
      return fs.readFileSync(sound('part'));
    });
    fs.writeFileSync(sound('aac'), Buffer.concat(halves));
    return ['wav', 'mp4', 'aac'].map((kind) => `${kind}: ${Math.round(fs.statSync(sound(kind)).size / 1024)} KB`).join(', ');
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
    // The OpenSpec change one-kind-of-card gives the cards of a connected T3 the full reply field.
    if ((await microphone.count()) === 0) throw new Skip('The cards of a connected T3 have a plain reply field, without a microphone.');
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

  await report.point('Recordings that are long, damaged, changed on the way, or name an address', async () => {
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
    const lost = Buffer.from(hurt);
    hurt.fill(0xff, hurt.length / 2, hurt.length / 2 + 100);
    // Every piece of sound. They lie in the boxes named mdat, each with its length in front.
    for (let at = lost.indexOf('mdat'); at !== -1; at = lost.indexOf('mdat', at + 4)) lost.fill(0xff, at + 4, at - 4 + lost.readUInt32BE(at - 4));
    const address = `http://127.0.0.1:${site.address().port}/a.ts`;
    const files = [
      file('long.wav', Buffer.concat([head, Buffer.alloc(silence)])),
      file('hurt.mp4', hurt),
      file('lost.mp4', lost),
      sound('aac'),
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
      const [long, damaged, nothing, changed, list] = JSON.parse(answer.stdout);
      const story = `of 130 s it takes ${long} s, of the damaged one ${damaged} s and of the changed one ${changed} s. One without a whole piece ends with ${nothing}, the list with ${list}, and ${asked.length} requests reached the address.`;
      check(long === 120 && damaged > 2 && changed > damaged * 1.5 && [nothing, list].every((one) => typeof one === 'string') && asked.length === 0, story);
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
