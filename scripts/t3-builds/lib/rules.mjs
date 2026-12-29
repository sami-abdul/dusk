/**
 * Which versions of T3 get a build, and what the lists of the release say after a run. Nothing here asks
 * GitHub or touches a file, so every rule can be tested.
 */

/** The first version of T3 whose app takes an interface of one's own. */
export const FIRST = '0.1.16';
/** This many of the newest nightlies have a build. */
export const NIGHTLIES = 20;
/** No more than this are under way when a look ends. The next one goes on, so a new version never waits behind all the others. */
export const PER_LOOK = 6;
/** So many are built at once. Each run stands in one of these lines, and GitHub lets one of a line go at a time. */
export const LINES = 4;
/** A version that went wrong this often waits until what we add changes, or until somebody asks for it. */
export const TRIES = 3;
/** From then on it is tried again after so long, since GitHub or npm can have been at fault. One where the entry has no place waits for a change. */
const REST_MS = 24 * 3_600_000;
/** The tries before that are this far apart, since a look comes with every push, and an outage lasts longer than a few of them. */
const GAP_MS = 1_800_000;
/** What the public directory takes in one listing. */
const LISTED = 32;
/** An archive that was replaced stays longer than this. */
const HOLD_MS = 3_600_000;

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-nightly\.(\d{8})\.(\d+))?$/;
export const isVersion = (text) => typeof text === 'string' && VERSION.test(text);
export const isNightly = (version) => version.includes('-');
/** What the files, and the entry in the directory, are called. It is fixed and no brand: programs that people have look for it, whatever the product is called one day. */
export const SLUG = 'dusk';
export const nameOf = (version, n) => `${SLUG}-for-t3-${version}-${n}.tar.gz`;
/** The version and the number in the name of an archive, or null for a file that is not from here. */
export function readName(name) {
  const [, t3, n] = new RegExp(`^${SLUG}-for-t3-(.+)-(\\d{1,6})\\.tar\\.gz$`).exec(name) ?? [];
  return isVersion(t3) ? { t3, n: Number(n) } : null;
}

/** The run of one version is called this at GitHub, and the look finds there what is under way. `t3-build.yml` writes the same. */
export function readRun(title) {
  const [, t3, n, line] = /^T3 (\S+), number (\d{1,6}), line ([1-9])$/.exec(title) ?? [];
  return isVersion(t3) ? { t3, n: Number(n), line: Number(line) } : null;
}

/** The names of the jobs that no machine ever took. GitHub calls such a job cancelled, and names neither a machine nor a step. One that was skipped looks the same and asked for none. */
export const noMachine = (jobs) => jobs.filter((one) => one.status === 'completed' && one.conclusion !== 'skipped' && !one.runner_name && !one.steps?.length).map((one) => one.name);

/** Whether the workflow made a file. Any other is a person's, and none of those is ever taken away. */
export const isOurs = ({ uploader }) => uploader?.login === 'github-actions[bot]';

/** Sorts the newest first. A stable version is newer than its own nightlies. */
export function newestFirst(a, b) {
  const [left, right] = [a, b].map((version) => VERSION.exec(version).slice(1).map((part) => (part === undefined ? Infinity : Number(part))));
  const at = left.findIndex((part, i) => part !== right[i]);
  return at < 0 ? 0 : right[at] > left[at] ? 1 : -1;
}

/** The versions and their commits, out of what `git ls-remote --tags` prints. A tag with words of its own names its commit in a second line. */
export function versionsIn(printed) {
  const found = new Map();
  for (const line of printed.split('\n')) {
    const [, commit, version] = /^([0-9a-f]{40})\s+refs\/tags\/v(.+?)(?:\^\{\})?$/.exec(line) ?? [];
    if (isVersion(version)) found.set(version, commit);
  }
  return found;
}

/** All versions that can have a build, the newest first. */
export const candidates = (versions) => [...versions].filter((version) => isNightly(version) || newestFirst(version, FIRST) <= 0).sort(newestFirst);

