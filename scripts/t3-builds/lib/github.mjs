/** What the workflow asks of GitHub and tells it, for the repository it runs in. */
import { T3, TAG } from './names.mjs';
import { isOurs, noMachine, readRun } from './rules.mjs';

const { GITHUB_API_URL = 'https://api.github.com', GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_TOKEN } = process.env;

async function ask(url, { method = 'GET', body, type = 'application/json', accept = 'application/vnd.github+json', missing = false } = {}) {
  for (let tries = 4; ; tries--) {
    // What changes something is told once: whether it arrived is seen in what comes after.
    const last = tries === 1 || method !== 'GET';
    try {
      const answer = await fetch(url, {
        method, body, signal: AbortSignal.timeout(180_000),
        headers: { accept, 'user-agent': 'generic-client', ...(GITHUB_TOKEN ? { authorization: `Bearer ${GITHUB_TOKEN}` } : {}), ...(body ? { 'content-type': type } : {}) },
      });
      if (answer.ok) return answer;
      if (answer.status === 404 && missing) return null;
      throw Object.assign(new Error(`GitHub answered ${answer.status} to ${method} ${new URL(url).pathname}: ${(await answer.text()).slice(0, 200)}`), { final: answer.status < 500 && answer.status !== 429 });
    } catch (err) {
      if (last || err.final) throw err;
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
  }
}

const api = async (path, { body, ...more } = {}) => {
  const answer = await ask(`${GITHUB_API_URL}/repos/${path}`, { ...more, body: body && JSON.stringify(body) });
  const text = await answer?.text();
  return text ? JSON.parse(text) : null;
};

/** The files of T3's release of a version, or null while there is none. */
export const t3Files = async (version) => (await api(`${T3}/releases/tags/v${version}`, { missing: true }))?.assets.filter((one) => one.state === 'uploaded').map((one) => one.name) ?? null;

/** Our own release and its issue. The rules of publishing know only these names, so a test can stand in for GitHub. */
export function ours(repository = GITHUB_REPOSITORY) {
  return {
    release: () => api(`${repository}/releases/tags/${TAG}`, { missing: true }),
    makeRelease: (name, body) => api(`${repository}/releases`, { method: 'POST', body: { tag_name: TAG, name, body, prerelease: true, make_latest: 'false' } }),
    files: async (id) => {
      const all = [];
      for (let page = 1; ; page++) {
        const some = await api(`${repository}/releases/${id}/assets?per_page=100&page=${page}`);
        all.push(...some);
        if (some.length < 100) return all;
      }
    },
    read: async ({ url }) => (await ask(url, { accept: 'application/octet-stream' })).text(),
    upload: async (release, name, bytes, type) => (await ask(`${release.upload_url.replace(/\{.*$/, '')}?name=${encodeURIComponent(name)}`, { method: 'POST', body: bytes, type })).json(),
    rename: ({ id }, name) => api(`${repository}/releases/assets/${id}`, { method: 'PATCH', body: { name } }),
    remove: ({ id }) => api(`${repository}/releases/assets/${id}`, { method: 'DELETE' }),
    issues: () => api(`${repository}/issues?state=all&creator=${encodeURIComponent('github-actions[bot]')}&per_page=100`),
    openIssue: (title, body) => api(`${repository}/issues`, { method: 'POST', body: { title, body } }),
    changeIssue: ({ number }, change) => api(`${repository}/issues/${number}`, { method: 'PATCH', body: change }),
  };
}

/** The runs that build one version each. */
const RUNS = `${GITHUB_REPOSITORY}/actions/workflows/t3-build.yml`;
export const underWay = async (branch) => (await api(`${RUNS}/runs?branch=${encodeURIComponent(branch)}&per_page=100`)).workflow_runs
  .filter((one) => one.status !== 'completed').map((one) => readRun(one.display_title)).filter(Boolean);
export const startRun = (branch, inputs) => api(`${RUNS}/dispatches`, { method: 'POST', body: { ref: branch, inputs } });

/** The jobs of this run that never began, since GitHub had no machine for them. It gives up after about a quarter of an hour, on a Mac above all. Outside a workflow there are none. */
export const withoutMachine = async () => (!GITHUB_RUN_ID ? [] : noMachine((await api(`${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?per_page=100`)).jobs));

/** What `builds.json` in the release says now, or null while there is none. When GitHub does not give it out, that is an error and no answer. */
export async function listNow(gh, release) {
  if (!release) return null;
  for (let tries = 3; ; tries--) {
    const all = (await gh.files(release.id)).filter((one) => one.state === 'uploaded');
    // A run that ended between taking the old list away and naming the new one leaves only the new one.
    const file = all.find((one) => one.name === 'builds.json') ?? all.find((one) => one.name === 'builds.json.new' && isOurs(one));
    try {
      return file ? await gh.read(file) : null;
    } catch (err) {
      // Another run can put a new list in its place at this moment.
      if (tries === 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}
