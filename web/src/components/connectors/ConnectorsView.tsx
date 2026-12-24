import { type ChangeEvent, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BRAND, OAUTH_COMPLETE_CHANNEL, OAUTH_COMPLETE_MESSAGE_TYPE } from '@dusk/shared';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileUp,
  GitBranch,
  Globe,
  Hand,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  Plug,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { SectionLabel } from '@/components/SectionLabel';
import { WhatsAppConnectPanel } from '@/components/whatsapp/WhatsAppConnectPanel';
import { ToneBadge, type Tone } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import {
  connectorsApi,
  type ConnectorPublicItem,
  type ConnectorsOverviewResponse,
  type McpImportPreviewResponse,
  type RemoteMcpServerItem,
  type T3McpReuseEntry,
  type WorkspaceRoute,
} from '@/lib/connectors-api';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { failureText } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import type { WorkspaceDefinition } from '@/lib/types';
import { cn } from '@/lib/utils';
import type { ConnectorSetupService, ConnectRequest } from '@dusk/shared';
import { ConnectPanel, type ConnectValues } from './ConnectPanel';
import { ToolLogo } from '../logos/Logo';
import { signsInAtOnce } from './tool-words';

export interface ConnectorsViewProps {
  workspaces: WorkspaceDefinition[];
  /** Workspaces of hidden contexts. They are not listed, but a route may still name them. */
  hiddenWorkspaceIds?: readonly string[];
  /** Optional preloaded state (primarily for deterministic testing or SSR hydration). */
  initialOverview?: ConnectorsOverviewResponse | null;
  onOpenHealth?: () => void;
}

/** How a connected account was connected, in words. */
export function connectedVia(authMode: ConnectorPublicItem['authMode'], id: string): string | null {
  switch (authMode) {
    case 'gh_cli':
      return 'through the GitHub CLI';
    case 'settings_file':
      return `with the key in ${id}.env`;
    case 'api_key':
      return 'with a key';
    case 'oauth_pkce':
    case 'remote_oauth':
      return 'with sign-in';
    default:
      return null;
  }
}

function statusMeta(status: ConnectorPublicItem['status']): { label: string; tone: Tone } {
  switch (status) {
    case 'connected':
      return { label: 'Connected', tone: 'ok' };
    case 'expired':
      return { label: 'Sign-in expired', tone: 'urgent' };
    case 'error':
      return { label: 'Probe error', tone: 'high' };
    case 'disabled':
      return { label: 'Disabled', tone: 'neutral' };
    default:
      return { label: 'Not connected', tone: 'neutral' };
  }
}

function formatWorkspaceSummary(
  routing: WorkspaceRoute,
  workspaces: WorkspaceDefinition[],
  hiddenWorkspaceIds: readonly string[]
): string {
  if (routing.mode === 'all' || routing.workspaceIds.length === 0) {
    return 'All workspaces';
  }
  const shown = routing.workspaceIds.filter((id) => !hiddenWorkspaceIds.includes(id));
  const labels = shown.map((id) => workspaces.find((ws) => ws.id === id)?.label ?? id);
  const hidden = routing.workspaceIds.length - shown.length;
  return [...labels, ...(hidden ? [`${hidden} hidden`] : [])].join(', ');
}

/**
 * The route once a workspace is picked or dropped. `everyId` has to name hidden workspaces too: "all"
 * reaches them, so picking every workspace in view is not enough to mean it.
 */
export function toggleRoute(routing: WorkspaceRoute, workspaceId: string, everyId: readonly string[]) {
  const picked = new Set(routing.mode === 'selected' ? routing.workspaceIds : []);
  if (!picked.delete(workspaceId)) picked.add(workspaceId);
  const all = picked.size === 0 || everyId.every((id) => picked.has(id));
  return { mode: all ? ('all' as const) : ('selected' as const), workspaceIds: all ? [] : [...picked] };
}

