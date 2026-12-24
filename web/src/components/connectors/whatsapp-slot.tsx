import { useCallback, useState } from 'react';
import { WhatsAppSetupRow, type WhatsAppSetupRowProps } from '../whatsapp/WhatsAppSetupRow';
import type { ToolPlace } from './useTools';

/** The tools listed after WhatsApp, as in SETUP_SERVICE_ORDER on the server. */
const WHATSAPP_GOES_BEFORE: ReadonlySet<string> = new Set(['missive', 'outlook-zoho']);

/**
 * The tool WhatsApp's row goes before, or null for the end of the list. It has a row of its own, so
 * it finds its place here: with the connected tools when it was connected before the list opened,
 * else after Slack among the tools that are not connected.
 */
export function whatsappPlace(places: ToolPlace[], connectedAtOpen: boolean): string | null {
  if (connectedAtOpen) return places[0]?.id ?? null;
  return places.find((p) => p.state === 'not_connected' && WHATSAPP_GOES_BEFORE.has(p.id))?.id ?? null;
}

/** WhatsApp's row for the list of tools, with its place there and whether it is connected. With another `visit` it is drawn anew. */
export function useWhatsAppSlot(places: ToolPlace[], props: Omit<WhatsAppSetupRowProps, 'onConnectedChange'> = {}, visit: number | null = null) {
  const [state, setState] = useState({ connected: false, atOpen: false });
  const onConnectedChange = useCallback(
    (connected: boolean, atOpen: boolean) => setState((prev) => ({ connected, atOpen: atOpen ? connected : prev.atOpen })),
    []
  );
  return {
    connected: state.connected,
    slot: { before: whatsappPlace(places, state.atOpen), node: <WhatsAppSetupRow key={visit} {...props} onConnectedChange={onConnectedChange} /> },
  };
}
