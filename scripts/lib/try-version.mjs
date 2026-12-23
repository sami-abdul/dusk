/**
 * Run from a version that is about to take over: loads all of it, opens a copy of the inbox with it,
 * and says where it will listen. It does not start the server, which would read T3 and send alerts.
 */
const [copy, toStart] = process.argv.slice(2);
const load = (name) => import(new URL(`../../server/dist/${name}`, import.meta.url).href);

await load('index.js');
if (copy) new (await load('db.js')).Store(copy).db.close();
const { loadConfig } = await load('config.js');
const { localUrl, startProblem } = await load('start-checks.js');
const { t3InstallState, t3StartLine } = await load('adapters/t3-install.js');
const config = loadConfig();
const t3 = t3InstallState(config);
console.log(JSON.stringify({
  url: localUrl(config),
  problem: toStart ? await startProblem(config) : null,
  t3: t3 === 'ready' ? null : t3StartLine(t3),
}));
