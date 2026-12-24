import type { AskChangedMark } from '@/components/decision/logic';
import { Banner, BannerTitle } from '@/components/ui/banner';

/** Text typed for an earlier ask is in the reply box. It says so until the person edits, sends or clears it. */
export function AskChangedLine({ mark }: { mark: AskChangedMark }) {
  return (
    <Banner role="status" status="warning" size="compact" className="mb-2" data-ask-changed={mark}>
      <BannerTitle>
        {mark === 'reply'
          ? 'The ask changed, and your last reply may already have reached the agent. Check the thread before you send it.'
          : 'The ask changed. Check your text before you send it.'}
      </BannerTitle>
    </Banner>
  );
}
