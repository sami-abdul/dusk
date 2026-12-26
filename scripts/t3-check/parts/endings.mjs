/** A plan finds a request the rules missed on the linked machine. */
import { check } from '../../mac-check/lib/report.mjs';
import { closing } from '../../t3-rig/lib/content.mjs';
import { begin } from '../lib/begin.mjs';
import { Page } from '../lib/page.mjs';

export const title = 'A question without closing lines reaches the person through the picked plan';

export async function run({ report, rig, scene, out }) {
  if (!(await begin({ report, scene }))) return;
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
