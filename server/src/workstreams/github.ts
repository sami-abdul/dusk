import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ReviewPill, TrackerPullRequest, TrackerWorkstream } from '../types.js';
import { mapLimited, streamFor, type TrackerConfig, type TrackerWorkspace } from './sources.js';

interface Reviewer { login?: string; name?: string | null; teamName?: string; slug?: string }
interface Review { author?: Reviewer | null; state: string }
interface Check { status?: string; state?: string; conclusion?: string }
export interface GitHubPr {
  repository: string;
  viewerLogin?: string;
  number: number;
  title: string;
  url: string;
  headRefName?: string;
  body?: string;
  isDraft?: boolean;
  reviewDecision?: string | null;
  mergeStateStatus?: string;
  reviewRequests?: Reviewer[];
  reviews?: Review[];
  statusCheckRollup?: Check[];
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

function aliases(user: Reviewer) {
  return [user.login, user.name, user.teamName, user.slug].filter((name): name is string => !!name?.trim());
}

export function describePr(pr: GitHubPr, config: ReviewConfig): TrackerPullRequest {
  const pills: ReviewPill[] = [];
  const add = (kind: ReviewPill['kind'], text: string) => pills.push({ kind, label: 'PR open · ' + text });
  const operators = config.operatorNames.map(normalize).filter(name => name && !['me', 'you', 'operator'].includes(name));
  if (pr.viewerLogin) operators.push(normalize(pr.viewerLogin));
  const requested = (pr.reviewRequests ?? []).filter(r => aliases(r).length);
  const reviewers = new Set(requested.flatMap(aliases));
  const opinions = new Map<string, string>();
  for (const review of pr.reviews ?? []) {
    if (!review.author || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;
    for (const name of aliases(review.author)) {
      reviewers.add(name);
      opinions.set(normalize(name), review.state);
    }
  }
  const decision = pr.reviewDecision;
  const changes = decision === 'CHANGES_REQUESTED' || (!decision && [...opinions.values()].includes('CHANGES_REQUESTED'));
  const approved = decision === 'APPROVED' || (!decision && !changes && [...opinions.values()].includes('APPROVED'));
  const checks = (pr.statusCheckRollup ?? []).map(check => (check.conclusion || check.state || check.status || '').toUpperCase());
  const failing = checks.some(c => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(c));
  const passing = checks.every(c => ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c));

  if (pr.isDraft) {
    pills.push({ kind: 'draft', label: 'PR draft' });
  } else {
    // An explicit re-request is current even if that reviewer approved an earlier revision.
    if (!requested.length && !changes && decision !== 'APPROVED') {
      const label = ruleFor(pr.repository, config)?.label.trim().replace(/\s+reviewer$/i, '');
      if (label && !['APPROVED', 'CHANGES_REQUESTED'].includes(opinions.get(normalize(label)) ?? '')) {
        requested.push({ name: label });
        reviewers.add(label);
      }
    }
    const isMe = (r: Reviewer) => !r.slug && aliases(r).some(name =>
      operators.includes(normalize(name)) || (!r.login && /^(me|you|operator)$/i.test(name)));
    if (requested.some(isMe)) add('review_by_you', 'Review by you');
    const others = requested.filter(r => !isMe(r)).map(r => r.name?.trim() || r.teamName || r.login || r.slug);
    if (others.length) add('blocked_on_reviewer', 'Code review blocked on ' + [...new Set(others)].join(', '));
    if (!requested.length && decision === 'REVIEW_REQUIRED') add('review_required', 'Review required');
    if (changes) add('changes_requested', 'Changes requested');
    if (failing) add('checks_failing', 'Checks failing');
    if (!pills.length && decision !== 'REVIEW_REQUIRED' && pr.mergeStateStatus === 'CLEAN' && passing) {
      add('ready_to_merge', 'Ready to merge');
    } else if (approved && !requested.length) {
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
  timeout: 30_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1' },
})).stdout;

const pullRequestsQuery = `
  query($owner: String!, $repo: String!, $endCursor: String) {
    viewer { login }
    repository(owner: $owner, name: $repo) {
      pullRequests(first: 50, states: [OPEN], after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          title url number headRefName body isDraft reviewDecision mergeStateStatus
          reviewRequests(first: 100) {
            nodes {
              requestedReviewer {
                ... on User { login name }
                ... on Team { teamName: name slug }
                ... on EnterpriseTeam { teamName: name slug }
                ... on Mannequin { login name }
                ... on Bot { login }
              }
            }
          }
          reviews: latestOpinionatedReviews(first: 100) { nodes { author { login ... on User { name } } state } }
          commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
        }
      }
    }
  }`;

interface PrNode extends Omit<GitHubPr, 'repository' | 'reviewRequests' | 'reviews'> {
  reviewRequests: { nodes: { requestedReviewer: Reviewer | null }[] };
  reviews: { nodes: Review[] };
  commits: { nodes: { commit: { statusCheckRollup?: Check | null } }[] };
}

async function fetchRepo(repository: string, run: Gh) {
  const [owner, repo] = repository.split('/');
  const output = await run(['api', 'graphql', '--paginate', '--slurp',
    '-f', 'query=' + pullRequestsQuery, '-f', 'owner=' + owner, '-f', 'repo=' + repo]);
  const pages = JSON.parse(output) as {
    data: { viewer?: { login: string }; repository: { pullRequests: { nodes: PrNode[] } } };
    errors?: unknown[];
  }[];
  return pages.flatMap(page => {
    if (page.errors?.length) throw new Error('GitHub query failed');
    return page.data.repository.pullRequests.nodes.map(({ reviewRequests, reviews, commits, ...pr }) => ({
      ...pr, repository, viewerLogin: page.data.viewer?.login,
      reviewRequests: reviewRequests.nodes.flatMap(n => n.requestedReviewer ?? []),
      reviews: reviews.nodes,
      statusCheckRollup: commits.nodes.flatMap(n => n.commit.statusCheckRollup ?? []),
    }));
  });
}

const repoName = /^[\w.-]+\/[\w.-]+$/;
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
  await mapLimited(endpoints, 3, async path => {
    try {
      const names = await run(['api', path + '?per_page=100', '--paginate', '--jq', '.[].full_name']);
      for (const name of names.split(/\s+/)) {
        if (repoName.test(name) && (path !== 'user/repos' || ruleFor(name, config))) repos.add(normalize(name));
      }
    } catch {
      partial = true;
    }
  });
  if (partial) for (const pr of previous) repos.add(pr.repository);
  const results = await mapLimited([...repos].sort(), 4, async repo => {
    try {
      return await fetchRepo(repo, run);
    } catch {
      partial = true;
      return previous.filter(pr => pr.repository === repo);
    }
  });
  return { prs: results.flat(), partial };
}

