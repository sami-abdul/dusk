import { spawnSync } from 'node:child_process';

const command = (args) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });

/** Whether GitHub's words say that it takes no more calls from this login for now. */
export const usedUp = (words) => /rate limit|HTTP 429/i.test(words ?? '');

/** When GitHub takes calls again, as its refusal says. `gh api rate_limit` shows other numbers than the ones that count. */
function again(named) {
  if (named('retry-after')) return Date.now() + 1000 * named('retry-after');
  if (named('x-ratelimit-remaining') === '0' && named('x-ratelimit-reset')) return 1000 * named('x-ratelimit-reset');
  return Date.now() + 60_000; // As GitHub asks for when it names no time.
}

/**
 * Something GitHub is asked again and again, through its own command. As long as nothing changed, the
 * answer does not count against the calls an hour that everybody with this login shares. Throws
 * GitHub's words when it gives none. When those calls are used up, the error's `until` says from when
 * on GitHub takes them again.
 */
export function question(path, gh = command) {
  let [tag, last] = [''];
  return () => {
    const { status, stdout, stderr } = gh(['api', '-i', '-H', `If-None-Match: ${tag}`, path]);
    const [, head = '', body] = /^(.*?)\r?\n\r?\n(.*)$/s.exec(stdout ?? '') ?? [];
    const named = (name) => new RegExp(`^${name}: *(.*?)\\r?$`, 'im').exec(head)?.[1];
    if (status === 0) {
      last = JSON.parse(body);
      tag = named('etag') ?? '';
    } else if (!/HTTP 304/.test(stderr)) {
      const error = new Error((stderr ?? '').trim() || 'GitHub did not answer.');
      if (usedUp(error.message)) error.until = again(named);
      throw error;
    }
    return last;
  };
}
