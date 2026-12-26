import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commandPath } from '../adapters/files.js';
import type { LinkedGitHub } from '../linked-accounts/types.js';
import type { ReviewPill, TrackerPullRequest } from '../types.js';
import { mapLimited, streamFor, TrackerReadError, wait, type SourceWorkstream, type TrackerConfig, type TrackerWorkspace } from './sources.js';

interface Reviewer { login?: string; name?: string | null; teamName?: string; slug?: string }
interface Review { author?: Reviewer | null; state: string }
interface Check { status?: string; state?: string; conclusion?: string }
export interface GitHubPr {
  repository: string;
  viewerLogin?: string;
  /** From the connected account, and what it waits for from the person: a review, or a step on their own pull request. */
  waitsFor?: 'review' | 'step';
  number: number;
  title: string;
  url: string;
  headRefName?: string;
  body?: string;
  updatedAt?: string;
  author?: Reviewer & { __typename?: string } | null;
  isDraft?: boolean;
  reviewDecision?: string | null;
  mergeStateStatus?: string;
  reviewRequests?: Reviewer[];
  reviews?: Review[];
  statusCheckRollup?: Check[];
  /** When GitHub was asked. Its answer can be a little newer, and never older. */
  readAt?: string;
}

/** The open pull requests that one read of the board brought. */
export interface OpenPulls {
  /** Who read them: the GitHub CLI, or the account that is connected now. `viewer` is the login of that account. */
  by: 'cli' | 'account';
  viewer?: string | null;
  prs: GitHubPr[];
  /** Whether this one would be among them if it were open. */
  wouldHave: (pull: { repository: string; author: string | null; movedAt: string | null }) => boolean;
}

type ReviewConfig = Pick<TrackerConfig, 'operatorNames' | 'prReviewerRules'>;
const normalize = (s: string) => s.trim().replace(/^@/, '').toLowerCase();

function ruleFor(repo: string, config: ReviewConfig) {
  return config.prReviewerRules.find(({ repoPattern }) => {
    if (!repoPattern.trim()) return false;
    try {
      return new RegExp(repoPattern, 'i').test(repo);
    } catch {
      return normalize(repo).includes(normalize(repoPattern));
    }
  });
}

/** Who reviews a repository when nobody is asked, as the settings file says it. */
const reviewerLabel = (repo: string, config: ReviewConfig) => ruleFor(repo, config)?.label.trim().replace(/\s+reviewer$/i, '') || null;

/** The same for somebody's pull request. Null when that is their own, as nobody reviews that. A rule can mean the person themself, by one of their names or by "me". */
export function reviewerByRule(repo: string, author: { login: string | null; name: string | null } | null, config: ReviewConfig, logins: readonly string[]): { login: string | null; name: string } | null {
  const name = reviewerLabel(repo, config);
  if (!name) return null;
  const isMe = GENERIC_OPERATOR.test(name) || [...config.operatorNames, ...logins].some((one) => normalize(one) === normalize(name));
  const isAuthor = (one: string) => [author?.login, author?.name].some((known) => known && normalize(known) === normalize(one));
  // Somebody else can have the name of the person, so the other names count only as long as nobody knows a login.
  const handles = [...logins, ...config.operatorNames.filter((one) => one.trim().startsWith('@'))];
  const isOwn = isMe
    ? (handles.length ? Boolean(author?.login && handles.some((one) => normalize(one) === normalize(author.login!))) : [name, ...config.operatorNames].some(isAuthor))
    : isAuthor(name);
  if (isOwn) return null;
  return { login: (isMe && logins[0]) || null, name };
}

/** Whether the settings file names this repository, its organization or a rule for it. The GitHub CLI reads these and no others. */
export const isNamedRepository = (repo: string, config: ReviewConfig & Pick<TrackerConfig, 'workspaces'>) => ruleFor(repo, config) !== undefined
  || config.workspaces.some(({ githubRepos = [], githubOrgs = [] }) => githubRepos.some((one) => normalize(one) === normalize(repo)) || githubOrgs.some((one) => normalize(one) === normalize(repo).split('/')[0]));

