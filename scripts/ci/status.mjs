/*
 * The commit statuses that the workflows answer with, through GitHub's API and the run's own token.
 */
const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_SHA, GITHUB_TOKEN, STATUS_NAME } = process.env;

const ask = (path, more) =>
  fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    signal: AbortSignal.timeout(20_000),
    ...more,
  });

/** What GitHub knows about something in this repository. */
export async function read(path) {
  const answered = await ask(path);
  if (!answered.ok) throw new Error(`GitHub answered ${answered.status} to ${path}`);
  return answered.json();
}

/** The status of that name on a commit, if it has one. */
export async function statusOf(commit, name = STATUS_NAME) {
  const { statuses } = await read(`commits/${commit}/status`);
  return statuses.find((status) => status.context === name);
}

/** Puts the answer on this run's commit. A merge waits for it, so one bad moment at GitHub must not lose it. */
export async function publish({ ok, line, url }, tries = 5) {
  const status = {
    state: ok ? 'success' : 'failure',
    context: STATUS_NAME,
    description: line,
    target_url: url ?? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
  };
  const answered = await ask(`statuses/${GITHUB_SHA}`, { method: 'POST', body: JSON.stringify(status) }).then((response) => response.status, () => 0);
  if (answered === 201) return true;
  console.error(`the status could not be published: ${answered === 0 ? 'no answer' : `answer ${answered}`} from GitHub`);
  if (tries <= 1) return false;
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  return publish({ ok, line, url }, tries - 1);
}