function repoOwner(workspaces: TrackerWorkspace[], repository: string) {
  const repo = normalize(repository);
  const exact = workspaces.find(w => w.githubRepos?.some(name => normalize(name) === repo));
  if (exact) return exact;
  const orgs = workspaces.filter(w => w.githubOrgs?.some(org => normalize(org) === repo.split('/')[0]));
  return orgs.length === 1 ? orgs[0] : undefined;
}

function matchingStreams(streams: TrackerWorkstream[], repository: string) {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const name = slug(repository.split('/')[1] ?? repository);
  return streams.filter(s => slug(s.title) === name || (s.parent && slug(s.parent) === name));
}

/** Mutates only this refresh's copies. PR bodies, branches and raw reviews never enter the response. */
export function attachReviews(
  streams: TrackerWorkstream[], prs: GitHubPr[], config: TrackerConfig,
  workspaceForRepo?: (repo: string) => string,
) {
  const issues = new Map<string, { stream: TrackerWorkstream; issue: TrackerWorkstream['issues'][number] }[]>();
  for (const stream of streams) {
    for (const issue of stream.issues) {
      const key = issue.issueKey.toUpperCase();
      const bucket = issues.get(key) ?? [];
      bucket.push({ stream, issue });
      issues.set(key, bucket);
    }
  }
  const unmatched: { pr: TrackerPullRequest; owner?: TrackerWorkspace }[] = [];
  const linked = new Map<string, Set<TrackerWorkstream>>();
  for (const raw of prs) {
    const pr = describePr(raw, config);
    const owner = repoOwner(config.workspaces, pr.repository);
    const keys = new Set([raw.title, raw.headRefName, raw.body].join('\n').toUpperCase()
      .match(/(?<![A-Z0-9])[A-Z0-9]+-\d+(?![A-Z0-9])/g));
    let matched = false;
    for (const key of keys) {
      const candidates = issues.get(key) ?? [];
      const workspaceIds = new Set(candidates.map(c => c.stream.workspaceId));
      const id = owner?.id ?? (workspaceIds.size > 1 ? workspaceForRepo?.(pr.repository) : undefined);
      for (const { stream, issue } of candidates) {
        if ((id || workspaceIds.size > 1) && stream.workspaceId !== id) continue;
        issue.pullRequests.push(pr);
        matched = true;
        const peers = linked.get(pr.repository) ?? new Set();
        peers.add(stream);
        linked.set(pr.repository, peers);
      }
    }
    if (!matched) unmatched.push({ pr, owner });
  }

  // Prefer a repository's actual issue links. Keep ambiguous PRs together at workspace level.
  const byWorkspace = new Map<string, TrackerWorkstream>();
  for (const { pr, owner } of unmatched) {
    const peers = [...(linked.get(pr.repository) ?? [])];
    const candidates = peers.length ? peers : matchingStreams(streams, pr.repository);
    const ids = new Set(candidates.map(s => s.workspaceId));
    const inferred = ids.size === 1 ? candidates[0].workspaceId : undefined;
    const trackerOwners = config.workspaces.filter(w => w.trackerSources?.length);
    const fallback = trackerOwners.length === 1 ? trackerOwners[0].id : workspaceForRepo?.(pr.repository);
    const ws = owner ?? config.workspaces.find(w => w.id === (inferred ?? fallback)) ?? trackerOwners[0];
    if (!ws) continue;
    const scoped = (candidates.length ? candidates : streams).filter(s => s.workspaceId === ws.id);
    if (scoped.length === 1) {
      scoped[0].unmatchedPrs.push(pr);
    } else {
      const source = ws.trackerSources?.length === 1 ? ws.trackerSources[0] : 'github';
      const group = byWorkspace.get(ws.id) ?? streamFor(ws, source, 'repositories', 'Repository reviews');
      group.unmatchedPrs.push(pr);
      byWorkspace.set(ws.id, group);
    }
  }
  streams.push(...byWorkspace.values());
}