export const EMPTY = { format: 1, builds: [], unfit: [], tried: [] };
const isDate = (text) => typeof text === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(text) && !Number.isNaN(Date.parse(text));
const isText = (text) => typeof text === 'string' && text !== '';
const isHash = (text, length) => typeof text === 'string' && text.length === length && /^[0-9a-f]+$/.test(text);
const isCount = (number) => Number.isSafeInteger(number) && number > 0;
const isTry = ({ t3, parts, count, why, since, again }) => isVersion(t3) && isText(parts) && isCount(count) && isText(why) && why === plain(why) && isDate(since) && (again === undefined || isDate(again));
const isUnfit = ({ t3, why, since }) => isVersion(t3) && isText(why) && why === plain(why) && isDate(since);
/** Whether an entry has all its fields and the release holds exactly the archive that it names. */
const isBuild = (one, files) => isVersion(one.t3) && isCount(one.n) && isHash(one.commit, 40) && isHash(one.dusk, 40) && isText(one.parts) && isHash(one.sha256, 64) && isCount(one.bytes) && isDate(one.made)
  && one.file === nameOf(one.t3, one.n)
  && files.some(({ name, state, size = one.bytes, digest }) => name === one.file && state === 'uploaded' && size === one.bytes && (!digest || digest === `sha256:${one.sha256}`));

/**
 * What the list in the release says and is true. Everything else in it is as if it were not there, so a list that is
 * gone, broken or old costs new builds and nothing more: the next looks make what is missing.
 */
export function readList(text, files) {
  let list = null;
  try {
    list = JSON.parse(text);
  } catch {
    // It is no list then.
  }
  if (list?.format !== 1) return EMPTY;
  const those = (all, is) => (Array.isArray(all) ? all : []).filter((one) => one !== null && typeof one === 'object' && is(one));
  const builds = those(list.builds, (one) => isBuild(one, files));
  return {
    ...EMPTY,
    builds: builds.filter((one) => !builds.some((other) => other.t3 === one.t3 && other.n > one.n)),
    unfit: those(list.unfit, isUnfit), tried: those(list.tried, isTry),
  };
}

/** Whether a version that went wrong with what we add now waits: until its next try, or for good when it has none. */
const isResting = (list, version, parts, now) => list.tried.some((one) => one.t3 === version && one.parts === parts && (one.again ? Date.parse(one.again) > Date.parse(now) : one.count >= TRIES));

/**
 * What a look starts, the most urgent first: the two newest stable versions and the four newest nightlies,
 * then the others. `released` are the versions that T3 has published, the newest first. `asked` are those that
 * a person named: they are built in any case. `active` are the runs under way, and no version is built twice at
 * once. `files` are the names in the release: a number that one of them has is not given again.
 */
export function whatToBuild({ list, released, parts, now, asked = null, active = [], files = [] }) {
  const stable = released.filter((version) => !isNightly(version));
  const nightlies = released.filter(isNightly).slice(0, NIGHTLIES);
  const isFirst = new Set([...stable.slice(0, 2), ...nightlies.slice(0, 4)]);
  const isActive = (version) => active.some((one) => one.t3 === version);
  const wanted = asked?.filter((version) => !isActive(version)) ?? [...stable, ...nightlies].filter((version) => !isActive(version))
    .filter((version) => !list.builds.some((one) => one.t3 === version && one.parts === parts) && !isResting(list, version, parts, now))
    .sort((a, b) => isFirst.has(b) - isFirst.has(a) || newestFirst(a, b)).slice(0, Math.max(0, PER_LOOK - active.length));
  const numbers = (version) => [...list.builds, ...files.map(readName).filter(Boolean)].filter((one) => one.t3 === version).map((one) => one.n);
  const lines = Array.from({ length: LINES }, (_, i) => active.filter((one) => one.line === i + 1).length);
  const nextLine = () => {
    const line = lines.indexOf(Math.min(...lines));
    lines[line]++;
    return line + 1;
  };
  return {
    stay: nightlies,
    builds: wanted.map((t3) => ({ t3, n: 1 + Math.max(0, ...numbers(t3)), line: nextLine() })),
  };
}

