import { useCallback, useEffect, useRef, useState } from 'react';
import type { WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { whatsappApi } from '@/lib/whatsapp-api';
import { ToolRow } from '@/components/connectors/ToolRow';
import { WhatsAppConnectPanel, type WhatsAppConnectPanelProps } from './WhatsAppConnectPanel';

export interface WhatsAppSetupRowProps {
  /** A replay of setup saves nothing: Connect shows this text instead of the panel. */
  previewText?: string | null;
  /** Replaced in tests. */
  api?: WhatsAppConnectPanelProps['api'];
  initiallyOpen?: boolean;
  /** Whether Dusk runs on a Mac, when already known. Replaced in tests. */
  initialOnMac?: boolean | null;
  /** Told whenever the row turns connected or not, and whether that was so before anything was done here. */
  onConnectedChange?: (connected: boolean, atOpen: boolean) => void;
}

/**
 * WhatsApp in the list of tools. It has no sign-in: Connect opens a panel that asks for the Mac's
 * permission and then for the chats to read. Once connected, Change opens it again.
 */
export function WhatsAppSetupRow({ previewText = null, api, initiallyOpen = false, initialOnMac = null, onConnectedChange }: WhatsAppSetupRowProps) {
  const [open, setOpen] = useState(initiallyOpen);
  const [saved, setSaved] = useState(false);
  // Unknown until the first status read: the row stays hidden until then, and if that read fails.
  const [onMac, setOnMac] = useState<boolean | null>(initialOnMac);
  // Once the panel has shown a status, it is newer than the row's first read.
  const panelSpoke = useRef(false);
  const panelId = 'onb-svc-panel-whatsapp';
  const client = api ?? whatsappApi;
  useEffect(() => {
    // Coming back to setup after connecting shows the row as connected. A failed read leaves it as is.
    let live = true;
    client.status().then(
      (status) => {
        if (!live) return;
        setOnMac(status.state !== 'not_mac');
        if (!panelSpoke.current) setSaved(hasChoice(status));
      },
      () => {}
    );
    return () => {
      live = false;
    };
  }, [client]);
  const onStatus = useCallback((status: WhatsAppStatusResponse) => {
    panelSpoke.current = true;
    setSaved(hasChoice(status));
  }, []);
  useEffect(() => {
    onConnectedChange?.(saved && onMac === true, !panelSpoke.current);
  }, [saved, onMac, onConnectedChange]);
  // Off the Mac there is nothing to connect, so setup does not offer it.
  if (onMac !== true) return null;
  return (
    <ToolRow
      id="whatsapp"
      name="WhatsApp"
      state={saved ? 'connected' : 'not_connected'}
      status={saved ? 'connected' : 'disconnected'}
      pill={saved ? { tone: 'ok', text: 'Connected' } : null}
      action={
        <button
          type="button"
          className={saved && !open ? 'onb-link' : 'onb-btn'}
          data-size="xs"
          data-onb-connect="whatsapp"
          aria-label={open ? 'Close WhatsApp' : `${saved ? 'Change' : 'Connect'}: WhatsApp`}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Close' : saved ? 'Change' : 'Connect'}
        </button>
      }
      below={
        open &&
        (previewText ? (
          <p id={panelId} className="onb-status tool-error" data-tone="warn" role="alert">
            {previewText}
          </p>
        ) : (
          <div id={panelId}>
            <WhatsAppConnectPanel
              api={api}
              onStatus={onStatus}
              onSaved={(status) => {
                // Saving closes the panel before it shows the saved status, so take it from here.
                onStatus(status);
                if (hasChoice(status)) setOpen(false);
              }}
            />
          </div>
        ))
      }
    >
      <span className="onb-svc-sub">
        {saved ? 'The chats you chose on this Mac' : 'Chats you choose on this Mac. Replies open in WhatsApp for you to send.'}
      </span>
    </ToolRow>
  );
}

/** Connected, readable now, and with at least one chat chosen. */
export function hasChoice(status: WhatsAppStatusResponse): boolean {
  return (
    status.connected &&
    status.state === 'ready' &&
    (status.selection.allChats || status.selection.chatIds.length > 0)
  );
}
