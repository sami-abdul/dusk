/** Local tools stay on this computer with T3 Connect on. A plan finds a request the rules missed on the linked machine. */
import fs from 'node:fs';
import path from 'node:path';
import { APP } from '../../lib/product.mjs';
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { begin } from '../lib/begin.mjs';
import { Page } from '../lib/page.mjs';

export const title = 'A question without closing lines reaches the person through the picked plan';

export async function run({ report, rig, scene, out }) {
  if (!(await begin({ report, scene }))) return;
  await report.point('Local T3 tools stay on this computer with T3 Connect on', () => direct(rig));
  await report.point(title, async () => {
    const name = 'Release the export';
    const quote = 'Only the account owner can lift the lock.';
    const reply = 'I lifted the export lock.';
    const id = await scene.add('studio', name, [{ say: quote }]);
    await scene.shows(name, 'thread');
    const provider = await rig.plan('laptop', 'Export plan', { used: 10, week: 20 });
    const { plans } = await rig.dusk('/api/automation/plans?fresh=1');
    const plan = plans.candidates.find((one) => one.providerInstanceId === provider);
    check(plan, `The test plan is missing. ${JSON.stringify(plans.leftOut)}`);
    rig.script('laptop', null, [{ say: JSON.stringify({ quote }) }], quote);
    await rig.dusk('/api/automation/settings', { method: 'PATCH', body: {
      enabled: true, provider, model: plan.recommendedModel, profile: plans.profile, discovery: true,
    } });
    const took = await scene.shows(name, 'card', 60);
    const card = await scene.cardOf(name);
    check(card.summary === quote, `The card says "${card.summary}".`);
    rig.script('studio', id, [{ say: `The export is ready.\n\n${closing('DONE')}` }]);
    const page = await Page.open(rig.duskUrl, out);
    try {
      await page.answer(card.id, reply, 'missed-question');
      await rig.settled('studio', id, 1);
      await scene.shows(name, 'thread');
      const arrived = await scene.arrivals(reply);
      check(arrived.length === 1 && arrived[0] === id, 'The answer did not arrive exactly once in the right thread.');
      return `The card appeared after ${took.toFixed(1)} s. Its answer reached the linked machine and the card closed.`;
    } finally {
      await page.close();
    }
  });
}

// Run the installed client in its own process so connections made by the rest of the rig do not count.
async function localTools() {
  const { subscribe } = await import('node:diagnostics_channel');
  const { resolve } = await import('node:path');
  const { T3McpClient } = await import('./dusk/server/dist/services/t3-mcp.js');
  const { parseOrchestratorCapabilities } = await import('./dusk/server/dist/services/provider-catalog.js');
  const { settleT3Thread } = await import('./dusk/server/dist/actions/t3-dispatch.js');
  const hosts = [];
  subscribe('undici:client:beforeConnect', ({ connectParams }) => hosts.push(connectParams.hostname));
  const client = new T3McpClient({ t3CliBin: resolve('.local/bin/t3'), t3DataDir: resolve('.t3/userdata') });
  try {
    const plans = await client.callTool('orchestrator_capabilities', {});
    const settled = await settleT3Thread(client, process.argv[1]);
    return { hosts, plans: plans.ok && parseOrchestratorCapabilities(plans.data).size, settled: settled.ok };
  } finally {
    await client.close();
  }
}

async function direct(rig) {
  const id = await rig.thread('laptop', { title: 'Check the packing list', approvals: true, steps: [{ say: 'All packed.' }] });
  const data = path.join(rig.home('laptop'), '.t3', 'userdata');
  const file = path.join(data, 'server-runtime.json');
  const original = fs.readFileSync(file);
  const runtime = JSON.parse(original);
  const relay = rig.address('laptop', 'connect');
  runtime.connectTunnel = { hostname: relay.host, pid: runtime.pid, unreachable: false };
  const secrets = path.join(data, 'secrets');
  const created = fs.mkdirSync(secrets, { recursive: true });
  const files = [];
  try {
    for (const name of ['cloud-linked-user-id.bin', 'cloud-endpoint-runtime-config.bin']) {
      const item = path.join(secrets, name);
      fs.writeFileSync(item, 'rig only', { flag: 'wx' });
      files.push(item);
    }
    fs.writeFileSync(file, JSON.stringify(runtime));
    check(await rig.t3('laptop', ['mcp', 'url']) === relay.url + '/mcp', 'The T3 command did not name the relay.');
    const code = `console.log(JSON.stringify(await (${localTools.toString()})()))`;
    const result = JSON.parse(await rig.exec('laptop', ['node', '--input-type=module', '-e', code, id]));
    check(!result.hosts.includes(relay.host), `The T3 command named the relay and ${APP} tried to connect to it.`);
    check(result.hosts.includes('127.0.0.1') && result.plans > 0, 'No live plans came from the local tool server.');
    const { thread } = await (await rig.client('laptop')).thread(id);
    check(result.settled && thread.settledAt, 'T3 did not settle the thread.');
    return `The command named the relay. ${APP} read the plans and settled the thread on this computer without contacting the relay.`;
  } finally {
    fs.writeFileSync(file, original);
    for (const item of files) fs.unlinkSync(item);
    if (created) fs.rmdirSync(secrets);
  }
}