/** One line of plain text. What a build or T3's window said is a stranger's text, and it goes into an issue. */
export function plain(text) {
  const line = (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').replace(/[^\w .,:;()'"/+-]/g, '').replace(/\b(?:[a-z][\w+.-]*:\/\/|www\.|(?:mailto|xmpp|tel):)\S+/gi, 'an address').replace(/\bGH-(?=\d)/gi, 'GH ').trim();
  return line.length > 200 ? `${line.slice(0, 197)}...` : line || 'It ended without a word.';
}

/** Whether a nightly is older than the newest ones that T3 has published. When nobody knows those, none is. */
const isBeyond = (version, stay) => isNightly(version) && stay.length > 0 && newestFirst(version, [...stay].sort(newestFirst).at(-1)) > 0;

/**
 * The lists after a run. `made` are the builds that passed everything, as `builds.json` names them, and `failed`
 * the versions that did not, with `why`, with `misfit` when the entry has no place there, and with `mac` when it was a Mac that said no.
 */
export function afterRun(list, { made, failed, stay, parts, now }) {
  const stays = (version) => !isBeyond(version, stay);
  const isNew = (one) => !list.builds.some((old) => old.t3 === one.t3 && old.n >= one.n);
  const added = made.filter((one) => stays(one.t3) && isNew(one));
  const builds = [...added, ...list.builds.filter((old) => stays(old.t3) && !added.some((one) => one.t3 === old.t3))].sort((a, b) => newestFirst(a.t3, b.t3));

  // One with a build that is still current lacks nothing: a person asked for another.
  const lacks = (version) => stays(version) && !builds.some((one) => one.t3 === version && one.parts === parts);
  const again = failed.filter((one) => lacks(one.t3)).map(({ t3, why, misfit, mac }) => {
    const before = list.tried.find((one) => one.t3 === t3 && one.parts === parts);
    const count = misfit ? TRIES : (before?.count ?? 0) + 1;
    return { t3, parts, count, why: plain(why), since: before?.since ?? now, ...(mac || before?.mac === true ? { mac: true } : {}), ...(misfit ? {} : { again: new Date(Date.parse(now) + (count < TRIES ? GAP_MS : REST_MS)).toISOString() }) };
  });
  const settled = new Set([...added, ...again].map((one) => one.t3));
  const tried = [...again, ...list.tried.filter((one) => stays(one.t3) && !settled.has(one.t3))].sort((a, b) => newestFirst(a.t3, b.t3));
  const unfit = tried.filter((one) => one.count >= TRIES && !builds.some((build) => build.t3 === one.t3)).map(({ t3, why, since }) => ({ t3, why, since }));
  return { format: 1, builds, unfit, tried };
}

/**
 * The archives of the release that may go: one whose version has a newer one in the list for over an hour, since
 * somebody can have read the list a moment ago, and a nightly beyond the newest. What an earlier list said does not matter.
 */
export function leftOver(assets, { builds }, stay, now) {
  const isReplaced = ({ t3, n }) => builds.some((one) => one.t3 === t3 && one.n > n && Date.parse(now) - Date.parse(one.made) > HOLD_MS);
  return assets.filter((one) => {
    const about = isOurs(one) && readName(one.name);
    return about && (isReplaced(about) || isBeyond(about.t3, stay));
  });
}

/** What the one issue says, or null when every version has its build. What a stranger's code said stands there as code, so GitHub makes nothing of it. How often each was tried stays out, so the text changes only with the facts. */
export function issueText(list) {
  const stuck = list.tried.filter((one) => one.count >= TRIES);
  if (!stuck.length) return null;
  const line = ({ t3, why, since }) => `- **${t3}**, since ${since.slice(0, 10)}${list.builds.some((one) => one.t3 === t3) ? ', the build before stays' : ', no build'}: \`${why}\``;
  return `The workflow \`t3 builds\` makes no build for these versions of T3 Code now:\n\n${stuck.map(line).join('\n')}\n\nIt tries them again when what we add to T3's interface changes and, unless the entry has no place there, once a day. Or on request:\n\n\`\`\`\ngh workflow run t3-builds.yml -f versions=${stuck[0].t3}\n\`\`\`\n\nThis page is written by the workflow, and it closes it when none is left.`;
}

/** The description for the public directory, by https://t3extensions.com/schema/frontend.json. */
export function listing(list, { words, repository, owner, addressOf }) {
  const listed = [...list.builds.filter((one) => !isNightly(one.t3)), ...list.builds.filter((one) => isNightly(one.t3))].slice(0, LISTED);
  const [first] = listed;
  if (!first) return null;
  const at = ({ file, sha256 }) => ({ url: addressOf(file), sha256 });
  return {
    $schema: 'https://t3extensions.com/schema/frontend.json',
    ...words,
    author: { name: owner, handle: `@${owner}`, url: `https://github.com/${owner}` },
    repo: repository,
    t3Versions: listed.map((one) => one.t3),
    install: { type: 'github-release', ...at(first), builds: Object.fromEntries(listed.map((one) => [one.t3, at(one)])) },
    updatedAt: listed.map((one) => one.made).sort().at(-1).slice(0, 10),
  };
}
