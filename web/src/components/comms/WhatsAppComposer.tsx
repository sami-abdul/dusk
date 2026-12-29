import { whatsappReplyTarget } from '@dusk/shared/whatsapp';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { useFinger } from '@/hooks/useMediaQuery';
import { markReplyOpened, readReply, replyOpenedWith, writeReply } from '@/lib/comms-typed';
import { copyText } from '@/lib/copy-text';
import { isInsideT3 } from '@/lib/inside-t3';
import type { CommsItem } from '@/lib/types';
import { openWhatsAppReply } from '@/lib/whatsapp-reply';
import { ComposerField, ComposerFrame } from './ComposerFrame';
import { Button } from './controls';
import { useFieldMax } from './useFieldMax';

const flat = (text: string) => text.trim().replace(/\s+/g, ' ');

const ownIds = (item: Pick<CommsItem, 'messages'>): ReadonlySet<string> =>
  new Set((item.messages ?? []).filter((message) => message.isOperator).map(({ id }) => id));

/**
 * Whether the reply went out: a message of the operator with these words that was not there when the
 * reply was opened in WhatsApp. The same words from before say nothing.
 */
export function wentOut(item: Pick<CommsItem, 'messages'>, text: string, before: ReadonlySet<string> | null): boolean {
  const words = flat(text);
  if (!words || !before) return false;
  return (item.messages ?? []).some((message) => message.isOperator && !before.has(message.id) && flat(message.text) === words);
}

export interface WhatsAppComposerProps {
  item: CommsItem;
  to: string;
  menu?: ReactNode;
  onUnsaved: (unsaved: boolean) => void;
  /** Opens a `whatsapp:` link. Replaced in tests. */
  navigate?: (href: string) => void;
  /** Puts the reply on the clipboard. Replaced in tests. */
  copy?: (text: string) => Promise<void>;
}

const defaultNavigate = (href: string) => window.location.assign(href);
const defaultCopy = async (text: string) => {
  if (!(await copyText(text))) throw new Error('The browser did not copy it');
};

/** A reply to a WhatsApp chat on this Mac. WhatsApp opens with it, and the operator presses Send there. */
export function WhatsAppComposer({ item, to, menu, onUnsaved, navigate = defaultNavigate, copy = defaultCopy }: WhatsAppComposerProps) {
  const touch = useFinger();
  const [text, setTextState] = useState(() => readReply(item));
  const [openedWith, setOpenedWith] = useState(() => replyOpenedWith(item));
  const opened = openedWith !== null;
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(fieldRef, text, useFieldMax());
  const setText = (next: string) => {
    setTextState(next);
    setOpenedWith(null);
    writeReply(item, next);
  };
  const target = whatsappReplyTarget(item.conversationKey, '');

  // The text stays until it shows up in the conversation: only then it was really sent
  const arrived = wentOut(item, text, openedWith);
  useEffect(() => {
    if (!arrived) return;
    setTextState('');
    setOpenedWith(null);
    writeReply(item, '');
  }, [arrived, item]);

  const unsaved = text.trim().length > 0;
  useEffect(() => onUnsaved(unsaved), [unsaved, onUnsaved]);
  useEffect(() => () => onUnsaved(false), [onUnsaved]);

  if (!target) return null;
  const open = async () => {
    if (!text.trim()) return;
    const before = ownIds(item);
    const how = await openWhatsAppReply(item, text.trim(), navigate, copy);
    if (how !== 'prefilled' && how !== 'copied') return;
    markReplyOpened(item, before);
    setOpenedWith(before);
  };
  const pastes = target.kind === 'paste';
  /** It opens no other app, so the person opens WhatsApp themself. */
  const inT3 = isInsideT3();
  return (
    <ComposerFrame
      data-whatsapp-reply={target.kind}
      chip={{ tone: 'ok', icon: ExternalLink, label: inT3 ? 'Goes out in WhatsApp' : 'Opens WhatsApp' }}
      to={`To ${to}`}
      menu={menu}
      hint={
        opened
          ? 'Press Send in WhatsApp. Your text stays here until it shows up in this conversation.'
          : inT3
            ? 'Copies your reply. Open the chat in WhatsApp, paste it and press Send.'
          : pastes
            ? 'Copies your reply and opens WhatsApp. Paste it into the chat and press Send.'
            : 'Opens WhatsApp with your reply typed in. You press Send.'
      }
      right={
        <Button
          type="button"
          variant={opened ? 'secondary' : 'primary'}
          trailingIcon={inT3 ? Copy : ExternalLink}
          data-open-whatsapp
          disabled={!text.trim()}
          onClick={() => void open()}
        >
          {inT3 ? (opened ? 'Copy it again' : 'Copy the reply') : opened ? 'Open it again' : pastes ? 'Copy and open WhatsApp' : 'Open in WhatsApp'}
        </Button>
      }
    >
      <ComposerField
        ref={fieldRef}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          // A phone's keyboard has no Shift and Return, so there Return starts a new line.
          if (touch && !event.metaKey && !event.ctrlKey) return;
          event.preventDefault();
          void open();
        }}
        enterKeyHint={touch ? undefined : 'go'}
        aria-label={`Reply to ${to} in WhatsApp`}
        placeholder={`Write to ${to}`}
        rows={2}
      />
    </ComposerFrame>
  );
}
