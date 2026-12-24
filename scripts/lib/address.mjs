/** `scripts/address.sh`: the address at which other devices open the app. */
import { rightsProblem } from './make.mjs';
import { APP, command, ROOT, systemProblem, userProblem } from './product.mjs';
import { howItRuns, lastWords, letGo, start, stop, waitUntilItAnswers } from './running.mjs';
import { address as listens, saveSettings } from './settings.mjs';
import { tail } from './shell.mjs';
import { helpOf, main, options, say, step, Stop, toTheEnd } from './talk.mjs';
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

async function tell(p, address) {
  const runner = await howItRuns(p);
  saveSettings({ tailscaleUrl: address });
  if (!runner) return say(`${APP} opens at ${address} as soon as it runs. Start it with: ${command(p.root, 'start.sh')}`);
  try {
    const at = await toTheEnd(() => step(`Starting ${APP} again`, async () => {
      await stop(p, runner);
      await start(p, runner);
      return waitUntilItAnswers(p, runner, inPlace(p)?.id, 60);
    }));
    if (!at) throw new Error(await lastWords(runner));
  } catch (err) {
    throw new Stop(`\nThe address is saved, and ${APP} does not answer. The last lines were:\n${tail(err.output ?? err.message)}`);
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
