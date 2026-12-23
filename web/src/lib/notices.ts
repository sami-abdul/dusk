import text from '../../../NOTICES.md?raw';

export interface Notice {
  title: string;
  /** The name of its licence, when it has one. */
  licence?: string;
  /** What the entry says, as Markdown. */
  body: string;
  /** The words of a licence, line by line as their author wrote them. The file fences them in. */
  text?: string;
}

export interface NoticeGroup {
  title: string;
  notices: Notice[];
}

/** `NOTICES.md` as a list: its first words, then the entries (`###`) of each group (`##`). */
export function readNotices(markdown: string): { intro: string; groups: NoticeGroup[] } {
  const [first, ...groups] = markdown.split(/^## /m);
  const titleAndRest = (part: string): [string, string] => {
    const end = part.indexOf('\n');
    return [part.slice(0, end).trim(), part.slice(end).trim()];
  };
  return {
    intro: titleAndRest(first)[1],
    groups: groups.map((group) => ({
      title: titleAndRest(group)[0],
      notices: group.split(/^### /m).slice(1).map((entry) => {
        const [title, rest] = titleAndRest(entry);
        const [body, text] = rest.split(/^```(?:text)?(?:\n|$)/m);
        return { title, licence: /^- Licence: (.+?)(?:\. Copyright .*)?$/m.exec(body)?.[1], body: body.trim(), text: text?.trimEnd() };
      }),
    })),
  };
}

/** The work of others in this app. It is part of the page, so it needs no internet. */
export const NOTICES = readNotices(text);
