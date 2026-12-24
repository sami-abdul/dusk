import { OAUTH_COMPLETE_CHANNEL, OAUTH_COMPLETE_MESSAGE_TYPE } from '@dusk/shared';
import { act, Children, isValidElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectorsView } from '@/components/connectors';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { ConnectorsOverviewResponse } from '@/lib/connectors-api';
import { FluidProvider } from '@/lib/fluid-provider';
import { modalDialogOpen } from '@/lib/shortcut-guard';
import { settledConnectorIds } from '../useConnectorNudges';

const ORIGIN = 'http://127.0.0.1:8470';

// The real trap needs a document. This records which container each call guards, and whether it is on.
const focusTraps = vi.hoisted(() => [] as { open: boolean; ref: unknown }[]);
vi.mock('@/hooks/useFocusTrap', () => ({
  useFocusTrap: (open: boolean, ref: unknown) => {
    focusTraps.push({ open, ref });
  },
}));

const OVERVIEW: ConnectorsOverviewResponse = {
  privacy: {
    diskSweepEnabled: false,
    encryptedTokenStore: true,
    storageCipher: 'AES-256-GCM',
    confirmBeforeSendRequired: true,
    zeroUnattendedExternalSends: true,
  },
  t3Bridge: { available: false, servers: [] },
  connectors: [
    {
      id: 'linear',
      name: 'Linear',
      category: 'code_and_trackers',
      description: 'Assigned issues.',
      scopes: ['read'],
      scopeDetails: [{ scope: 'read', label: 'Read issues', access: 'read' }],
      sendPolicy: 'read_only',
      oauthConfigured: true,
      clientIdEnvVar: 'DUSK_OAUTH_LINEAR_CLIENT_ID',
      status: 'disconnected',
      accountLabel: null,
      grantedScopes: [],
      tokenExpiresAt: null,
      connectedAt: null,
      authMode: null,
      probe: { ok: null, checkedAt: null, latencyMs: null, error: null, label: 'Linear GraphQL viewer' },
      routing: { mode: 'all', workspaceIds: [], updatedAt: null },
      nudge: { mentionLabel: 'Linear', ctaLabel: 'Connect Linear', keywords: ['linear'], regexSources: ['\\blinear\\b'] },
    },
  ],
  remoteMcps: [],
  dismissedNudges: [],
  healthAlerts: [],
};

type Props = Record<string, unknown> & { children?: ReactNode; onClick?: () => void };