function aliases(user: Reviewer) {
  return [user.login, user.name, user.teamName, user.slug].filter((name): name is string => !!name?.trim());
}

const GENERIC_OPERATOR = /^(me|you|operator)$/i;
/** A team that the connected account may not name. */
const SOME_TEAM = 'a team';
export const teamName = (name?: string | null) => !name || name === SOME_TEAM ? SOME_TEAM : `the ${name} team`;

export function describePr(pr: GitHubPr, config: ReviewConfig): TrackerPullRequest {
  const pills: ReviewPill[] = [];
  const add = (kind: ReviewPill['kind'], text: string) => pills.push({ kind, label: 'PR open · ' + text });
  // A GitHub account is the operator only by its login: the signed-in account, or a configured `@login`.
  // Other operator names are compared only with reviewers named by a rule, never with a person's
  // display name or someone else's login.
  const handles = new Set(config.operatorNames.filter(name => name.trim().startsWith('@')).map(normalize).filter(Boolean));
  if (pr.viewerLogin?.trim()) handles.add(normalize(pr.viewerLogin));
  const names = new Set(config.operatorNames.filter(name => !name.trim().startsWith('@')).map(normalize)
    .filter(name => name && !GENERIC_OPERATOR.test(name)));
  const requested = (pr.reviewRequests ?? []).filter(r => aliases(r).length);
  const reviewers = new Set(requested.flatMap(aliases));
  const asked = new Set([...reviewers].map(normalize));
  const opinions = new Map<string, string>();
  for (const review of pr.reviews ?? []) {
    if (!review.author || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;
    for (const name of aliases(review.author)) {
      reviewers.add(name);
      opinions.set(normalize(name), review.state);
    }
  }
  const decision = pr.reviewDecision;
  const critics = [...opinions.keys()].filter(name => opinions.get(name) === 'CHANGES_REQUESTED');
  // GitHub still says so after they are asked again. On one's own pull request the turn is theirs then.
  const askedAgain = pr.waitsFor === 'step' && critics.length > 0 && critics.every(name => asked.has(name));
  const changes = !askedAgain && (decision ? decision === 'CHANGES_REQUESTED' : critics.length > 0);
  const approved = decision ? decision === 'APPROVED' : !critics.length && [...opinions.values()].includes('APPROVED');
  const checks = (pr.statusCheckRollup ?? []).map(check => (check.conclusion || check.state || check.status || '').toUpperCase());
  const failing = checks.some(c => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(c));
  const passing = checks.every(c => ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c));

  const isMe = (r: Reviewer) => {
    if (r.slug || r.teamName) return false;
    if (r.login?.trim()) return handles.has(normalize(r.login));
    const label = r.name?.trim();
    return Boolean(label && (names.has(normalize(label)) || GENERIC_OPERATOR.test(label)));
  };

  if (pr.isDraft) {
    if (pr.waitsFor === 'review') add('review_by_you', 'Review by you');
    pills.push({ kind: 'draft', label: 'PR draft' });
  } else {
    // An explicit re-request is current even if that reviewer approved an earlier revision.
    if (!requested.length && !changes && decision !== 'APPROVED') {
      const label = reviewerLabel(pr.repository, config);
      // Nobody reviews their own.
      const wanted = label && !(pr.waitsFor === 'step' && isMe({ name: label }));
      if (wanted && !['APPROVED', 'CHANGES_REQUESTED'].includes(opinions.get(normalize(label)) ?? '')) {
        requested.push({ name: label });
        reviewers.add(label);
      }
    }
    if (pr.waitsFor === 'review' || requested.some(isMe)) add('review_by_you', 'Review by you');
    // A team without a name is most likely the person's own.
    const others = requested.filter(r => !isMe(r) && !(pr.waitsFor === 'review' && r.teamName === SOME_TEAM))
      .map(r => r.teamName || r.slug ? teamName(r.teamName || r.slug) : r.name?.trim() || r.login);
    if (others.length) add('blocked_on_reviewer', 'Code review blocked on ' + [...new Set(others)].join(', '));
    if (!requested.length && decision === 'REVIEW_REQUIRED') add('review_required', 'Review required');
    if (changes) add('changes_requested', 'Changes requested');
    if (failing) add('checks_failing', 'Checks failing');
    if (pr.mergeStateStatus === 'DIRTY') add('conflicts', 'Merge conflict');
    if (!pills.length && decision !== 'REVIEW_REQUIRED' && pr.mergeStateStatus === 'CLEAN' && passing) {
      add('ready_to_merge', 'Ready to merge');
    } else if (approved && (!requested.length || pr.waitsFor === 'step')) {
      add('approved', 'Approved');
    }
    if (!pills.length) pills.push({ kind: 'open', label: 'PR open' });
  }
  const { repository, number, title, url } = pr;
  return { repository, number, title, url, reviewers: [...reviewers], pills };
}