function WorkspaceRouteSelector({
  connectorKey,
  routing,
  workspaces,
  hiddenWorkspaceIds,
  busy,
  onChange,
}: {
  connectorKey: string;
  routing: WorkspaceRoute;
  workspaces: WorkspaceDefinition[];
  hiddenWorkspaceIds: readonly string[];
  busy: boolean;
  onChange: (next: { mode: 'all' | 'selected'; workspaceIds: string[] }) => void;
}) {
  const [open, setOpen] = useState(false);
  const summary = formatWorkspaceSummary(routing, workspaces, hiddenWorkspaceIds);

  if (workspaces.length === 0) {
    return <span className="text-[11.5px] text-[var(--ink-tertiary)]">{summary}</span>;
  }

  const everyId = [...workspaces.map((ws) => ws.id), ...hiddenWorkspaceIds];

  return (
    <div className="relative">
      <button
        type="button"
        disabled={busy}
        data-routing-trigger={connectorKey}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] outline-none transition-colors hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] disabled:opacity-50"
      >
        <span className="truncate max-w-[160px]">{summary}</span>
      </button>
      {open && (
        <div
          data-routing-popover={connectorKey}
          className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] p-2 text-[11.5px]"
        >
          <button
            type="button"
            disabled={busy}
            data-routing-all={connectorKey}
            onClick={() => {
              onChange({ mode: 'all', workspaceIds: [] });
              setOpen(false);
            }}
            className={cn(
              'cursor-pointer rounded-md px-2 py-0.5 font-medium outline-none focus-visible:outline-2 focus-visible:outline-[var(--brand)]',
              routing.mode === 'all'
                ? 'bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
            )}
          >
            All workspaces
          </button>
          {workspaces.map((ws) => {
            const active = routing.mode === 'selected' && routing.workspaceIds.includes(ws.id);
            return (
              <button
                key={ws.id}
                type="button"
                disabled={busy}
                aria-pressed={active}
                data-routing-ws={`${connectorKey}:${ws.id}`}
                onClick={() => onChange(toggleRoute(routing, ws.id, everyId))}
                className={cn(
                  'cursor-pointer rounded-md px-2 py-0.5 outline-none focus-visible:outline-2 focus-visible:outline-[var(--brand)]',
                  active
                    ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand-ink)]'
                    : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                )}
              >
                {ws.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ConnectorsView({
  workspaces,
  hiddenWorkspaceIds = [],
  initialOverview = null,
  onOpenHealth,
}: ConnectorsViewProps) {
  const [overview, setOverview] = useState<ConnectorsOverviewResponse | null>(initialOverview);
  const overviewRef = useRef(overview);
  overviewRef.current = overview;
  const [loading, setLoading] = useState(initialOverview === null);
  const [error, setError] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);

  // Tier C modals
  const [addRemoteOpen, setAddRemoteOpen] = useState(false);
  const [remoteName, setRemoteName] = useState('');
  const [remoteEndpoint, setRemoteEndpoint] = useState('');
  const [remoteTransport, setRemoteTransport] = useState<'http' | 'sse'>('http');
  const [remoteIssuer, setRemoteIssuer] = useState('');
  const [remoteAllowLocalhost, setRemoteAllowLocalhost] = useState(false);
  const [remoteWorkspaceMode, setRemoteWorkspaceMode] = useState<'all' | 'selected'>('all');
  const [remoteWorkspaceIds, setRemoteWorkspaceIds] = useState<string[]>([]);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [remoteSubmitting, setRemoteSubmitting] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [importPreview, setImportPreview] = useState<McpImportPreviewResponse | null>(null);
  const [selectedImportNames, setSelectedImportNames] = useState<Set<string>>(() => new Set());
  const [importConsentChecked, setImportConsentChecked] = useState(false);
  const [importAllowLocalhost, setImportAllowLocalhost] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  // Both Tier C dialogs are modal: focus stays inside while one is open, and Escape closes it.
  const addRemoteDialogRef = useRef<HTMLDivElement>(null);
  const importDialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(addRemoteOpen, addRemoteDialogRef);
  useFocusTrap(importOpen, importDialogRef);
  useEffect(() => {
    if (!addRemoteOpen && !importOpen) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (importOpen) setImportOpen(false);
      else setAddRemoteOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addRemoteOpen, importOpen]);

  const setBusy = useCallback((key: string, value: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (value) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const [setupServices, setSetupServices] = useState<Record<string, ConnectorSetupService>>({});
  const [connectOpen, setConnectOpen] = useState<string | null>(null);
  const [connectValues, setConnectValues] = useState<Record<string, ConnectValues>>({});
  const [connectError, setConnectError] = useState<Record<string, string>>({});

  /** The ways each tool can be connected here. */
  const loadSetup = useCallback(async () => {
    const { services } = await connectorsApi.getSetup();
    const byId = Object.fromEntries((services ?? []).map((s) => [s.id, s]));
    setSetupServices(byId);
    return byId;
  }, []);

  const refreshOverview = useCallback(async () => {
    try {
      setError(null);
      const data = await connectorsApi.getOverview();
      setOverview(data);
      void loadSetup().catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load connectors');
    } finally {
      setLoading(false);
    }
  }, [loadSetup]);

  useEffect(() => {
    if (initialOverview !== null) return;
    void refreshOverview();
  }, [initialOverview, refreshOverview]);
  useAgainWhenBack(error !== null, () => void refreshOverview());

  // The sign-in window is opened without an opener, so its callback page announces completion on a
  // same-origin BroadcastChannel. A window that kept its opener also posts a message, accepted only
  // from this origin. Each page sends one nonce, so hearing both reacts once.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const seen = new Set<string>();
    const complete = (data: unknown) => {
      const message = data as { type?: unknown; nonce?: unknown; connectorId?: unknown } | null;
      if (!message || message.type !== OAUTH_COMPLETE_MESSAGE_TYPE) return;
      if (typeof message.nonce === 'string') {
        if (seen.has(message.nonce)) return;
        seen.add(message.nonce);
      }
      const tool = overviewRef.current?.connectors.find((connector) => connector.id === message.connectorId);
      toast.success(tool ? `${tool.name} connected` : 'Connected');
      void refreshOverview();
    };
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      complete(event.data);
    };
    window.addEventListener?.('message', onMessage);
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(OAUTH_COMPLETE_CHANNEL) : null;
    if (channel) channel.onmessage = (event: MessageEvent) => complete(event.data);
    return () => {
      window.removeEventListener?.('message', onMessage);
      channel?.close();
    };
  }, [refreshOverview]);

  // A tool with no way in on this install is left out: its Connect could only make a stand-in.
  const offered = useMemo(() => {
    const known = Object.keys(setupServices).length > 0;
    return (overview?.connectors ?? []).filter((c) => !known || c.status !== 'disconnected' || c.oauthConfigured || setupServices[c.id]);
  }, [overview, setupServices]);
  const codeAndTrackers = useMemo(() => offered.filter((c) => c.category === 'code_and_trackers'), [offered]);
  const clientAndTeamComms = useMemo(() => offered.filter((c) => c.category === 'client_and_team_comms'), [offered]);

  const handleConnect = useCallback(
    async (connector: Pick<ConnectorPublicItem, 'id' | 'name'>) => {
      setBusy(connector.id, true);
      setOauthNotice(null);
      try {
        // The provider sends the browser back to this same origin, where the callback page can
        // reach this view. The server checks the address against its allowed origins.
        const started = await connectorsApi.startOAuth(connector.id, {
          redirectUri: `${window.location.origin}/api/connectors/${encodeURIComponent(connector.id)}/oauth/callback`,
        });
        if (started.demoMode) {
          await connectorsApi.completeCallbackJson(started.authorizationUrl);
          if (started.warning) setOauthNotice(started.warning);
          toast.success(`${connector.name} connected (local demo)`, {
            description: 'Stored encrypted in local AES-256-GCM vault.',
          });
          await refreshOverview();
        } else {
          if (typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(started.authorizationUrl, '_blank', 'noopener,noreferrer,width=600,height=720');
          }
          setOauthNotice(
            `Opened ${connector.name} OAuth PKCE authorization window. Complete sign-in there and return here.`
          );
        }
      } catch (err) {
        toast.error(`Could not start ${connector.name} sign-in`, {
          description: err instanceof Error ? err.message : 'OAuth error',
        });
      } finally {
        setBusy(connector.id, false);
      }
    },
    [refreshOverview, setBusy]
  );

  /** A tool that can be connected here opens its own row. Only the others, such as Gmail, use `handleConnect`. */
  const openConnect = useCallback(
    async (connector: Pick<ConnectorPublicItem, 'id' | 'name'>) => {
      const known = setupServices[connector.id] ? setupServices : await loadSetup().catch(failureText);
      if (typeof known === 'string') return void toast.error(`Could not open ${connector.name}`, { description: known });
      if (!known[connector.id]) return handleConnect(connector);
      setConnectOpen(connector.id);
      const row = globalThis.document?.querySelector<HTMLElement>(`[data-connector-row="${connector.id}"]`);
      row?.scrollIntoView({ block: 'center' });
      row?.focus({ preventScroll: true });
    },
    [handleConnect, loadSetup, setupServices]
  );

  const handleConnectWith = useCallback(
    async (connector: Pick<ConnectorPublicItem, 'id' | 'name'>, request: ConnectRequest) => {
      setBusy(connector.id, true);
      setConnectError(({ [connector.id]: _drop, ...rest }) => rest);
      try {
        const { service } = await connectorsApi.connect(connector.id, request);
        setSetupServices((prev) => ({ ...prev, [service.id]: service }));
        setConnectOpen(null);
        setConnectValues(({ [connector.id]: _done, ...rest }) => rest);
        toast.success(`${connector.name} connected`);
        await refreshOverview();
      } catch (err) {
        setConnectError((prev) => ({ ...prev, [connector.id]: err instanceof Error ? err.message : 'Could not connect.' }));
      } finally {
        setBusy(connector.id, false);
      }
    },
    [refreshOverview, setBusy]
  );

  const handleRevoke = useCallback(
    async (connector: ConnectorPublicItem) => {
      setBusy(connector.id, true);
      try {
        const { note } = await connectorsApi.revoke(connector.id);
        toast.success(`${connector.name} disconnected`, {
          description: note ?? 'Encrypted token wiped from local vault.',
        });
        await refreshOverview();
      } catch (err) {
        toast.error(`Failed to disconnect ${connector.name}`, {
          description: err instanceof Error ? err.message : 'Revoke error',
        });
      } finally {
        setBusy(connector.id, false);
      }
    },
    [refreshOverview, setBusy]
  );

  const handleProbe = useCallback(
    async (connector: ConnectorPublicItem) => {
      setBusy(`probe:${connector.id}`, true);
      try {
        const res = await connectorsApi.probe(connector.id);
        if (res.probe.ok) {
          toast.success(`${connector.name} healthy`, {
            description: res.probe.summary,
          });
        } else {
          toast.error(`${connector.name} probe issue`, {
            description: res.probe.summary,
          });
        }
        await refreshOverview();
      } catch (err) {
        toast.error(`${connector.name} probe failed`, {
          description: err instanceof Error ? err.message : 'Probe error',
        });
      } finally {
        setBusy(`probe:${connector.id}`, false);
      }
    },
    [refreshOverview, setBusy]
  );

  const handleRoutingChange = useCallback(
    async (connectorKey: string, next: { mode: 'all' | 'selected'; workspaceIds: string[] }) => {
      setBusy(`route:${connectorKey}`, true);
      try {
        await connectorsApi.updateRouting(connectorKey, next);
        toast.success('Workspace routing saved');
        await refreshOverview();
      } catch (err) {
        toast.error('Failed to update routing', {
          description: err instanceof Error ? err.message : 'Routing error',
        });
      } finally {
        setBusy(`route:${connectorKey}`, false);
      }
    },
    [refreshOverview, setBusy]
  );

  const handleToggleT3Server = useCallback(
    async (server: T3McpReuseEntry) => {
      setBusy(server.connectorKey, true);
      try {
        await connectorsApi.toggleT3Mcp(server.name, !server.enabled);
        toast.success(
          `${server.name} ${!server.enabled ? 'enabled from paired T3' : 'disabled'}`
        );
        await refreshOverview();
      } catch (err) {
        toast.error(`Could not toggle ${server.name}`, {
          description: err instanceof Error ? err.message : 'Toggle error',
        });
      } finally {
        setBusy(server.connectorKey, false);
      }
    },
    [refreshOverview, setBusy]
  );

  const handleAddRemoteMcp = async (e: FormEvent) => {
    e.preventDefault();
    setRemoteError(null);
    setRemoteSubmitting(true);
    try {
      await connectorsApi.addRemoteMcp({
        name: remoteName.trim(),
        endpoint: remoteEndpoint.trim(),
        transport: remoteTransport,
        allowLocalhostDev: remoteAllowLocalhost,
        workspaceMode: remoteWorkspaceMode,
        workspaceIds: remoteWorkspaceMode === 'selected' ? remoteWorkspaceIds : [],
        oauthIssuer: remoteIssuer.trim() || null,
      });
      toast.success('Remote MCP server registered', {
        description: 'Ready for clean OAuth sign-in.',
      });
      setRemoteName('');
      setRemoteEndpoint('');
      setRemoteIssuer('');
      setRemoteAllowLocalhost(false);
      setRemoteWorkspaceMode('all');
      setRemoteWorkspaceIds([]);
      setAddRemoteOpen(false);
      await refreshOverview();
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : 'Failed to register remote MCP');
    } finally {
      setRemoteSubmitting(false);
    }
  };

  const handleDeleteRemoteMcp = useCallback(
    async (server: RemoteMcpServerItem) => {
      setBusy(`remote:${server.id}`, true);
      try {
        await connectorsApi.deleteRemoteMcp(server.id);
        toast.success(`Removed ${server.name}`);
        await refreshOverview();
      } catch (err) {
        toast.error(`Could not remove ${server.name}`, {
          description: err instanceof Error ? err.message : 'Delete error',
        });
      } finally {
        setBusy(`remote:${server.id}`, false);
      }
    },
    [refreshOverview, setBusy]
  );

  const handleImportFilePicked = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    try {
      const text = await file.text();
      setImportJson(text);
      setImportPreview(null);
      setImportConsentChecked(false);
    } catch {
      setImportError('Could not read the selected JSON file.');
    }
  };

  const handlePreviewImport = async () => {
    setImportError(null);
    setImportBusy(true);
    try {
      const preview = await connectorsApi.previewMcpImport(importJson);
      setImportPreview(preview);
      setSelectedImportNames(new Set(preview.servers.map((s) => s.name)));
      setImportConsentChecked(false);
    } catch (err) {
      setImportPreview(null);
      setImportError(err instanceof Error ? err.message : 'Failed to preview MCP config');
    } finally {
      setImportBusy(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!importPreview) return;
    setImportError(null);
    const chosen = importPreview.servers.filter((s) => selectedImportNames.has(s.name));
    if (chosen.length === 0) {
      setImportError('Select at least one server to import.');
      return;
    }
    if (!importConsentChecked) {
      setImportError('Confirm the consent checkbox before importing.');
      return;
    }
    setImportBusy(true);
    try {
      const res = await connectorsApi.confirmMcpImport({
        consentConfirmed: true,
        allowLocalhostDev: importAllowLocalhost,
        servers: chosen.map((s) => ({
          name: s.name,
          transport: s.transport,
          endpoint: s.endpoint,
          redactedSecretsCount: s.redactedSecretsCount,
        })),
      });
      toast.success(
        `Imported ${res.imported.length} MCP server${res.imported.length === 1 ? '' : 's'}`,
        { description: 'Zero secrets copied. Sign in via OAuth or paired T3 reuse.' }
      );
      setImportOpen(false);
      setImportJson('');
      setImportPreview(null);
      setImportConsentChecked(false);
      setSelectedImportNames(new Set());
      await refreshOverview();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import MCP servers');
    } finally {
      setImportBusy(false);
    }
  };

  const renderTierBRow = (connector: ConnectorPublicItem) => {
    const status = statusMeta(connector.status);
    const isConnected = connector.status === 'connected';
    const isExpired = connector.status === 'expired';
    const rowBusy = busyIds.has(connector.id);
    const probeBusy = busyIds.has(`probe:${connector.id}`);
    const routeBusy = busyIds.has(`route:${connector.id}`);
    const setup = setupServices[connector.id];
    // A sign-in that ran out is one press away, so its panel needs no press of its own.
    const signInAtOnce = setup !== undefined && signsInAtOnce(setup);

    return (
      <div
        key={connector.id}
        data-connector-row={connector.id}
        tabIndex={-1}
        className="flex flex-col gap-3 px-4 py-3.5 sm:px-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="mt-0.5">
              <ToolLogo id={connector.id} name={connector.name} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13.5px] font-semibold text-[var(--ink)]">
                  {connector.name}
                </span>
                <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
                {/* Without an OAuth client ID the server links a local stand-in that reaches no provider. */}
                {connector.status !== 'disconnected' && connector.authMode === 'local_demo' && (
                  <ToneBadge tone="neutral" data-local-demo={connector.id}>
                    Local demo, not linked to {connector.name}
                  </ToneBadge>
                )}
                {connector.sendPolicy === 'confirm_before_send' ? (
                  <ToneBadge
                    tone="high"
                    icon={<Hand className="size-3" aria-hidden />}
                    data-send-policy-pill="confirm_before_send"
                  >
                    Confirm before send
                  </ToneBadge>
                ) : (
                  <ToneBadge
                    tone="ok"
                    icon={<Eye className="size-3" aria-hidden />}
                    data-send-policy-pill="read_only"
                  >
                    Read-only
                  </ToneBadge>
                )}
                {connector.probe.checkedAt && (
                  <span
                    data-probe-badge={connector.id}
                    className={cn(
                      'inline-flex items-center gap-1 font-mono text-[11px] tabular-nums',
                      connector.probe.ok ? 'text-[var(--ok-ink)]' : 'text-[var(--u-urgent-ink)]'
                    )}
                  >
                    <Activity className="size-3" aria-hidden />
                    {connector.probe.ok
                      ? connector.probe.latencyMs === null ? 'Live' : `Live · ${connector.probe.latencyMs}ms`
                      : 'Probe failed'}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                {connector.description}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {connector.scopeDetails.map((sd) => (
                  <span
                    key={sd.scope}
                    title={sd.label}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--hairline)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-tertiary)]"
                  >
                    <span>{sd.access}:</span>
                    <span className="text-[var(--ink-secondary)]">{sd.scope}</span>
                  </span>
                ))}
              </div>
              {connector.accountLabel && (isConnected || isExpired) && (
                <div className="mt-1.5 text-[11.5px] text-[var(--ink-tertiary)]">
                  {connector.authMode === 'settings_file' ? 'Connected' : 'Session:'}{' '}
                  {connector.authMode !== 'settings_file' && (
                    <span className="text-[var(--ink-secondary)]">{connector.accountLabel}</span>
                  )}
                  {connectedVia(connector.authMode, connector.id) && (
                    <span data-connected-via={connector.authMode}> {connectedVia(connector.authMode, connector.id)}</span>
                  )}
                </div>
              )}
              {connector.probe.error && (
                <p className="mt-1.5 text-[11.5px] text-[var(--u-urgent-ink)]">
                  {connector.probe.error}
                </p>
              )}
              {[setup?.intake?.state === 'reading' ? null : setup?.intake?.line, setup?.leftover].map((line) => line && (
                <p key={line} className="mt-1.5 text-[11.5px] text-[var(--ink-secondary)]">{line}</p>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <WorkspaceRouteSelector
              connectorKey={connector.id}
              routing={connector.routing}
              workspaces={workspaces}
              hiddenWorkspaceIds={hiddenWorkspaceIds}
              busy={routeBusy}
              onChange={(next) => void handleRoutingChange(connector.id, next)}
            />

            {(isConnected || isExpired) && (
              <Button
                type="button"
                size="compact"
                variant="tertiary"
                loading={probeBusy}
                data-probe-connector={connector.id}
                onClick={() => void handleProbe(connector)}
              >
                Test
              </Button>
            )}

            {isConnected ? (
              <Button
                type="button"
                size="compact"
                variant="secondary"
                leadingIcon={Unplug}
                loading={rowBusy}
                data-disconnect-connector={connector.id}
                onClick={() => void handleRevoke(connector)}
              >
                Disconnect
              </Button>
            ) : signInAtOnce ? null : (
              <Button
                type="button"
                size="compact"
                variant={isExpired ? 'destructive' : 'primary'}
                leadingIcon={KeyRound}
                loading={rowBusy}
                data-connect-connector={connector.id}
                aria-expanded={setupServices[connector.id] ? connectOpen === connector.id : undefined}
                onClick={() =>
                  setupServices[connector.id]
                    ? setConnectOpen(connectOpen === connector.id ? null : connector.id)
                    : void openConnect(connector)
                }
              >
                {connectOpen === connector.id ? 'Close' : isExpired ? 'Reconnect' : 'Connect'}
              </Button>
            )}
          </div>
        </div>
        {/* Below the row, so a phone gives it the whole width. */}
        {setup && (connectOpen === connector.id || signInAtOnce) && (
          <div className="sm:max-w-xl sm:pl-11">
            <ConnectPanel
              id={`connect-panel-${connector.id}`}
              service={setup}
              values={connectValues[connector.id] ?? {}}
              onValues={(next) => setConnectValues((prev) => ({ ...prev, [connector.id]: next }))}
              busy={rowBusy}
              error={connectError[connector.id] ?? null}
              onConnect={(request) => void handleConnectWith(connector, request)}
              onSignIn={() => void handleConnect(connector)}
              onSignedIn={() => {
                setConnectOpen((prev) => (prev === connector.id ? null : prev));
                void refreshOverview();
              }}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div data-connectors-view className="space-y-6">
      {/* Prominent Privacy Trust Banner */}
      <div
        data-connectors-privacy-banner
        className="rounded-2xl border border-[var(--ok-edge)] bg-[var(--ok-soft)] px-4 py-3.5 sm:px-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-[var(--ok-ink)]" aria-hidden />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold text-[var(--ok-ink)]">
                <span>Zero silent disk sweeps</span>
                <span aria-hidden>·</span>
                <span className="inline-flex items-center gap-1">
                  <Lock className="size-3" aria-hidden />
                  Encrypted local vault (AES-256-GCM)
                </span>
                <span aria-hidden>·</span>
                <span className="inline-flex items-center gap-1">
                  <Hand className="size-3" aria-hidden />
                  Confirm before send
                </span>
              </div>
              <p className="mt-1 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
                {BRAND.name} never scans ~/.config, ~/.aws, ~/.ssh, OS keychains, or browser profiles.
                Every connector is added explicitly by you with minimal read-only or draft-only scopes.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onOpenHealth && (
              <Button type="button" size="compact" variant="tertiary" onClick={onOpenHealth}>
                Health
              </Button>
            )}
            <Button
              type="button"
              size="compact"
              variant="secondary"
              leadingIcon={RefreshCw}
              loading={loading}
              data-connectors-refresh
              onClick={() => void refreshOverview()}
            >
              Refresh
            </Button>
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-4 py-3 text-[12.5px] text-[var(--u-urgent-ink)]"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            {error}
          </span>
          <Button type="button" size="compact" variant="secondary" onClick={() => void refreshOverview()}>
            Retry
          </Button>
        </div>
      )}

      {oauthNotice && (
        <div
          role="status"
          data-oauth-notice
          className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--u-high-edge)] bg-[var(--u-high-soft)] px-4 py-3 text-[12.5px] text-[var(--u-high-ink)]"
        >
          <span className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{oauthNotice}</span>
          </span>
          <button
            type="button"
            aria-label="Dismiss OAuth notice"
            onClick={() => setOauthNotice(null)}
            className="cursor-pointer rounded p-0.5 text-[var(--u-high-ink)] hover:bg-[var(--hover)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      )}

      {/* Deduplicated Expired-Token Recovery Alerts */}
      {overview && overview.healthAlerts.length > 0 && (
        <section className="space-y-2" aria-label="Connector sign-in recovery alerts">
          <SectionLabel tone="urgent" count={overview.healthAlerts.length}>
            Needs re-authentication
          </SectionLabel>
          <div className="divide-y divide-[var(--hairline)] rounded-2xl border border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)]">
            {overview.healthAlerts.map((alert) => (
              <div
                key={alert.fingerprint}
                data-connector-recovery-alert={alert.connectorId}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold text-[var(--u-urgent-ink)]">
                    {alert.title}
                  </div>
                  <p className="mt-0.5 text-[12px] text-[var(--ink-secondary)]">{alert.summary}</p>
                </div>
                <Button
                  type="button"
                  size="compact"
                  variant="primary"
                  leadingIcon={KeyRound}
                  loading={busyIds.has(alert.connectorId)}
                  onClick={() =>
                    void openConnect({ id: alert.connectorId, name: alert.connectorName })
                  }
                >
                  {alert.actionLabel}
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {loading && !overview ? (
        <div
          role="status"
          aria-busy="true"
          className="flex items-center gap-2 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] px-5 py-6 text-[13px] text-[var(--ink-secondary)]"
        >
          <Loader2 className="size-4 motion-safe:animate-spin text-[var(--brand-ink)]" aria-hidden />
          Loading connectors...
        </div>
      ) : (
        overview && (
          <>
            {/* Section 1: Tier A — Already in your T3 */}
            <section data-connectors-section="tier-a" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionLabel count={overview.t3Bridge.servers.length}>
                  Already in your T3
                </SectionLabel>
                <span className="text-[11.5px] text-[var(--ink-tertiary)]">
                  Tier A · Reuses paired T3 MCP servers without copying credentials
                </span>
              </div>
              <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
                {overview.t3Bridge.servers.length === 0 ? (
                  <div className="px-5 py-4 text-[12.5px] text-[var(--ink-secondary)]">
                    <div className="flex items-center gap-2 font-medium text-[var(--ink)]">
                      <Server className="size-4 text-[var(--ink-tertiary)]" aria-hidden />
                      No paired-T3 MCP servers detected yet
                    </div>
                    <p className="mt-1 text-[12px] text-[var(--ink-tertiary)]">
                      {BRAND.name} queries only the paired T3 bridge and never scans local dotfiles.
                      When your paired T3 registers MCP servers (Linear, Plane, GitHub MCP),
                      they appear here for 1-tap reuse.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--hairline)]">
                    {overview.t3Bridge.servers.map((server) => (
                      <div
                        key={server.connectorKey}
                        data-t3-mcp-row={server.name}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13.5px] font-semibold text-[var(--ink)]">
                              {server.name}
                            </span>
                            <ToneBadge tone={server.enabled ? 'ok' : 'neutral'}>
                              {server.enabled ? `Enabled in ${BRAND.name}` : 'Available in T3'}
                            </ToneBadge>
                            <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-tertiary)]">
                              {server.transport}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                            <span className="font-mono text-[11.5px] text-[var(--ink-tertiary)]">
                              {server.endpointSummary}
                            </span>
                            {server.capabilities.map((cap) => (
                              <span
                                key={cap}
                                className="rounded-md border border-[var(--hairline)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-secondary)]"
                              >
                                {cap}
                              </span>
                            ))}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <WorkspaceRouteSelector
                            connectorKey={server.connectorKey}
                            routing={server.routing}
                            workspaces={workspaces}
                            hiddenWorkspaceIds={hiddenWorkspaceIds}
                            busy={busyIds.has(`route:${server.connectorKey}`)}
                            onChange={(next) =>
                              void handleRoutingChange(server.connectorKey, next)
                            }
                          />
                          <Button
                            type="button"
                            size="compact"
                            variant={server.enabled ? 'secondary' : 'primary'}
                            aria-pressed={server.enabled}
                            loading={busyIds.has(server.connectorKey)}
                            data-t3-mcp-toggle={server.name}
                            onClick={() => void handleToggleT3Server(server)}
                          >
                            {server.enabled ? 'Disable' : 'Enable'}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Section 2A: Tier B — Code & Trackers */}
            <section data-connectors-section="code-trackers" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionLabel count={codeAndTrackers.length}>Code &amp; Trackers</SectionLabel>
                <span className="text-[11.5px] text-[var(--ink-tertiary)]">
                  Tier B · Scoped OAuth 2.0 PKCE · Read-only visibility
                </span>
              </div>
              <div className="divide-y divide-[var(--hairline)] rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
                {codeAndTrackers.map(renderTierBRow)}
              </div>
            </section>

            {/* Section 2B: Tier B — Client & Team Comms */}
            <section data-connectors-section="client-comms" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionLabel count={clientAndTeamComms.length}>
                  Client &amp; Team Comms
                </SectionLabel>
                <span className="text-[11.5px] text-[var(--ink-tertiary)]">
                  Tier B · Draft-only scopes · Zero unattended external sends
                </span>
              </div>
              <div className="divide-y divide-[var(--hairline)] rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
                {clientAndTeamComms.map(renderTierBRow)}
              </div>
            </section>

            {/* WhatsApp has no account to sign in to: on the Mac it is read from the desktop app. */}
            <WhatsAppConnectPanel />

            {/* Section 3: Tier C — Remote & Imported MCPs */}
            <section data-connectors-section="tier-c" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionLabel count={overview.remoteMcps.length}>
                  Remote &amp; Imported MCPs
                </SectionLabel>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    leadingIcon={Plus}
                    data-open-add-remote-mcp
                    onClick={() => {
                      setRemoteError(null);
                      setAddRemoteOpen(true);
                    }}
                  >
                    Add Remote MCP
                  </Button>
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    leadingIcon={FileUp}
                    data-open-import-mcp
                    onClick={() => {
                      setImportError(null);
                      setImportPreview(null);
                      setImportConsentChecked(false);
                      setImportOpen(true);
                    }}
                  >
                    Import MCP file
                  </Button>
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
                {overview.remoteMcps.length === 0 ? (
                  <div className="px-5 py-4 text-[12.5px] text-[var(--ink-secondary)]">
                    <div className="flex items-center gap-2 font-medium text-[var(--ink)]">
                      <Globe className="size-4 text-[var(--ink-tertiary)]" aria-hidden />
                      No remote or imported MCP servers yet
                    </div>
                    <p className="mt-1 text-[12px] text-[var(--ink-tertiary)]">
                      Register a remote HTTPS OAuth MCP server or explicitly import server names
                      from a JSON config (secrets, env vars, and headers are always stripped).
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--hairline)]">
                    {overview.remoteMcps.map((srv) => (
                      <div
                        key={srv.id}
                        data-remote-mcp-row={srv.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13.5px] font-semibold text-[var(--ink)]">
                              {srv.name}
                            </span>
                            <ToneBadge tone={srv.source === 'imported_mcp' ? 'brand' : 'neutral'}>
                              {srv.source === 'imported_mcp' ? 'Imported' : 'Remote OAuth'}
                            </ToneBadge>
                            <ToneBadge tone={srv.status === 'connected' ? 'ok' : 'high'}>
                              {srv.status === 'connected' ? 'Connected' : 'Needs OAuth sign-in'}
                            </ToneBadge>
                            <span className="rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-tertiary)]">
                              {srv.transport}
                            </span>
                            {srv.redactedSecretsCount > 0 && (
                              <ToneBadge tone="ok" numeric>
                                {srv.redactedSecretsCount} secret
                                {srv.redactedSecretsCount === 1 ? '' : 's'} stripped
                              </ToneBadge>
                            )}
                          </div>
                          <div className="mt-1 font-mono text-[11.5px] text-[var(--ink-tertiary)]">
                            {srv.endpoint}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <WorkspaceRouteSelector
                            connectorKey={`remote:${srv.id}`}
                            routing={srv.routing}
                            workspaces={workspaces}
                            hiddenWorkspaceIds={hiddenWorkspaceIds}
                            busy={busyIds.has(`route:remote:${srv.id}`)}
                            onChange={(next) =>
                              void handleRoutingChange(`remote:${srv.id}`, next)
                            }
                          />
                          <Button
                            type="button"
                            size="compact"
                            variant="ghost"
                            aria-label={`Remove ${srv.name}`}
                            loading={busyIds.has(`remote:${srv.id}`)}
                            data-delete-remote-mcp={srv.id}
                            onClick={() => void handleDeleteRemoteMcp(srv)}
                          >
                            <Trash2 className="size-3.5" aria-hidden />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </>
        )
      )}

      {/* Modal: Add Remote OAuth MCP */}
      {addRemoteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add Remote MCP server"
          data-add-remote-mcp-modal
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div
            ref={addRemoteDialogRef}
            tabIndex={-1}
            className="w-full max-w-lg rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] p-5 shadow-lg outline-none"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] pb-3">
              <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink)]">
                <Link2 className="size-4 text-[var(--brand-ink)]" aria-hidden />
                Add Remote OAuth MCP
              </h2>
              <button
                type="button"
                aria-label="Close Add Remote MCP dialog"
                onClick={() => setAddRemoteOpen(false)}
                className="cursor-pointer rounded-md p-1 text-[var(--ink-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>

            <form onSubmit={(e) => void handleAddRemoteMcp(e)} className="mt-4 space-y-3.5">
              <div>
                <label
                  htmlFor="remote-mcp-name"
                  className="block text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  Display name
                </label>
                <input
                  id="remote-mcp-name"
                  type="text"
                  required
                  value={remoteName}
                  onChange={(e) => setRemoteName(e.target.value)}
                  placeholder="e.g. Acme Linear MCP"
                  className="mt-1 w-full rounded-lg border border-[var(--field-border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--brand)]"
                />
              </div>

              <div>
                <label
                  htmlFor="remote-mcp-url"
                  className="block text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  HTTPS MCP Endpoint URL
                </label>
                <input
                  id="remote-mcp-url"
                  type="url"
                  required
                  value={remoteEndpoint}
                  onChange={(e) => setRemoteEndpoint(e.target.value)}
                  placeholder="https://mcp.example.com/v1"
                  className="mt-1 w-full rounded-lg border border-[var(--field-border)] bg-[var(--surface)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--brand)]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="remote-mcp-transport"
                    className="block text-[12px] font-medium text-[var(--ink-secondary)]"
                  >
                    Transport
                  </label>
                  <select
                    id="remote-mcp-transport"
                    value={remoteTransport}
                    onChange={(e) => setRemoteTransport(e.target.value as 'http' | 'sse')}
                    className="mt-1 w-full rounded-lg border border-[var(--field-border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--brand)]"
                  >
                    <option value="http">Streamable HTTP</option>
                    <option value="sse">SSE</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="remote-mcp-issuer"
                    className="block text-[12px] font-medium text-[var(--ink-secondary)]"
                  >
                    OAuth Issuer (optional)
                  </label>
                  <input
                    id="remote-mcp-issuer"
                    type="url"
                    value={remoteIssuer}
                    onChange={(e) => setRemoteIssuer(e.target.value)}
                    placeholder="https://auth.example.com"
                    className="mt-1 w-full rounded-lg border border-[var(--field-border)] bg-[var(--surface)] px-3 py-2 font-mono text-[12px] text-[var(--ink)] outline-none focus:border-[var(--brand)]"
                  />
                </div>
              </div>

              {workspaces.length > 0 && (
                <div>
                  <div className="text-[12px] font-medium text-[var(--ink-secondary)]">
                    Workspace scope
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRemoteWorkspaceMode('all');
                        setRemoteWorkspaceIds([]);
                      }}
                      className={cn(
                        'cursor-pointer rounded-md px-2.5 py-1 text-[11.5px]',
                        remoteWorkspaceMode === 'all'
                          ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand-ink)]'
                          : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                      )}
                    >
                      All workspaces
                    </button>
                    {workspaces.map((ws) => {
                      const active =
                        remoteWorkspaceMode === 'selected' && remoteWorkspaceIds.includes(ws.id);
                      return (
                        <button
                          key={ws.id}
                          type="button"
                          onClick={() => {
                            setRemoteWorkspaceMode('selected');
                            setRemoteWorkspaceIds((prev) =>
                              prev.includes(ws.id)
                                ? prev.filter((id) => id !== ws.id)
                                : [...prev, ws.id]
                            );
                          }}
                          className={cn(
                            'cursor-pointer rounded-md px-2.5 py-1 text-[11.5px]',
                            active
                              ? 'bg-[var(--brand-soft)] font-medium text-[var(--brand-ink)]'
                              : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
                          )}
                        >
                          {ws.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={remoteAllowLocalhost}
                  onChange={(e) => setRemoteAllowLocalhost(e.target.checked)}
                />
                Allow explicit localhost dev URL (private network IPs &amp; cloud metadata remain blocked)
              </label>

              {remoteError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-3 py-2 text-[12px] text-[var(--u-urgent-ink)]"
                >
                  {remoteError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  onClick={() => setAddRemoteOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="compact" variant="primary" loading={remoteSubmitting}>
                  Register server
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Explicit Opt-In Import MCP File */}
      {importOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Import MCP config file"
          data-import-mcp-modal
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div
            ref={importDialogRef}
            tabIndex={-1}
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-raised)] p-5 shadow-lg outline-none"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--hairline)] pb-3">
              <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink)]">
                <FileUp className="size-4 text-[var(--brand-ink)]" aria-hidden />
                Import MCP file (names &amp; endpoints only)
              </h2>
              <button
                type="button"
                aria-label="Close Import MCP dialog"
                onClick={() => setImportOpen(false)}
                className="cursor-pointer rounded-md p-1 text-[var(--ink-tertiary)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <p className="text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                Select or paste an MCP JSON file (Claude Desktop, Codex, or T3 format). {BRAND.name} reads
                only what you explicitly provide here — and strips every <code className="font-mono">env</code>,{' '}
                <code className="font-mono">headers</code>, <code className="font-mono">Authorization</code>, API
                key, and URL credential before saving.
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--hover)]">
                  <FileUp className="size-3.5" aria-hidden />
                  Choose JSON file
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={(e) => void handleImportFilePicked(e)}
                    className="sr-only"
                  />
                </label>
              </div>

              <div>
                <label
                  htmlFor="mcp-import-json"
                  className="block text-[12px] font-medium text-[var(--ink-secondary)]"
                >
                  MCP JSON content
                </label>
                <textarea
                  id="mcp-import-json"
                  rows={5}
                  value={importJson}
                  onChange={(e) => {
                    setImportJson(e.target.value);
                    setImportPreview(null);
                  }}
                  placeholder={'{\n  "mcpServers": {\n    "linear": { "url": "https://mcp.linear.app/sse" }\n  }\n}'}
                  className="mt-1 w-full rounded-lg border border-[var(--field-border)] bg-[var(--surface)] p-2.5 font-mono text-[12px] text-[var(--ink)] outline-none focus:border-[var(--brand)]"
                />
              </div>

              {!importPreview && (
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    onClick={() => setImportOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="compact"
                    variant="primary"
                    loading={importBusy}
                    disabled={!importJson.trim()}
                    data-import-preview-btn
                    onClick={() => void handlePreviewImport()}
                  >
                    Preview servers
                  </Button>
                </div>
              )}

              {importPreview && (
                <div data-import-preview-results className="space-y-3 border-t border-[var(--hairline)] pt-3">
                  <div
                    data-import-redacted-notice
                    className="flex items-start gap-2 rounded-xl border border-[var(--ok-edge)] bg-[var(--ok-soft)] px-3 py-2.5 text-[12px] text-[var(--ok-ink)]"
                  >
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <div>
                      <div className="font-semibold">
                        {importPreview.redactedSecretsCount > 0
                          ? `${importPreview.redactedSecretsCount} credential field${importPreview.redactedSecretsCount === 1 ? '' : 's'} stripped`
                          : 'Zero secrets copied'}
                      </div>
                      <p className="mt-0.5 text-[var(--ink-secondary)]">{importPreview.notice}</p>
                    </div>
                  </div>

                  <div className="divide-y divide-[var(--hairline)] rounded-xl border border-[var(--hairline)] bg-[var(--surface)]">
                    {importPreview.servers.map((srv) => {
                      const checked = selectedImportNames.has(srv.name);
                      return (
                        <label
                          key={srv.name}
                          data-import-server-item={srv.name}
                          className="flex cursor-pointer items-start gap-2.5 px-3 py-2.5 text-[12.5px]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setSelectedImportNames((prev) => {
                                const next = new Set(prev);
                                if (next.has(srv.name)) next.delete(srv.name);
                                else next.add(srv.name);
                                return next;
                              });
                            }}
                            className="mt-1"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-[var(--ink)]">{srv.name}</span>
                              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-tertiary)]">
                                {srv.transport}
                              </span>
                              {srv.redactedSecretsCount > 0 && (
                                <ToneBadge tone="ok" numeric>
                                  {srv.redactedSecretsCount} stripped
                                </ToneBadge>
                              )}
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[11.5px] text-[var(--ink-secondary)]">
                              {srv.endpoint}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--ink-tertiary)]">
                              {srv.authGuidance}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>

                  <label className="flex items-start gap-2 text-[12px] text-[var(--ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={importAllowLocalhost}
                      onChange={(e) => setImportAllowLocalhost(e.target.checked)}
                      className="mt-0.5"
                    />
                    Allow localhost dev endpoints if present in preview
                  </label>

                  <label className="flex items-start gap-2 text-[12px] font-medium text-[var(--ink)]">
                    <input
                      type="checkbox"
                      data-import-consent-checkbox
                      checked={importConsentChecked}
                      onChange={(e) => setImportConsentChecked(e.target.checked)}
                      className="mt-0.5"
                    />
                    I confirm {BRAND.name} should import only these server names and sanitized endpoints,
                    with zero copied secrets.
                  </label>

                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="compact"
                      variant="secondary"
                      onClick={() => setImportPreview(null)}
                    >
                      Back
                    </Button>
                    <Button
                      type="button"
                      size="compact"
                      variant="primary"
                      loading={importBusy}
                      disabled={!importConsentChecked || selectedImportNames.size === 0}
                      data-import-confirm-btn
                      onClick={() => void handleConfirmImport()}
                    >
                      Import selected ({selectedImportNames.size})
                    </Button>
                  </div>
                </div>
              )}

              {importError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-3 py-2 text-[12px] text-[var(--u-urgent-ink)]"
                >
                  {importError}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
