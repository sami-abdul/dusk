import type { AskChangedMark } from '@/components/decision/logic';
import { Banner, BannerTitle } from '@/components/ui/banner';

/** `files`: the files were attached for an earlier ask, and no text beside them says so. */
export type AskChange = AskChangedMark | 'files';

/** What is new since the words were written. An agent that has finished something asks nothing. */
export const whatChanged = (finished: boolean) => (finished ? 'The agent has finished something newer' : 'The ask changed');

const WORDS: Record<AskChange, (changed: string) => string> = {
  text: (changed) => `${changed}. Check your text before you send it.`,
  files: (changed) => `${changed}. Check your files before you send them.`,
  reply: (changed) => `${changed}, and your last reply may already have reached the agent. Check the thread before you send it.`,
  again: () => 'This may already have reached the agent. Check the thread before you send it again.',
};

/**
 * What stands in the reply box needs a look before it goes out. It says so until the person edits, sends or clears it.
 * `finished`: the box writes about something that an agent finished.
 */
export function AskChangedLine({ mark, finished = false }: { mark: AskChange; finished?: boolean }) {
  return (
    <Banner role="status" status="warning" size="compact" className="mb-2" data-ask-changed={mark}>
      <BannerTitle>{WORDS[mark](whatChanged(finished))}</BannerTitle>
    </Banner>
  );
}
