import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ToolRow } from '@/components/connectors/ToolRow';
import type { WhatsAppApi } from '@/lib/whatsapp-api';
import { keepStep, storedStep, useWhatsApp, type WhatsAppView } from './useWhatsApp';
import { onDuskMac, rowWords } from './whatsapp-words';
import { savePicks, WhatsAppPanel } from './WhatsAppConnectPanel';

export interface WhatsAppSetupRowProps {
  /** A replay of setup saves nothing: the button shows this text instead of the panel. */
  previewText?: string | null;
  /** Replaced in tests. */
  api?: WhatsAppApi;
  here?: boolean;
  initiallyOpen?: boolean;
  /** Another number opens the row, as when Search leads to it while it is on the page. */
  visit?: number;
  /** A state already known, such as in a render test. */
  initial?: WhatsAppView | null;
  /** Told whenever the row turns connected or not, and whether that was so when the list opened. */
  onConnectedChange?: (connected: boolean, atOpen: boolean) => void;
  /** Holds how to save picked chats while they are not saved, for setup to do when the person continues. */
  saver?: RefObject<Saver | null>;
}

/** Saves, and says whether that worked. */
export type Saver = () => Promise<boolean>;

/**
 * WhatsApp in the list of tools, in setup and in Settings. It has no sign-in: Connect asks for the
 * Mac's permission and then for the chats to read. Closing the row loses neither the step nor the
 * picks, and a page that was loaded again in the middle of the steps opens it by itself.
 */
export function WhatsAppSetupRow({
  previewText = null, api, here = onDuskMac(), initiallyOpen, visit, initial = null, onConnectedChange, saver,
}: WhatsAppSetupRowProps) {
  const [open, setOpen] = useState(() => initiallyOpen ?? (previewText === null && storedStep() !== null));
  const wa = useWhatsApp({ api, open: open && previewText === null, initial });
  const { status } = wa;
  // Picks left in Settings are none of a replay's.
  const unsaved = previewText === null && wa.unsaved;
  const words = rowWords(status, here, unsaved ? (wa.picks.allChats ? 'all' : wa.picks.chatIds.length) : null);
  const connected = words.state === 'connected';
  const panelId = 'onb-svc-panel-whatsapp';

  const row = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [visited, setVisited] = useState(visit);
  if (visit !== visited) {
    setVisited(visit);
    if (visit !== undefined) setOpen(true);
  }
  // Unknown until the first answer. Off the Mac there is nothing to connect, so setup does not offer it.
  const onMac = status !== null && status.state !== 'not_mac';
  // The first answer says where the row belongs. After that it stays there, whatever the person does. A page that was
  // loaded again in the middle of the steps goes on where it was.
  const atOpen = useRef(previewText !== null || storedStep() === null);
  useEffect(() => {
    onConnectedChange?.(connected && onMac, atOpen.current);
    if (onMac) atOpen.current = false;
  }, [connected, onMac, onConnectedChange]);
  useEffect(() => {
    if (!saver || !unsaved) return;
    saver.current = async () => {
      if (await savePicks(wa)) return true;
      // What went wrong stands in the panel.
      setOpen(true);
      return false;
    };
    return () => {
      saver.current = null;
    };
  });
  if (!onMac) return null;

  const close = () => {
    setOpen(false);
    keepStep(null);
  };
  const press = () => {
    if (open) return close();
    setOpen(true);
    // The row says what Dusk reads, so this press is the consent, and the panel starts with what comes next.
    if (previewText === null && !status.connected) void wa.connect();
  };
  // Escape closes the panel, and nothing behind it.
  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    button.current?.focus();
  };

  return (
    <ToolRow
      id="whatsapp"
      name="WhatsApp"
      state={words.state}
      status={connected ? 'connected' : 'disconnected'}
      pill={words.pill}
      rowRef={row}
      onKeyDown={onKeyDown}
      action={
        <button
          ref={button}
          type="button"
          className={connected && !open ? 'onb-link' : 'onb-btn'}
          data-size="xs"
          data-onb-connect="whatsapp"
          aria-label={open ? 'Close WhatsApp' : `${words.button}: WhatsApp`}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={press}
        >
          {open ? 'Close' : words.button}
        </button>
      }
      below={
        open &&
        (previewText ? (
          <p id={panelId} className="onb-status tool-error" data-tone="warn" role="alert">
            {previewText}
          </p>
        ) : (
          <div id={panelId} className="wa-in-row">
            <WhatsAppPanel
              wa={wa}
              here={here}
              onSaved={() => {
                close();
                // The pressed button is gone, so the row itself takes the keyboard.
                row.current?.focus({ preventScroll: true });
              }}
            />
          </div>
        ))
      }
    >
      <span className="onb-svc-sub">{words.line}</span>
    </ToolRow>
  );
}
