import { whatsappReplyTarget } from '@dusk/shared/whatsapp';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { readReply, writeReply } from '@/lib/comms-typed';
import type { CommsItem } from '@/lib/types';
import { openWhatsAppReply } from '@/lib/whatsapp-reply';
import { COMPOSER_FIELD, ComposerFrame } from './ComposerFrame';
import { useFieldMax } from './useFieldMax';

const flat = (text: string) => text.trim().replace(/\s+/g, ' ');

/** Whether the operator's own message with these words stands in the conversation. */
export function wasWritten(item: Pick<CommsItem, 'messages'>, text: string): boolean {
  const words = flat(text);
  return Boolean(words) && (item.messages ?? []).slice(-12).some((message) => message.isOperator && flat(message.text) === words);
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
const defaultCopy = (text: string) => navigator.clipboard.writeText(text);

/** A reply to a WhatsApp chat on this Mac. WhatsApp opens with it, and the operator presses Send there. */
export function WhatsAppComposer({ item, to, menu, onUnsaved, navigate = defaultNavigate, copy = defaultCopy }: WhatsAppComposerProps) {
  const [text, setTextState] = useState(() => readReply(item));
  const [opened, setOpened] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(fieldRef, text, useFieldMax());
  const setText = (next: string) => {
    setTextState(next);
    setOpened(false);
    writeReply(item, next);
  };
  const target = whatsappReplyTarget(item.conversationKey, '');

  // The text stays until the same words stand in the conversation: only then it was really sent
  const arrived = wasWritten(item, text);
  useEffect(() => {
    if (!arrived) return;
    setTextState('');
    setOpened(false);
    writeReply(item, '');
  }, [arrived, item]);

  const unsaved = text.trim().length > 0;
  useEffect(() => onUnsaved(unsaved), [unsaved, onUnsaved]);
  useEffect(() => () => onUnsaved(false), [onUnsaved]);

  if (!target) return null;
  const open = async () => {
    if (!text.trim()) return;
    const how = await openWhatsAppReply(item, text.trim(), navigate, copy);
    setOpened(how === 'prefilled' || how === 'copied');
  };
  const pastes = target.kind === 'paste';
  return (
    <ComposerFrame
      data-whatsapp-reply={target.kind}
      chip={{ tone: 'ok', icon: ExternalLink, label: 'Opens WhatsApp' }}
      to={`To ${to}`}
      menu={menu}
      hint={
        opened
          ? 'Press Send in WhatsApp. Your text stays here until it shows up in this conversation.'
          : pastes
            ? 'WhatsApp cannot fill in a group reply, so this copies it and opens WhatsApp. Paste it into the chat and press Send.'
            : 'Opens WhatsApp with your reply typed in. You press Send.'
      }
      right={
        <Button
          type="button"
          size="compact"
          variant={opened ? 'secondary' : 'primary'}
          trailingIcon={ExternalLink}
          data-open-whatsapp
          disabled={!text.trim()}
          onClick={() => void open()}
        >
          {opened ? 'Open it again' : pastes ? 'Copy and open WhatsApp' : 'Open in WhatsApp'}
        </Button>
      }
    >
      <textarea
        ref={fieldRef}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void open();
        }}
        enterKeyHint="go"
        aria-label={`Reply to ${to} in WhatsApp`}
        placeholder={`Write to ${to}`}
        data-composer-field
        rows={2}
        className={`mt-2 ${COMPOSER_FIELD}`}
      />
    </ComposerFrame>
  );
}
