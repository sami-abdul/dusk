/** `scripts/address.sh`: the address at which other devices open the app. */
import path from 'node:path';
import { rightsProblem } from './make.mjs';
import { again, APP, command, ROOT, systemProblem, userProblem } from './product.mjs';
import { howItRuns, lastWords, letGo, opensAt, readNote, start, stop, waitUntilItAnswers } from './running.mjs';
import { address as listens, saveSettings } from './settings.mjs';
import { tail } from './shell.mjs';
import { helpOf, main, options, say, step, Stop, stopped, toTheEnd } from './talk.mjs';
import { alone, inPlace, places } from './versions.mjs';

/**
 * The address without a page after it. People leave `https://` out. With the port of the server itself
 * it is `http://` that they left out: the server has no certificate, and refuses a page from the other one.
 */
function readAddress(text) {
  const isWhole = text.includes('://');
  const url = URL.parse(isWhole ? text : `https://${text}`);
  if (url && !isWhole && Number(url.port) === listens().port) url.protocol = 'http:';
  if (url && /^https?:$/.test(url.protocol)) return url.origin;
  throw new Stop(`A browser cannot open ${text}. An address looks like this: https://laptop.example.ts.net`, 2);
}

const isHere = (host) => /^(localhost|127\..*|\[?::1\]?)$/.test(host);

/**
 * Whether an address needs a server that listens on the network: it names the server's own port. Any other has
 * a proxy in front of it, and so may one of Tailscale's.
 */
function isDirect(address, url) {
  const { protocol, hostname, port } = new URL(address);
  return protocol === 'http:' && port === new URL(url).port && !isHere(hostname) && !hostname.endsWith('.ts.net');
}

async function tell(p, address) {
  const runner = await howItRuns(p);
  // Ctrl+C until here says that nothing was changed.
  stopped.throwIfAborted();
  const file = saveSettings({ tailscaleUrl: address });
  if (!runner) return say(`${APP} opens at ${address} as soon as it runs. Start it with: ${command(p.root, 'start.sh')}`);
  let at;
  try {
    at = await toTheEnd(() => step(`Starting ${APP} again`, async () => {
      const before = readNote(p)?.pid;
      // Another program can keep the inbox open after the server ended. That is no reason to leave it stopped.
      const trouble = await stop(p, runner).then(() => null, (err) => err);
      await start(p, runner);
      const now = await waitUntilItAnswers(p, runner, inPlace(p)?.id, 60);
      if (trouble && (!now || now.pid === before)) throw trouble;
      return now;
    }));
    if (!at) throw new Error(await lastWords(runner));
  } catch (err) {
    throw new Stop(`\nThe address is saved, but ${APP} did not start again with it. The last lines were:\n${tail(err.output ?? err.message)}`);
  }
  if (at.url && !(await opensAt(at.url, address))) {
    throw new Stop(`\nThe address is saved in ${file}, but ${APP} does not use it. COMMAND_INBOX_CONFIG or COMMAND_INBOX_TAILSCALE_URL ` +
      `is set in this terminal, or where ${APP} is started. Take it away there, start ${APP} again, then run this again:${again()}`);
  }
  if (at.url && isDirect(address, at.url) && isHere(listens().host) && !(await opensAt(address, address))) {
    throw new Stop(`\nThe address is saved, but ${APP} listens only on this computer, so no other device can open it there. ` +
      `To change that, see "With an access token" in\n  ${path.join(p.root, 'docs', 'access.md')}`);
  }
  say('', `${APP} opens at ${address} now. On this computer the address stays as it was.`);
}

await main(async () => {
  const help = helpOf('address.sh');
  const [text] = options({}, help, 1).rest;
  if (!text) throw new Stop(help, 2);
  const p = places(ROOT);
  const problem = systemProblem() ?? userProblem() ?? rightsProblem(p.root);
  if (problem) throw new Stop(problem);
  const address = readAddress(text);
  await alone(p, async () => {
    // Notes to a terminal from a command that was cut off would count as said now.
    letGo(p);
    try {
      await tell(p, address);
    } finally {
      letGo(p);
    }
  });
});
