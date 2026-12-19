import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { useCardReply, type CardReplyState } from '@/components/composer/useCardReply';
import type { MessageQueueState } from '@/components/composer/useMessageQueue';
import { useDecisionDraft } from '@/components/decision/useDecisionDraft';
import { cardToast } from '../cardToast';
import { CHUNK_RELOAD_STORAGE_KEY, installChunkPreloadRecovery } from '../chunk-recovery';
import {
  clearAllScopedDrafts, fileKey, getStagedCardAttachments, hasUnsentComposerInput,
  remainingReminders, setStagedCardAttachments, updateStagedUpload, writeCardDraft,
} from '../draft-store';
import type { InboxCard } from '../types';

function installStorage() {
  const entries = new Map<string, string>();
  const sessionStorage = {
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
  vi.stubGlobal('window', { sessionStorage });
  return entries;
}

afterEach(() => {
  clearAllScopedDrafts();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('early boot recovery', () => {
  function boot() {
    vi.useFakeTimers();
    const html = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    const script = html.match(/<script>([^]*?ci:mounted[^]*?)<\/script>/)![1];
    const fallback = html.match(/<template id="boot-failure">([^]*?)<\/template>/)![1];
    const button = { onclick: () => {} };
    const root = { hasChildNodes: () => false, appendChild: vi.fn(), querySelector: () => button };
    const document = {
      getElementById: (key: string) => key === 'root' ? root : { content: { cloneNode: () => fallback } },
      removeEventListener: vi.fn(),
    };
    const events = new Map<string, (event: unknown) => void>();
    const reload = vi.fn();
    const window = {
      addEventListener: (key: string, fn: () => void) => events.set(key, fn),
      removeEventListener: (key: string) => events.delete(key),
      setTimeout, clearTimeout, location: { reload },
    };
    runInNewContext(script, { document, window });
    return { events, root, button, reload };
  }

  it.each(['entry', 'vendor', 'timeout'])('shows a working reload button on %s failure', (reason) => {
    const { events, root, button, reload } = boot();
    if (reason === 'timeout') vi.runAllTimers();
    else events.get('error')!({ target: reason === 'entry' ? { tagName: 'SCRIPT' } : { tagName: 'LINK', rel: 'modulepreload' } });
    expect(root.appendChild).toHaveBeenCalledWith(expect.stringContaining('role="status"'));
    expect(root.appendChild).toHaveBeenCalledWith(expect.stringContaining('data-chunk-reload'));
    button.onclick();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('disarms the timer and capture listener when React mounts', () => {
    const { events, root } = boot();
    events.get('ci:mounted')!({});
    expect(events.has('error')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(root.appendChild).not.toHaveBeenCalled();
  });
});

describe('unsent composer work', () => {
  it.each(['text', 'lane', 'files', 'upload', 'quota'])('blocks both auto-reload paths for another card with %s', (kind) => {
    const storage = installStorage();
    if (kind === 'text' || kind === 'quota') {
      if (kind === 'quota') vi.spyOn(window.sessionStorage, 'setItem').mockImplementation(() => { throw new Error('Full'); });
      writeCardDraft('ci.draft.other', JSON.stringify({ note: 'Keep this' }));
    } else {
      const file = new File(['example'], 'review.txt');
      setStagedCardAttachments('other', {
        askMessageId: 'ask', lane: kind === 'lane' ? 'max' : null, files: kind === 'lane' ? [] : [file],
        uploads: kind === 'upload' ? { [fileKey(file)]: { status: 'uploading' } } : {},
      });
    }
    const target = new EventTarget();
    const reload = vi.fn(() => true);
    const cleanup = installChunkPreloadRecovery(target, { reload });
    const event = new Event('vite:preloadError', { cancelable: true });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false); // Vite must still reject into React.
    expect(storage.has(CHUNK_RELOAD_STORAGE_KEY)).toBe(false);
    cleanup();

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const boundary = new ChunkErrorBoundary({ children: null, label: 'Health', onGuardedReload: reload });
    boundary.setState = vi.fn();
    boundary.componentDidCatch(new Error('Loading chunk failed'), { componentStack: '' });
    expect(reload).not.toHaveBeenCalled();
    expect(hasUnsentComposerInput()).toBe(true);
  });

  it('recovers the lane and reminders without paths, then blocks text until explicit removal', async () => {
    const storage = installStorage();
    const files = ['ready.txt', 'pending.csv', 'failed.md'].map((name) => new File(['sample'], name));
    setStagedCardAttachments('draft', {
      askMessageId: 'ask', lane: 'max', files, uploads: {
        [fileKey(files[0])]: { status: 'ready', path: 'private-path' },
        [fileKey(files[1])]: { status: 'uploading' },
        [fileKey(files[2])]: { status: 'error', message: 'private-detail' },
      },
    });
    writeCardDraft('ci.draft.draft', JSON.stringify({ askMessageId: 'ask', note: 'Review', rows: {}, reopened: [] }));
    const persisted = [...storage];
    expect(JSON.stringify(persisted)).not.toContain('private-');
    clearAllScopedDrafts();
    for (const [key, value] of persisted) storage.set(key, value);
    expect(hasUnsentComposerInput()).toBe(true);
    expect(getStagedCardAttachments('other', 'ask')).toBeNull();

    const card = {
      id: 'draft', threadId: 'thread', askMessageId: 'ask', kind: 'decision', status: 'open', items: [], metadata: {},
    } as unknown as InboxCard;
    const enqueue = vi.fn();
    let reply!: CardReplyState;
    function Composer() {
      const decision = useDecisionDraft(card);
      reply = useCardReply({ card, decision, onSnapshot: vi.fn(), queue: { enqueue } as unknown as MessageQueueState });
      return null;
    }
    vi.spyOn(cardToast, 'warning').mockReturnValue('warning');
    renderToStaticMarkup(<Composer />);
    expect(reply.files).toEqual([]);
    expect(reply.lane).toBe('max');
    expect(reply.note).toBe('Review');
    expect(reply.missingFiles.map((f) => [f.name, f.status])).toEqual([
      ['ready.txt', 'ready'], ['pending.csv', 'uploading'], ['failed.md', 'error'],
    ]);
    expect(remainingReminders(reply.missingFiles, [files[1]])).toEqual([reply.missingFiles[0], reply.missingFiles[2]]);
    expect(remainingReminders(reply.missingFiles, files)).toEqual([]);
    expect(await reply.submit()).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
    reply.dismissMissingFiles();
    renderToStaticMarkup(<Composer />);
    expect(await reply.submit()).toBe(true);
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ lane: 'max', text: 'Review' }));
    expect(getStagedCardAttachments('draft', 'new-ask')).toBeNull();
    expect(storage.has('ci.staged.draft')).toBe(false);
  });

  it('accepts upload completion across navigation but ignores a late upload from a replaced ask', () => {
    installStorage();
    const file = new File(['report'], 'report.txt');
    setStagedCardAttachments('one', { askMessageId: 'old', files: [file], uploads: {}, lane: 'max' });
    updateStagedUpload('one', 'old', file, { status: 'ready', path: 'example' });
    expect(getStagedCardAttachments('one', 'old')?.uploads[fileKey(file)].status).toBe('ready');
    setStagedCardAttachments('one', { askMessageId: 'new', files: [], uploads: {}, lane: 'min' });
    updateStagedUpload('one', 'old', file, { status: 'error', message: 'Lost connection' });
    expect(getStagedCardAttachments('one', 'new')).toMatchObject({ lane: 'min', uploads: {}, files: [] });
  });
});
