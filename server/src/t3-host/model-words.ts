/** `[1m]` for the room of a model, and the day that a version of it came out. */
const EXTRAS = /\[[^\]]*\]$|[-@]20\d{2}-?\d{2}-?\d{2}$/;
const IN_CAPITALS = new Set(['gpt', 'glm']);

/**
 * A model as a person says it: "Opus 5.6" for `claude-opus-5-6`, and "GPT-5.6 Mini" for `gpt-5.6-mini`. Null for a name that
 * says nothing of the model, such as `default`.
 */
export function modelWords(slug: string): string | null {
  let name = slug.split('/').at(-1)!.trim();
  while (EXTRAS.test(name)) name = name.replace(EXTRAS, '');
  if (!name || /^(?:default|auto)$/i.test(name)) return null;
  const isClaude = /^claude[- ]/i.test(name);
  // "5-6" is one version, and so is "5.6".
  const words = name.replace(/^claude[- ]/i, '').replace(/(?<=(?:^|[-_ ])\d+)-(?=\d+(?:$|[-_ ]))/g, '.').split(/[-_ ]+/).filter(Boolean)
    .map((word) => (IN_CAPITALS.has(word.toLowerCase()) ? word.toUpperCase() : /^o\d/.test(word) ? word : word[0].toUpperCase() + word.slice(1)));
  // Older ones were called `claude-3-5-sonnet`.
  if (isClaude && /^\d/.test(words[0]) && words.length > 1) words.push(words.shift()!);
  if (words[0] === 'GPT' && /^\d/.test(words[1] ?? '')) words.unshift(words.splice(0, 2).join('-'));
  return words.join(' ').slice(0, 60);
}