const execute = promisify(execFile);
export type Gh = (args: string[]) => Promise<string>;
const gh: Gh = async args => (await execute('gh', args, {
  timeout: 30_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, PATH: commandPath(), GH_PROMPT_DISABLED: '1' },
})).stdout;

const pullFields = (team: string) => `
  fragment pull on PullRequest {
    title url number headRefName body isDraft reviewDecision mergeStateStatus updatedAt
    author { __typename login ... on User { name } }
    reviewRequests(first: 100) {
      nodes {
        requestedReviewer {
          ${team}
          ... on User { login name }
          ... on Mannequin { login name }
          ... on Bot { login }
        }
      }
    }
    reviews: latestOpinionatedReviews(first: 100) { nodes { author { login ... on User { name } } state } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  }`;
const pullRequestsQuery = `
  query($owner: String!, $repo: String!, $endCursor: String) {
    viewer { login }
    repository(owner: $owner, name: $repo) {
      pullRequests(first: 50, states: [OPEN], after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes { ...pull }
      }
    }
  }` + pullFields('... on Team { teamName: name slug } ... on EnterpriseTeam { teamName: name slug }');
const MOST_FOUND = 50;
/** Those that changed last. */
const searchFor = (who: string) =>
  `search(type: ISSUE, first: ${MOST_FOUND}, query: "is:pr is:open archived:false ${who} sort:updated-desc") {
      nodes { ... on PullRequest { repository { nameWithOwner } ...pull } }
    }`;
/**
 * The name of a team takes the right to read organizations, and GitHub answers nothing at all to an account
 * without it, so only the kind of reviewer is asked for. One's own that asks one's team is not to review.
 */
const waitingQuery = `
  query {
    viewer { login }
    asked: ${searchFor('-author:@me review-requested:@me')}
    own: ${searchFor('author:@me')}
  }` + pullFields('__typename');

/** GitHub leaves a gap for each entry that the account may not see. */
interface PrNode extends Omit<GitHubPr, 'repository' | 'reviewRequests' | 'reviews'> {
  reviewRequests: { nodes: ({ requestedReviewer: Reviewer & { __typename?: string } | null } | null)[] } | null;
  reviews: { nodes: (Review | null)[] } | null;
  commits: { nodes: ({ commit: { statusCheckRollup?: Check | null } } | null)[] } | null;
}

const fromNode = ({ reviewRequests, reviews, commits, ...pr }: PrNode, repository: string, readAt: string, viewerLogin?: string): GitHubPr => ({
  ...pr, repository, readAt, viewerLogin,
  reviewRequests: reviewRequests?.nodes.flatMap(n => n?.requestedReviewer?.__typename?.endsWith('Team') ? { teamName: SOME_TEAM } : n?.requestedReviewer ?? []),
  reviews: reviews?.nodes.flatMap(n => n ?? []),
  statusCheckRollup: commits?.nodes.flatMap(n => n?.commit.statusCheckRollup ?? []),
});

interface PrPage {
  data?: {
    viewer?: { login: string };
    repository?: { pullRequests?: { nodes?: PrNode[]; pageInfo?: { hasNextPage?: unknown; endCursor?: unknown } } } | null;
  } | null;
  errors?: unknown[];
}