function findPropNode(key: string, value: unknown, node: ReactNode): Props | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    if (child.props[key] === value) return child.props;
    const hit = findPropNode(key, value, child.props.children);
    if (hit) return hit;
  }
  return undefined;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('Connectors OAuth sign-in window', () => {
  const http = vi.fn<typeof fetch>();
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  let root: Root | undefined;
  let view: ReactNode;
  const channels: BroadcastChannel[] = [];

  beforeEach(() => {
    listeners.clear();
    vi.stubGlobal('fetch', http);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      HTMLIFrameElement: class {},
      location: { origin: ORIGIN },
      addEventListener(type: string, fn: (event: unknown) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
      open: vi.fn(),
    });
    vi.spyOn(toast, 'success').mockReturnValue('ok');
    vi.spyOn(toast, 'error').mockReturnValue('err');
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    root = undefined;
    for (const channel of channels.splice(0)) channel.close();
    http.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount(initialOverview: ConnectorsOverviewResponse | null = OVERVIEW) {
    function Capture() {
      view = ConnectorsView({ workspaces: [], initialOverview });
      return null;
    }
    root = createRoot({
      nodeType: 1,
      tagName: 'DIV',
      ownerDocument: new EventTarget(),
      addEventListener() {},
    } as unknown as HTMLElement);
    await act(async () => root!.render(<Capture />));
  }

  const overviewCalls = () => http.mock.calls.filter(([url]) => url === '/api/connectors').length;

  it('asks the provider to send the browser back to this page origin', async () => {
    await mount();
    http.mockResolvedValueOnce(Response.json({ services: [{ id: 'linear', name: 'Linear', methods: ['api_key', 'oauth'], usedBy: [], intake: null }] }));
    await act(async () => {
      findPropNode('data-connect-connector', 'linear', view)?.onClick?.();
    });
    http.mockResolvedValueOnce(
      Response.json({
        ok: true,
        connectorId: 'linear',
        authorizationUrl: 'https://linear.app/oauth/authorize?state=s1',
        state: 's1',
        codeChallengeMethod: 'S256',
        redirectUri: `${ORIGIN}/api/connectors/linear/oauth/callback`,
        scopes: ['read'],
        expiresAt: '2026-12-20T11:00:00Z',
        oauthConfigured: true,
        demoMode: false,
        warning: null,
      })
    );
    // This install has its own client ID, so the row's panel has the button for it.
    await act(async () => (findPropNode('id', 'connect-panel-linear', view)?.onSignIn as () => void)());
    const [url, init] = http.mock.calls[1];
    expect(url).toBe('/api/connectors/linear/oauth/start');
    expect(JSON.parse(String(init?.body))).toEqual({
      redirectUri: `${ORIGIN}/api/connectors/linear/oauth/callback`,
    });
    // The window still opens without an opener; completion arrives on the channel instead.
    expect((window.open as ReturnType<typeof vi.fn>).mock.calls[0][2]).toContain('noopener');
  });

  it('refreshes once when the callback page announces completion on the BroadcastChannel', async () => {
    await mount();
    http.mockImplementation(async () => Response.json(OVERVIEW));
    const sender = new BroadcastChannel(OAUTH_COMPLETE_CHANNEL);
    channels.push(sender);
    const message = { type: OAUTH_COMPLETE_MESSAGE_TYPE, connectorId: 'linear', status: 'connected', nonce: 'n1' };
    await act(async () => {
      sender.postMessage(message);
      sender.postMessage(message);
      sender.postMessage({ ...message, type: 'something-else', nonce: 'n2' });
      await settle();
    });
    expect(overviewCalls()).toBe(1);
    expect(vi.mocked(toast.success).mock.calls).toEqual([['Linear connected']]);
  });

  it('leaves the open panel of one tool alone when another finishes its sign-in', async () => {
    const [linear] = OVERVIEW.connectors;
    const connectors = [{ ...linear, status: 'expired', authMode: 'remote_oauth' }, { ...linear, id: 'jira', name: 'Jira' }];
    const services = connectors.map(({ id, name, status, authMode }) => ({ id, name, status, authMode, methods: ['sign_in'], usedBy: [] }));
    http.mockImplementation(async (url) => Response.json(url === '/api/connectors/setup' ? { services } : { ...OVERVIEW, connectors }));
    await mount(null);
    await act(settle);
    const panel = (id: string) => findPropNode('id', `connect-panel-${id}`, view) as { onSignedIn(): void } | undefined;
    await act(async () => findPropNode('data-connect-connector', 'jira', view)?.onClick?.());
    // Linear's sign-in ran out, so its panel is there without a press.
    await act(async () => panel('linear')!.onSignedIn());
    expect(panel('jira')).toBeDefined();
    await act(async () => panel('jira')!.onSignedIn());
    expect(panel('jira')).toBeUndefined();
  });

  it('accepts an opener message only from its own origin', async () => {
    await mount();
    http.mockImplementation(async () => Response.json(OVERVIEW));
    const deliver = (event: unknown) => listeners.get('message')?.forEach((fn) => fn(event));
    const data = { type: OAUTH_COMPLETE_MESSAGE_TYPE, connectorId: 'linear', status: 'connected', nonce: 'n3' };
    await act(async () => {
      deliver({ origin: 'https://evil.example', data });
      await settle();
    });
    expect(overviewCalls()).toBe(0);
    await act(async () => {
      deliver({ origin: ORIGIN, data });
      await settle();
    });
    expect(overviewCalls()).toBe(1);
  });

  it('keeps focus inside each Tier C dialog while it is open, and lets it go on close', async () => {
    await mount();
    const press = (key: string) =>
      listeners.get('keydown')?.forEach((fn) => fn({ key, preventDefault() {}, stopPropagation() {} }));
    // The trap guards the dialog's panel, the element inside the modal backdrop.
    const panelRef = (attr: string) => {
      const backdrop = findPropNode(attr, true, view);
      const panel = Children.toArray(backdrop?.children).find((child) => isValidElement<Props>(child) && child.props.ref);
      return isValidElement<Props>(panel) ? panel.props.ref : undefined;
    };
    const trapped = (ref: unknown) => focusTraps.filter((call) => call.ref === ref).pop()?.open;

    await act(async () => {
      findPropNode('data-open-add-remote-mcp', true, view)?.onClick?.();
    });
    const addRemote = panelRef('data-add-remote-mcp-modal');
    expect(addRemote).toBeTruthy();
    expect(trapped(addRemote)).toBe(true);
    await act(async () => press('Escape'));
    expect(trapped(addRemote)).toBe(false);

    await act(async () => {
      findPropNode('data-open-import-mcp', true, view)?.onClick?.();
    });
    const importFile = panelRef('data-import-mcp-modal');
    expect(importFile).toBeTruthy();
    expect(importFile).not.toBe(addRemote);
    expect(trapped(importFile)).toBe(true);
    expect(trapped(addRemote)).toBe(false);
    await act(async () => press('Escape'));
    expect(trapped(importFile)).toBe(false);
  });

  it('closes the Tier C dialogs with Escape', async () => {
    await mount();
    const press = (key: string) =>
      listeners.get('keydown')?.forEach((fn) => fn({ key, preventDefault() {}, stopPropagation() {} }));
    const html = () => renderToStaticMarkup(<FluidProvider>{view}</FluidProvider>);

    await act(async () => {
      findPropNode('data-open-add-remote-mcp', true, view)?.onClick?.();
    });
    expect(html()).toContain('data-add-remote-mcp-modal');
    await act(async () => press('Enter'));
    expect(html()).toContain('data-add-remote-mcp-modal');
    await act(async () => press('Escape'));
    expect(html()).not.toContain('data-add-remote-mcp-modal');

    await act(async () => {
      findPropNode('data-open-import-mcp', true, view)?.onClick?.();
    });
    expect(html()).toContain('data-import-mcp-modal');
    await act(async () => press('Escape'));
    expect(html()).not.toContain('data-import-mcp-modal');
    expect(listeners.get('keydown')?.size ?? 0).toBe(0);
  });
});

describe('Connector suggestions', () => {
  it('treat a connector set up through the vault settings as settled', () => {
    const settled = settledConnectorIds(
      { connectors: [], t3Bridge: { available: false, servers: [] } },
      [{ id: 'vault-connector:missive' }, { id: 'connector:linear' }, { id: 'host:disk' }]
    );
    expect([...settled].sort()).toEqual(['linear', 'missive']);
  });
});

describe('Global shortcuts and modal dialogs', () => {
  it('see any open modal dialog, wherever it was rendered', () => {
    const doc = (hit: boolean) =>
      ({ querySelector: (selector: string) => (hit && selector === '[role="dialog"][aria-modal="true"]' ? {} : null) }) as unknown as Document;
    expect(modalDialogOpen(doc(true))).toBe(true);
    expect(modalDialogOpen(doc(false))).toBe(false);
    expect(modalDialogOpen(undefined)).toBe(false);
  });
});
