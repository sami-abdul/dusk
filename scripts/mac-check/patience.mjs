#!/usr/bin/env node
/**
 * Waits until every Mac of this run has started, and cancels the run when one never comes. GitHub drops
 * a job that got no machine for 15 minutes and then ends the whole run as failed, whatever
 * `continue-on-error` says. That mails the owner about a shortage and not about a fault.
 */
const LIMIT_SECONDS = 13 * 60;
const { GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
const run = `https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
const ask = (url, method = 'GET') => fetch(url, {
  method, headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15_000),
}).then((answer) => (answer.ok ? answer : Promise.reject(new Error(`GitHub answered ${answer.status}`))));

while (true) {
  try {
    const { jobs } = await (await ask(`${run}/jobs?per_page=100`)).json();
    const macs = jobs.filter((job) => job.labels.some((label) => label.startsWith('macos')));
    const waiting = macs.filter((job) => job.status === 'queued');
    const seconds = Math.max(0, ...waiting.map((job) => (Date.now() - Date.parse(job.created_at)) / 1000));
    console.log(`${macs.length - waiting.length} of ${macs.length} Macs came, the oldest wait is ${Math.round(seconds)} s`);
    if (macs.length > 0 && waiting.length === 0) break;
    if (seconds > LIMIT_SECONDS) {
      await ask(`${run}/cancel`, 'POST');
      console.log(`No Mac for ${waiting.map((job) => job.name).join(', ')}. This run is cancelled.`);
      break;
    }
  } catch (err) {
    console.log(`${err.message}. Asking again.`);
  }
  await new Promise((resolve) => setTimeout(resolve, 20_000));
}
