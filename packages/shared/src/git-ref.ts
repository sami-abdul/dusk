/**
 * Whether a text can name a branch or a commit to start from. Git takes more than this. The rest is
 * refused, because the name goes to a command, where one that starts with a dash would be an option.
 */
export function isGitName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(name) && !/\.\.|\/\/|[/.]$|\.lock$/.test(name);
}
