import { isPutAway } from '@dusk/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { lostConversation, whyClosed, type LostConversation, type PeopleDirectory, type PeopleTab } from '@/lib/comms-people';
import type { AskedAnswer } from './useWholePeople';

/** A conversation someone asked for by its ID. */
export interface Asked {
  itemId: string;
  /** The message to show in it. */
  messageId: string | null;
  nonce: number;
  tab?: PeopleTab;
  /** `link`: a card, a link or the search over everything. `panel`: a point about the open person. */
  from: 'link' | 'panel';
}

/** A card or a link asks for a conversation, next to all people. */
export interface CommsJump {
  commsId: string;
  nonce: number;
  /** The list to show it next to. With one it opens to be read, also when it is closed: after a reload, or from Recent activity. */
  tab?: PeopleTab;
}

/** What a point stands for can be over, and so can what the page showed before or an entry of Recent activity tells of. All are read where they were. */
const isReadClosed = ({ from, tab }: { from: Asked['from']; tab?: PeopleTab }) => from === 'panel' || tab !== undefined;

export interface AskedOptions {
  jumpRequest: CommsJump | null;
  onJumpHandled?: () => void;
  directory: PeopleDirectory;
  ask: (itemId: string) => Promise<AskedAnswer>;
  /** It can be opened now. */
  onFound: (asked: Asked) => void;
  /** A point about the open person leads nowhere. The conversation that is open stays. */
  onPointLost: () => void;
}

/**
 * Finds a conversation by its ID, on the page or else on the server. Each request works once, and
 * never opens another conversation in the place of one that is closed or gone.
 */
export function useAskedConversation({ jumpRequest, onJumpHandled, directory, ask, onFound, onPointLost }: AskedOptions): {
  /** Shown where the conversation would be. */
  lost: LostConversation | null;
  clear: () => void;
  askFor: (itemId: string, messageId: string | null) => void;
  tryAgain: () => void;
} {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [lost, setLost] = useState(() =>
    jumpRequest ? lostConversation(directory, jumpRequest.commsId, { closedToo: isReadClosed({ ...jumpRequest, from: 'link' }) }) : null
  );
  const nonce = useRef(0);
  const handled = useRef<number | null>(null);
  const waitsFor = useRef<Asked | null>(null);

  useEffect(() => {
    if (!jumpRequest || handled.current === jumpRequest.nonce) return;
    handled.current = jumpRequest.nonce;
    setAsked({ itemId: jumpRequest.commsId, messageId: null, nonce: (nonce.current += 1), tab: jumpRequest.tab, from: 'link' });
    onJumpHandled?.();
  }, [jumpRequest, onJumpHandled]);

  useEffect(() => {
    if (!asked) return;
    const finish = (result: LostConversation) => {
      waitsFor.current = null;
      setAsked(null);
      if (asked.from === 'panel') onPointLost();
      else setLost(result);
    };
    const closedToo = isReadClosed(asked);
    const here = lostConversation(directory, asked.itemId, { closedToo });
    if (!here) {
      waitsFor.current = null;
      setAsked(null);
      setLost(null);
      onFound(asked);
      return;
    }
    if (here.why !== 'asking') return finish(here);
    if (waitsFor.current === asked) return;
    waitsFor.current = asked;
    if (asked.from === 'link') setLost(here);
    void ask(asked.itemId).then((answer) => {
      if (waitsFor.current !== asked) return;
      if (answer === 'failed') return finish({ ...here, why: 'unread' });
      if (answer === 'gone') return finish({ ...here, why: 'gone' });
      const { item, person } = answer;
      const listed = person?.conversations.some(({ itemId }) => itemId === asked.itemId);
      // Listed and open: the directory has it with the next render, and this effect runs again
      if (!listed || (isPutAway(item) && !closedToo)) finish({ itemId: asked.itemId, person, why: whyClosed(item) });
    });
  }, [asked, directory, ask, onFound, onPointLost]);

  const askFor = useCallback((itemId: string, messageId: string | null) => {
    setAsked({ itemId, messageId, nonce: (nonce.current += 1), from: 'panel' });
  }, []);
  const clear = useCallback(() => {
    waitsFor.current = null;
    setAsked(null);
    setLost(null);
  }, []);
  const tryAgain = useCallback(() => {
    if (lost) setAsked({ itemId: lost.itemId, messageId: null, nonce: (nonce.current += 1), from: 'link' });
  }, [lost]);

  return { lost, clear, askFor, tryAgain };
}
