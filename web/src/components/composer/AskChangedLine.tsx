import type { AskChangedMark } from '@/components/decision/logic';
import { Banner, BannerTitle } from '@/components/ui/banner';

/** `files`: the files were attached for an earlier ask, and no text beside them says so. */
export type AskChange = AskChangedMark | 'files';

const WORDS: Record<AskChange, string> = {
  text: 'The ask changed. Check your text before you send it.',
  files: 'The ask changed. Check your files before you send them.',
  reply: 'The ask changed, and your last reply may already have reached the agent. Check the thread before you send it.',
  again: 'This may already have reached the agent. Check the thread before you send it again.',
};

/** What stands in the reply box needs a look before it goes out. It says so until the person edits, sends or clears it. */
export function AskChangedLine({ mark }: { mark: AskChange }) {
  return (
    <Banner role="status" status="warning" size="compact" className="mb-2" data-ask-changed={mark}>
      <BannerTitle>{WORDS[mark]}</BannerTitle>
    </Banner>
  );
}