/**
 * The open PRs of one repository. `gh --paginate` follows `pageInfo`, so a page without it, or a last
 * page that still has more, means the list stopped short. That read fails, and the caller keeps the
 * PRs it read last time and reports GitHub unavailable, rather than dropping the rest.
 */
async function fetchRepo(repository: string, run: Gh) {
  const [owner, repo] = repository.split('/');
  const readAt = new Date().toISOString();
  const output = await run(['api', 'graphql', '--paginate', '--slurp',
    '-f', 'query=' + pullRequestsQuery, '-f', 'owner=' + owner, '-f', 'repo=' + repo]);
  const pages = JSON.parse(output) as PrPage[];
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('GitHub response malformed');
  return pages.flatMap((page, index) => {
    if (page?.errors?.length) throw new Error('GitHub query failed');
    const connection = page?.data?.repository?.pullRequests;
    const info = connection?.pageInfo;
    if (!connection || !Array.isArray(connection.nodes) || typeof info?.hasNextPage !== 'boolean') {
      throw new Error('GitHub response malformed');
    }
    if (info.hasNextPage && (index === pages.length - 1 || typeof info.endCursor !== 'string' || !info.endCursor)) {
      throw new Error('GitHub pagination stopped early');
    }
    return connection.nodes.map(node => fromNode(node, repository, readAt, page.data?.viewer?.login));
  });
}

type FoundNode = PrNode & { repository: { nameWithOwner: string } };
interface WaitingAnswer {
  data?: { viewer?: { login: string }; asked?: { nodes?: (FoundNode | null)[] }; own?: { nodes?: (FoundNode | null)[] } } | null;
  errors?: { path?: unknown[] }[];
}
/** What makes a pull request the turn of whoever made it. One that only waits for someone else has none of these. */
export const YOUR_TURN: ReviewPill['kind'][] = ['changes_requested', 'checks_failing', 'conflicts', 'approved', 'ready_to_merge'];
/** GitHub works out whether a pull request can be merged once it is asked. This is the time it gets for that. */
export const MERGE_STATE_MS = 3_000;
const undecided = (pr: GitHubPr) => pr.waitsFor === 'step' && !pr.isDraft && pr.mergeStateStatus === 'UNKNOWN';

/**
 * The open pull requests that wait on the person whose GitHub account is connected, and `open`, all that GitHub named.
 * `previous` is the last such read.
 */
export async function readWaiting(ask: NonNullable<LinkedGitHub['ask']>, config: ReviewConfig, previous: GitHubPr[] = []): Promise<{ prs: GitHubPr[]; open: OpenPulls }> {
  async function read(): Promise<OpenPulls> {
    const readAt = new Date().toISOString();
    const answer = await ask(waitingQuery);
    // The account is the GitHub CLI's, and this computer has none any more.
    if (!answer) return { by: 'account', prs: [], wouldHave: () => false };
    const { data, errors } = (answer.body as WaitingAnswer | null) ?? {};
    const { viewer, asked, own } = data ?? {};
    if (!asked?.nodes || !own?.nodes) {
      throw new TrackerReadError('GitHub could not be read', 'github_unread', answer.status, answer.retryAfterMs);
    }
    // GitHub leaves out tests that the account may not see, as if there were none.
    const isBlind = errors?.some(({ path }) => path?.includes('statusCheckRollup'));
    const pulls = (nodes: (FoundNode | null)[], waitsFor: GitHubPr['waitsFor']): GitHubPr[] => nodes.flatMap(node => {
      if (!node?.repository) return [];
      const pr = fromNode(node, node.repository.nameWithOwner, readAt, viewer?.login);
      return { ...pr, waitsFor, ...(isBlind && !pr.statusCheckRollup?.length ? { statusCheckRollup: undefined } : {}) };
    });
    const theirs = pulls(own.nodes, 'step');
    // A list that is full ends at the one that changed longest ago, and nobody knows what comes after it.
    const since = own.nodes.length < MOST_FOUND ? '' : theirs.at(-1)?.updatedAt ?? '~';
    return {
      by: 'account', viewer: viewer?.login, prs: [...pulls(asked.nodes, 'review'), ...theirs],
      wouldHave: ({ author, movedAt }) => Boolean(viewer && author && normalize(author) === normalize(viewer.login)) && (movedAt ?? '') >= since,
    };
  }
  let open = await read();
  if (open.prs.some(undecided)) {
    await wait(MERGE_STATE_MS);
    open = await read().catch(() => open);
  }
  // One that GitHub is still undecided about stays as it was, so it does not leave the list and come back.
  const before = new Map(previous.map(pr => [pr.url, pr.mergeStateStatus]));
  const prs = open.prs.map(pr => undecided(pr) ? { ...pr, mergeStateStatus: before.get(pr.url) } : pr)
    .filter(pr => pr.waitsFor === 'review' || describePr(pr, config).pills.some(({ kind }) => YOUR_TURN.includes(kind)));
  return { prs, open };
}

