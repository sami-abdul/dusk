/** What GitHub's machines do in one run: a job for each entry, all at the same time. */
import { APP } from '../../lib/product.mjs';

/** The status a run gives its commit. */
export const STATUS = `${APP.toLowerCase()}/t3`;

/**
 * Every part runs twice: with the T3 its maker tries out next to Dusk and the one everybody has on the
 * linked machine, and the other way round. One of the two computers has a history reader too.
 */
const SETUPS = {
  'next T3 here': ['--laptop', 'nightly', '--studio', 'latest', '--reader'],
  'next T3 there': ['--laptop', 'latest', '--studio', 'nightly'],
};
export const setups = Object.keys(SETUPS);
/** The parts of each job. One rig does them in this order. */
const TOGETHER = ['connect,restarts', 'stay', 'update'];

export const JOBS = setups.flatMap((setup) => TOGETHER.map((parts) => ({
  name: `${setup}, ${parts.replace(',', ' and ')}`, setup, args: [parts, ...SETUPS[setup]].join(' '),
})));

/** Every point once, with its state in each setup. One that several jobs tried counts as failed when one of them failed. */
export function lines(results) {
  const points = new Map();
  for (const { name, setup } of JOBS) {
    for (const { title, state } of results.get(name)?.points ?? []) {
      if (!points.has(title)) points.set(title, {});
      if (points.get(title)[setup] !== 'failed') points.get(title)[setup] = state;
    }
  }
  return points;
}
