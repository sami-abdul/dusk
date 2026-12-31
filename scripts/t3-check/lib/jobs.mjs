/** What GitHub's machines do in one run: a job for each entry, all at the same time. */
import { APP } from '../../lib/product.mjs';
import { cutShort } from '../../mac-check/lib/results.mjs';

/** The status a run gives its commit. */
export const STATUS = `${APP.toLowerCase()}/t3`;

/**
 * Everything runs twice: with the T3 its maker tries out next to Dusk and the one everybody has on the
 * linked machine, and the other way round. One of the two computers has a history reader too.
 */
const SETUPS = {
  'next T3 here': ['--laptop', 'nightly', '--studio', 'latest', '--reader'],
  'next T3 there': ['--laptop', 'latest', '--studio', 'nightly'],
};
export const setups = Object.keys(SETUPS);
/** Each of these has a rig of its own, so the answer comes when the longest one is done. */
const WORK = ['connect,open,contract,workstreams,endings,looks', 'drafts', 'restarts', 'stay', 'update', 'flow'];

export const JOBS = setups.flatMap((setup) => WORK.map((parts) => (
  { name: `${setup}, ${new Intl.ListFormat('en-GB').format(parts.split(','))}`, args: [parts, ...SETUPS[setup]].join(' ') })));
/** The setup of a job, by its name. The other jobs of a run have none. */
export const setupOf = (job) => /^(.+?), /.exec(job)?.[1];

/**
 * Every point once, with its state in each setup. One that several jobs tried counts as failed when one
 * of them failed. A job that left nothing, or broke off, is a failed point of its own, unless the run
 * was `stopped`.
 */
export function lines(results, stopped = false) {
  const points = new Map();
  const add = (title, setup, state) => {
    if (!points.has(title)) points.set(title, {});
    if (points.get(title)[setup] !== 'failed') points.get(title)[setup] = state;
  };
  for (const [name, { points: tried, finished }] of results) {
    for (const { title, state } of tried) add(title, setupOf(name), state);
    if (!finished) add(`"${name}" ran to its end`, setupOf(name), stopped ? 'not reached' : 'failed');
  }
  return points;
}

/** How many of those points hold, in one line. One that a setup could not try is not ok. */
export function verdict(results, stopped = false) {
  const states = [...lines(results, stopped).values()].map((one) => Object.values(one));
  const failed = states.filter((one) => one.includes('failed')).length;
  const ok = states.filter((one) => one.every((state) => state === 'ok')).length;
  const rest = [...results.values()].filter(({ finished }) => !finished).length;
  if (stopped && rest) return cutShort(ok, failed, `${rest} of ${results.size} jobs`);
  if (failed) return `${failed} of ${states.length} points failed`;
  return ok < states.length ? `${ok} points are ok, ${states.length - ok} could not be tried` : `All ${ok} points are ok`;
}