const repoName = /^[\w.-]+\/[\w.-]+$/;
/** One name for a repository, which the settings files and GitHub may write differently. */
export const repoKey = normalize;
/** `whole` holds the repositories whose open pull requests are all here. */
export async function readGitHub(config: TrackerConfig, run: Gh = gh, previous: GitHubPr[] = []) {
  const repos = new Set(config.workspaces.flatMap(w => w.githubRepos ?? []).map(normalize).filter(s => repoName.test(s)));
  const orgs = new Set(config.workspaces.flatMap(w => w.githubOrgs ?? []).map(normalize).filter(s => /^[\w-]+$/.test(s)));
  let discover = false;
  for (const rule of config.prReviewerRules) {
    const literal = rule.repoPattern.replace(/^\^|\$$/g, '');
    if (repoName.test(literal)) repos.add(normalize(literal));
    else if (literal.trim()) discover = true;
  }
  const endpoints = [...orgs].map(org => 'orgs/' + org + '/repos');
  if (discover) endpoints.push('user/repos');
  let partial = false;
  /** Without the GitHub CLI there is nothing to read, which is no fault. */
  const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';
  await mapLimited(endpoints, 3, async path => {
    try {
      const names = await run(['api', path + '?per_page=100', '--paginate', '--jq', '.[].full_name']);
      for (const name of names.split(/\s+/)) {
        if (repoName.test(name) && (path !== 'user/repos' || ruleFor(name, config))) repos.add(normalize(name));
      }
    } catch (err) {
      if (!isMissing(err)) partial = true;
    }
  });
  if (partial) for (const pr of previous) repos.add(pr.repository);
  const whole = new Set<string>();
  const results = await mapLimited([...repos].sort(), 4, async repo => {
    try {
      const open = await fetchRepo(repo, run);
      whole.add(repoKey(repo));
      return open;
    } catch (err) {
      if (isMissing(err)) return [];
      partial = true;
      return previous.filter(pr => pr.repository === repo);
    }
  });
  const prs = results.flat();
  const isWhole = (repository: string) => whole.has(repoKey(repository));
  const open: OpenPulls = { by: 'cli', prs: prs.filter(({ repository }) => isWhole(repository)), wouldHave: ({ repository }) => isWhole(repository) };
  return { prs, partial, whole, open };
}

/** The workspace that names a repository or its organization in the settings file. */
export function repoOwner(workspaces: TrackerWorkspace[], repository: string) {
  const repo = normalize(repository);
  const exact = workspaces.find(w => w.githubRepos?.some(name => normalize(name) === repo));
  if (exact) return exact;
  const orgs = workspaces.filter(w => w.githubOrgs?.some(org => normalize(org) === repo.split('/')[0]));
  return orgs.length === 1 ? orgs[0] : undefined;
}

function matchingStreams(streams: SourceWorkstream[], repository: string) {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const name = slug(repository.split('/')[1] ?? repository);
  return streams.filter(s => slug(s.title) === name || (s.parent && slug(s.parent) === name));
}

