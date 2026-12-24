/** Reads the README as a person follows it: its sections, and the commands of each block in order. */
import fs from 'node:fs';

/** Every heading with the text under it, up to the next heading of any level. */
export function sections(markdown) {
  const out = [];
  let fence = false;
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) fence = !fence;
    const heading = fence ? null : /^(#{1,6})\s+(.*?)\s*$/.exec(line);
    if (heading) out.push({ level: heading[1].length, title: heading[2], text: '' });
    else if (out.length > 0) out.at(-1).text += `${line}\n`;
  }
  return out;
}

/** The shell blocks of a text, as they are written. */
export function blocks(text) {
  return [...text.matchAll(/^```(?:bash|sh|zsh|shell)\n([\s\S]*?)^```/gm)].map((match) => match[1].replace(/\n$/, ''));
}

/** A block's commands. A line that ends in `&&`, `|` or `\` goes on in the next one. */
export function commands(block) {
  const out = [];
  let open = '';
  for (const line of block.split('\n')) {
    const text = open ? `${open}\n${line}` : line;
    if (/(&&|\||\\)\s*$/.test(line)) {
      open = text;
      continue;
    }
    open = '';
    if (text.trim()) out.push(text);
  }
  if (open.trim()) out.push(open);
  return out;
}

export function readme(file) {
  const all = sections(fs.readFileSync(file, 'utf8'));
  return {
    all,
    /** The commands under one heading. It throws when the README no longer has that heading or any block there. */
    commandsOf(title) {
      const found = all.filter((section) => section.title === title);
      if (found.length !== 1) {
        throw new Error(`The README has ${found.length} sections named "${title}". Its sections: ${all.map((s) => s.title).join(', ')}.`);
      }
      const list = blocks(found[0].text).map(commands);
      if (list.length === 0) throw new Error(`The README's section "${title}" has no commands.`);
      return list;
    },
    /** A command that stands in the middle of a section's text. The first group of `pattern` is the command. */
    commandIn(title, pattern) {
      const command = pattern.exec(all.find((section) => section.title === title)?.text ?? '')?.[1];
      if (!command) throw new Error(`The section "${title}" no longer names that command.`);
      return command;
    },
    /** What those type who got a file, in place of the command that downloads. */
    unpackFile() {
      return this.commandIn('Install', /`(tar [^`]+)`/);
    },
  };
}
