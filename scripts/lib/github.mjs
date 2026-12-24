import { spawnSync } from 'node:child_process';

const command = (args) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });

/**
 * Something GitHub is asked again and again, through its own command. As long as nothing changed, the
 * answer does not count against the calls an hour that everybody with this login shares. Throws
 * GitHub's words when it gives none.
 */
export function question(path, gh = command) {
  let [tag, last] = [''];
  return () => {
    const { status, stdout, stderr } = gh(['api', '-i', '-H', `If-None-Match: ${tag}`, path]);
    if (status === 0) {
      const [, head, body] = /^(.*?)\r?\n\r?\n(.*)$/s.exec(stdout);
      last = JSON.parse(body);
      tag = /^etag: *(.*?)\r?$/im.exec(head)?.[1] ?? '';
    } else if (!/HTTP 304/.test(stderr)) throw new Error((stderr ?? '').trim() || 'GitHub did not answer.');
    return last;
  };
}