/** Mutates only this refresh's copies. PR bodies, branches and raw reviews never enter the response. */
export function attachReviews(
  streams: SourceWorkstream[], prs: GitHubPr[], config: TrackerConfig,
  workspaceForRepo?: (repo: string) => string | null | undefined,
  /** Where the connected account's items go when nothing else places their repository. */
  workspaceForAccount?: (repo: string) => string | undefined,
) {
  const issues = new Map<string, { stream: SourceWorkstream; issue: SourceWorkstream['issues'][number] }[]>();
  for (const stream of streams) {
    for (const issue of stream.issues) {
      const key = issue.issueKey.toUpperCase();
      const bucket = issues.get(key) ?? [];
      bucket.push({ stream, issue });
      issues.set(key, bucket);
    }
  }
  const unmatched: { pr: TrackerPullRequest; owner?: TrackerWorkspace; waits: boolean }[] = [];
  /** By the repository's name in small letters, since the settings files and GitHub may write it differently. */
  const linked = new Map<string, Set<SourceWorkstream>>();
  for (const raw of prs) {
    const pr = describePr(raw, config);
    const owner = repoOwner(config.workspaces, pr.repository);
    const keys = new Set([raw.title, raw.headRefName, raw.body].join('\n').toUpperCase()
      .match(/(?<![A-Z0-9])[A-Z0-9]+-\d+(?![A-Z0-9])/g));
    let matched = false;
    for (const key of keys) {
      const candidates = issues.get(key) ?? [];
      const workspaceIds = new Set(candidates.map(c => c.stream.workspaceId));
      // A key found in several workspaces goes to the one that claims the repository, or that names it
      // in its patterns. Nothing else decides, so an unclaimed repository's PR stays unlinked.
      const id = owner?.id ?? (workspaceIds.size > 1 ? workspaceForRepo?.(pr.repository) ?? undefined : undefined);
      for (const { stream, issue } of candidates) {
        if ((id || workspaceIds.size > 1) && stream.workspaceId !== id) continue;
        issue.pullRequests.push(pr);
        matched = true;
        const peers = linked.get(normalize(pr.repository)) ?? new Set();
        peers.add(stream);
        linked.set(normalize(pr.repository), peers);
      }
    }
    if (!matched) unmatched.push({ pr, owner, waits: Boolean(raw.waitsFor) });
  }

  // Prefer a repository's actual issue links. Keep ambiguous PRs together at workspace level, except
  // those that wait on the person: their repository is a row of its own.
  const groups = new Map<string, SourceWorkstream>();
  for (const { pr, owner, waits } of unmatched) {
    const peers = [...(linked.get(normalize(pr.repository)) ?? [])];
    const candidates = peers.length ? peers : matchingStreams(streams, pr.repository);
    const ids = new Set(candidates.map(s => s.workspaceId));
    const inferred = ids.size === 1 ? candidates[0].workspaceId : undefined;
    const trackerOwners = config.workspaces.filter(w => w.trackerSources?.length);
    const fallback = waits ? workspaceForAccount?.(pr.repository)
      : trackerOwners.length === 1 ? trackerOwners[0].id : workspaceForRepo?.(pr.repository) ?? undefined;
    // No first-listed workspace takes a PR nothing places, since that context may not own the repository.
    const ws = owner ?? config.workspaces.find(w => w.id === (inferred ?? fallback));
    if (!ws) continue;
    const scoped = (candidates.length || waits ? candidates : streams).filter(s => s.workspaceId === ws.id);
    if (scoped.length === 1) {
      scoped[0].unmatchedPrs.push(pr);
    } else {
      const [only, second] = ws.trackerSources ?? [];
      // A tool that brought nothing may not even be connected.
      const source = only && !second && streams.some(s => s.tracker === only) ? only : 'github';
      const row = waits ? streamFor(ws, 'github', 'repository:' + normalize(pr.repository), pr.repository)
        : streamFor(ws, source, 'repositories', 'Repository reviews');
      const group = groups.get(row.id) ?? row;
      group.unmatchedPrs.push(pr);
      groups.set(row.id, group);
    }
  }
  streams.push(...groups.values());
}
