import type { AskChangedMark } from '@/components/decision/logic';
import { Banner, BannerTitle } from '@/components/ui/banner';

const WORDS: Record<AskChangedMark, string> = {
  text: 'The ask changed. Check your text before you send it.',
  reply: 'The ask changed, and your last reply may already have reached the agent. Check the thread before you send it.',
  again: 'This may already have reached the agent. Check the thread before you send it again.',
};

/** What stands in the reply box needs a look before it goes out. It says so until the person edits, sends or clears it. */
export function AskChangedLine({ mark }: { mark: AskChangedMark }) {
  return (
    <Banner role="status" status="warning" size="compact" className="mb-2" data-ask-changed={mark}>
      <BannerTitle>{WORDS[mark]}</BannerTitle>
    </Banner>
  );
}
