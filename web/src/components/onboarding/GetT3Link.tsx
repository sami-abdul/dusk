import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { T3_DOWNLOAD } from '@dusk/shared';

/** Opens the page to get T3 from, in a tab of its own. */
export function GetT3Link({ onAsk, button, children }: {
  onAsk?: () => void;
  /** Looks like the button of a row, not like a line of text. */
  button?: boolean;
  children: ReactNode;
}) {
  return (
    <a
      className={button ? 'onb-btn' : 'onb-link'}
      data-size={button ? 'xs' : undefined}
      href={T3_DOWNLOAD}
      target="_blank"
      rel="noopener noreferrer"
      data-onb-get
      onClick={onAsk}
    >
      {children} <ExternalLink className="size-3" aria-hidden="true" />
    </a>
  );
}
