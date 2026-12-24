import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { useCardReply, type CardReplyState } from '@/components/composer/useCardReply';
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
  vi.stubGlobal('window', { sessionStorage, localStorage: sessionStorage });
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
    const message = (id: string) => html.match(new RegExp(`<template id="${id}">([^]*?)</template>`))![1];
    const button = { onclick: () => {} };
    let shown = '';
    const words = {
      replaceChildren: (text: string) => { shown = text; },
      querySelector: () => (shown.includes('<button') ? button : null),
    };
    let marked = true;
    const root = { set innerHTML(next: string) { marked = next.includes('<div id="boot-words" role="status"></div>'); } };
    const document = {
      readyState: 'interactive',
      getElementById: (key: string) =>
        key === 'boot-words' ? (marked ? words : null) : key === 'root' ? root : { content: { cloneNode: () => message(key) } },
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
    return { html, window, events, shown: () => shown, button, reload, root };
  }

  it('has the mark and a place for its words before anything else has arrived', () => {
    const { html } = boot();
    expect(html).toMatch(/<div id="root">\s*<main id="boot">\s*%LOGO%\s*<div id="boot-words" role="status"><\/div>/);
  });

  it.each(['entry', 'vendor', 'looks', 'late entry', 'start'])('shows a working reload button on %s failure', (reason) => {
    const { window, events, shown, button, reload } = boot();
    if (reason === 'late entry') vi.runAllTimers();
    const target = { vendor: { tagName: 'LINK', rel: 'modulepreload' }, looks: { tagName: 'LINK', rel: 'stylesheet' }, start: window }[reason] ?? { tagName: 'SCRIPT' };
    events.get('error')!({ target });
    vi.runAllTimers();
    expect(shown()).toContain('could not load');
    button.onclick();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('says so in place of an empty page when the program had taken the mark away', () => {
    const { window, events, shown, button, reload, root } = boot();
    root.innerHTML = '';
    events.get('error')!({ target: window });
    expect(shown()).toContain('could not load');
    button.onclick();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('marks a stylesheet that got lost, for the program', () => {
    const { events } = boot();
    const looks = { tagName: 'LINK', rel: 'stylesheet', lost: false };
    events.get('error')!({ target: looks });
    expect(looks.lost).toBe(true);
  });

  it('says after eight seconds that it is still loading, not that it failed', () => {
    const { shown } = boot();
    vi.advanceTimersByTime(7_900);
    expect(shown()).toBe('');
    vi.advanceTimersByTime(200);
    expect(shown()).toContain('is still loading');
    expect(shown()).not.toMatch(/could not load|<button/);
  });

  it('offers to reload once the loading takes longer than usual, and says it is still loading', () => {
    const { shown, button, reload } = boot();
    vi.advanceTimersByTime(29_000);
    expect(shown()).not.toContain('<button');
    vi.advanceTimersByTime(1_000);
    expect(shown()).toMatch(/is still loading[^]*<button/);
    button.onclick();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('disarms the timer and capture listener when React mounts', () => {
    const { events, shown } = boot();
    events.get('ci:mounted')!({});
    expect(events.has('error')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(shown()).toBe('');
  });
});

describe('unsent composer work', () => {
  it('lets the page reload by itself while the browser keeps the text of another card', () => {
    installStorage();
    writeCardDraft('ci.draft.other', JSON.stringify({ note: 'Keep this' }));
    expect(hasUnsentComposerInput()).toBe(false);
  });

  it.each(['lane', 'files', 'upload', 'quota'])('blocks both auto-reload paths for another card with %s', (kind) => {
    const storage = installStorage();
    if (kind === 'quota') {
      vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('Full'); });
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

  it('recovers the lane and reminders without paths, then blocks text until explicit removal', () => {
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
    expect(getStagedCardAttachments('other')).toBeNull();

    const card = {
      id: 'draft', threadId: 'thread', askMessageId: 'ask', kind: 'decision', status: 'open', items: [], metadata: {},
    } as unknown as InboxCard;
    const send = vi.fn();
    let reply!: CardReplyState;
    function Composer() {
      const decision = useDecisionDraft(card);
      reply = useCardReply({ card, decision, send, lanes: true });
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
    expect(reply.submit()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    reply.dismissMissingFiles();
    renderToStaticMarkup(<Composer />);
    expect(reply.submit()).toBe(true);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ lane: 'max', text: 'Review' }));
    expect(getStagedCardAttachments('draft')).toBeNull();
    expect(storage.has('ci.staged.draft')).toBe(false);
  });

  it('takes an upload that ends while another card is open or the ask is a newer one, but none of a file that was taken out', () => {
    installStorage();
    const file = new File(['report'], 'report.txt');
    const upload = () => getStagedCardAttachments('one')?.uploads[fileKey(file)];
    setStagedCardAttachments('one', { askMessageId: 'old', files: [file], uploads: { [fileKey(file)]: { status: 'uploading' } }, lane: 'max' });
    updateStagedUpload('one', file, { status: 'ready', path: 'example' });
    expect(upload()?.status).toBe('ready');
    setStagedCardAttachments('one', { askMessageId: 'new', files: [], uploads: {}, lane: 'min' });
    updateStagedUpload('one', file, { status: 'error', message: 'Lost connection' });
    expect(getStagedCardAttachments('one')).toMatchObject({ lane: 'min', uploads: {}, files: [] });
  });
});
