import { Check } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { whatsappApi } from '@/lib/whatsapp-api';
import { ServiceLogo } from '@/components/connectors/service-logos';
import { WhatsAppConnectPanel, type WhatsAppConnectPanelProps } from './WhatsAppConnectPanel';

export interface WhatsAppSetupRowProps {
  /** A replay of setup saves nothing: Connect shows this text instead of the panel. */
  previewText?: string | null;
  /** Replaced in tests. */
  api?: WhatsAppConnectPanelProps['api'];
  initiallyOpen?: boolean;
  /** Whether Dusk runs on a Mac, when already known. Replaced in tests. */
  initialOnMac?: boolean | null;
  /** Told whenever the row turns connected or not, so the step can count it. */
  onConnectedChange?: (connected: boolean) => void;
}

/**
 * WhatsApp in setup's tools list. It has no sign-in: Connect opens the same panel as Settings,
 * which asks for the Mac's permission and then for the chats to read.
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
    onConnectedChange?.(saved && onMac === true);
  }, [saved, onMac, onConnectedChange]);
  // Off the Mac there is nothing to connect, so setup does not offer it.
  if (onMac !== true) return null;
  return (
    <li className="onb-svc" data-onb-service="whatsapp" data-status={saved ? 'connected' : 'disconnected'}>
      <div className="onb-svc-row">
        <ServiceLogo id="whatsapp" name="WhatsApp" />
        <span className="onb-svc-text">
          <strong>WhatsApp</strong>
          <span className="onb-svc-sub">
            {saved ? 'Connected on this Mac' : 'Chats you choose on this Mac. Replies open in WhatsApp for you to send.'}
          </span>
        </span>
        {saved && !open ? (
          <span className="onb-pill" data-tone="ok">
            <Check aria-hidden="true" /> Connected
          </span>
        ) : (
          <button
            type="button"
            className="onb-btn"
            data-size="xs"
            data-onb-connect="whatsapp"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Close' : 'Connect'}
          </button>
        )}
      </div>
      {open &&
        (previewText ? (
          <p id={panelId} className="onb-status" data-tone="warn" role="alert">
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
        ))}
    </li>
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
