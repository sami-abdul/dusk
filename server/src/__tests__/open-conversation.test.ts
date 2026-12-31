import * as dispatch from '../actions/t3-dispatch.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { restoreTimelineLinks } from '../collectors/t3-sign-in-links.js';
import { loadConfig } from '../config.js';
import { KeptConversations } from '../kept-conversations.js';
import { at, cleanUp, later, listed, ownHistory, said } from './fixtures/linked-machine.js';
import { here } from './fixtures/this-computer.js';

afterEach(cleanUp);

describe('An open conversation', () => {
  it('is read again once its agent said something', async () => {
    const { writes, read, newly } = await here();
    expect(await read()).toEqual(['I read the pages.', 1]);
    expect(await read()).toEqual(['I read the pages.', 0]);
    writes('pages', 'I found three mistakes.');
    expect(await newly()).toBe('I found three mistakes.');
    expect(await read()).toEqual(['I found three mistakes.', 0]);
  });

  it('is not read again for another thread, or for a step its agent took', async () => {
    const { t3, writes, read, newly } = await here();
    await read();
    await read('form');
    t3.live('pages', 'turn-item.updated', { type: 'command_execution', status: 'completed' });
    t3.live('pages', 'node.updated', { status: 'completed' });
    t3.send(t3.updated({ ...t3.rows.get('pages')!, updatedAt: at(3), itemCount: 5 }));
    // Once the last thing T3 said is through, so is all before it.
    writes('form', 'I filled in the form.');
    expect(await newly('form')).toBe('I filled in the form.');
    expect(await read()).toEqual(['I read the pages.', 0]);
  });

  it('is read again when its agent got a message, T3 renames it, or a newer T3 says something not known here', async () => {
    const { t3, read, newly } = await here();
    await read();
    for (const news of [
      () => t3.live('pages', 'turn-item.updated', { type: 'user_message', status: 'completed' }),
      () => t3.send(t3.updated({ ...t3.rows.get('pages')!, title: 'Pages' })),
      () => t3.live('pages', 'message.removed', { id: 'pages-1' }),
      () => t3.live('pages', { name: 'message.removed' } as never, { id: 'pages-1' }),
      () => t3.send({ kind: 'thread.rolled-back', id: 'pages' }),
      () => t3.send({ kind: ['thread.updated'] }),
    ]) {
      news();
      await newly();
      expect((await read())[1]).toBe(0);
    }
  });

  it('is read once for two pages that ask at the same moment, and again for another part of it', async () => {
    const { history, d, read } = await here();
    const before = history.starts();
    await Promise.all([read(), read()]);
    expect(history.starts() - before).toBe(1);
    expect((await d.call('GET', '/threads/pages/messages?limit=1')).body.messages).toHaveLength(1);
    expect(history.starts() - before).toBe(2);
  });

  it('is read anew for a page that asks again while a read hangs', async () => {
    const kept = new KeptConversations<{ text: string }, 'failed'>(() => ({ files: null, news: 'the same' }));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    void kept.get('pages', '16', () => new Promise(() => undefined));
    const read = vi.fn(async () => ({ text: 'I read the pages.' }));
    clock.mockReturnValue(5_000);
    void kept.get('pages', '16', read);
    expect(read).not.toHaveBeenCalled();
    clock.mockReturnValue(15_000);
    expect(await kept.get('pages', '16', read)).toEqual({ text: 'I read the pages.' });
    clock.mockReturnValue(40_000);
    await kept.get('pages', '16', read);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('is read each time while the link is away, and once it is back', async () => {
    const { leaves, returns, writes, read, quiet } = await here();
    await read();
    await leaves();
    writes('pages', 'I went on alone.', { silent: true });
    expect(await read()).toEqual(['I went on alone.', 1]);
    expect((await read())[1]).toBe(1);
    await returns();
    expect((await read())[1]).toBe(1);
    await quiet();
  });

  it('is read each time while T3 does not tell what its agent does, and once it does', async () => {
    const { t3, writes, read, newly, quiet } = await here();
    await read();
    // Until news of the thread has Dusk ask again and T3 answers.
    t3.ends('pages');
    await later();
    t3.state.slowToTell = true;
    for (const words of ['I said this to nobody.', 'Nor did anybody hear this.']) {
      writes('pages', words, { silent: true });
      expect(await read()).toEqual([words, 1]);
      expect((await read())[1]).toBe(1);
      t3.send(t3.updated(t3.rows.get('pages')!));
      await later();
    }
    t3.live('pages', 'turn-item.updated', { type: 'user_message', status: 'completed' });
    await newly();
    await quiet();
  });

  it('is read each time while T3 writes and says nothing, and once it speaks again', async () => {
    const { history, writes, read, quiet } = await here();
    await read();
    writes('pages', 'Nobody heard this.', { silent: true });
    history.stores(5000);
    expect(await read()).toEqual(['Nobody heard this.', 1]);
    expect((await read())[1]).toBe(1);
    history.stores();
    writes('form', 'I filled in the form.');
    await quiet();
    expect(await read()).toEqual(['Nobody heard this.', 0]);
  });

  it('is not the one from before the link went away, also when T3 begins with something else than its threads', async () => {
    const { t3, leaves, returns, writes, read, quiet } = await here();
    const still = listed('notes', 'notes');
    t3.hold(still, [said('notes-1', 'assistant', 'Two notes.', 1)]);
    writes('notes', 'Three notes.', { silent: true });
    t3.send(t3.updated(still));
    await quiet('notes');
    expect(await read('notes')).toEqual(['Three notes.', 0]);
    await leaves();
    writes('notes', 'Four notes.', { silent: true });
    t3.state.firstMessage = t3.details();
    await returns();
    expect(await read('notes')).toEqual(['Four notes.', 1]);
  });

  it('hears at once that it changed, and then from time to time while the agent writes', async () => {
    const { events, writes } = await here();
    events.length = 0;
    const wroteAt = performance.now();
    writes('pages', 'One.');
    await vi.waitFor(() => expect(events.filter((event) => event.threadIds.includes('pages'))).toHaveLength(1));
    expect(performance.now() - wroteAt).toBeLessThan(1000);
    writes('pages', 'Two.');
    await later();
    writes('pages', 'Three.');
    writes('form', 'I filled in the form.');
    await vi.waitFor(() => expect(events.filter((event) => event.threadIds.includes('pages'))).toHaveLength(2), { timeout: 5000 });
    const [first, second] = events.filter((event) => event.threadIds.includes('pages'));
    expect(second.at - first.at).toBeGreaterThan(2400);
    expect([first.threadIds, second.threadIds]).toEqual([['pages'], ['pages', 'form']]);
  });

  it('is not asked for again when T3 changed and the link said where', async () => {
    const { history, d, unnamed } = await here();
    await d.sync.syncNow();
    history.stores();
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    expect(unnamed()).toBe(0);
  });

  it('is asked for again when T3 changed while the link is away, and once it is back', async () => {
    const { history, d, events, leaves, returns, unnamed } = await here();
    await d.sync.syncNow();
    await leaves();
    history.stores();
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    expect(unnamed()).toBe(1);

    // What the link missed can be about any thread.
    events.length = 0;
    await returns();
    await vi.waitFor(() => expect(unnamed()).toBe(1), { timeout: 4000 });
  });

  it('is asked for again with every change of T3 when the link does not hold its thread', async () => {
    const { t3, history, d, leaves, writes, read, named } = await here();
    const closed = listed('closed', 'closed', { settledAt: at(2) });
    history.hold(closed, [said('closed-1', 'assistant', 'All set.', 1)]);
    t3.send(t3.updated(closed));
    await d.sync.syncNow();
    expect(await named()).toEqual([]);
    await read();
    for (let i = 0; i < 2; i++) {
      await read('closed');
      expect(await named()).toEqual(['closed']);
    }
    // No page has it open any more, since none asked again.
    expect(await named()).toEqual([]);

    // Without the link, a pass finds what changed on T3's list, where a closed thread is not.
    await read('closed');
    await leaves();
    writes('form', 'I filled in the form.', { silent: true });
    expect(await named()).toEqual(['closed', 'form']);
  });

  it('is asked for again when T3 says what nobody here can read, as that may be about any of them', async () => {
    const { t3, unnamed } = await here();
    expect(unnamed()).toBe(0);
    t3.send({ kind: 'thread.rolled-back', id: 'pages' });
    await vi.waitFor(() => expect(unnamed()).toBe(1), { timeout: 4000 });
  });

  it('is asked for again once T3 speaks after a silence, as it may have left something out', async () => {
    const { history, d, events, unnamed, writes, read } = await here();
    await d.sync.syncNow();
    expect(await read()).toEqual(['I read the pages.', 1]);
    writes('pages', 'Nobody heard this.', { silent: true });
    history.stores(5000);
    expect(await d.sync.syncT3Fast()).toMatchObject({ dbChanged: true });
    events.length = 0;
    history.stores();
    writes('form', 'I filled in the form.');
    await later();
    expect(await read()).toEqual(['Nobody heard this.', 1]);
    await vi.waitFor(() => expect(unnamed()).toBe(1), { timeout: 4000 });
  });

  it('is asked for again after a read that failed, or that brought only a part', async () => {
    const { history, d, writes, read, named } = await here();
    await d.sync.syncNow();
    history.breaks();
    // The link says it in place of the reader.
    expect((await read())[0]).toBe('I read the pages.');
    history.works();
    expect(await named()).toEqual(['pages']);
    await read();
    expect(await named()).toEqual([]);
    /** Reads and T3's writes take turns. A sync before them has seen what changed for the cards. */
    const readsWhilePartial = async () => {
      await later();
      await d.sync.syncNow();
      for (let i = 0; i < 2; i++) {
        expect((await read())[1]).toBeGreaterThan(0);
        expect(await named()).toEqual(['pages']);
      }
    };

    // Whether an agent works cannot be read.
    history.change('ALTER TABLE orchestration_v2_projection_runs RENAME COLUMN requested_at TO asked_at');
    writes('pages', 'I found three mistakes.');
    await readsWhilePartial();
    history.change('ALTER TABLE orchestration_v2_projection_runs RENAME COLUMN asked_at TO requested_at');
    await d.sync.syncNow();
    expect((await read())[1]).toBeGreaterThan(0);
    expect((await read())[1]).toBe(0);
    expect(await named()).toEqual([]);

    // The reader masked a link, and T3's command, which knows it, does not answer.
    writes('pages', 'Sign in at https://id.example.com/authorize?response_type=code&client_id=[masked:high-entropy]');
    await readsWhilePartial();
  });

  it.each([
    ['found', false], ['missing', false], ['failed', false], ['found', true], ['missing', true],
  ] as const)('five minutes with a sign-in and a masked path twenty parts back, %s, writing %s', async (result, writing) => {
    const { t3, history, d } = await here();
    const mask = '[masked:high-entropy]';
    const guide = 'Open [guide](https://docs.example/guide).';
    const signIn = 'https://id.example/authorize?response_type=code&client_id=example';
    const masked = signIn.replace('client_id=example', 'client_id=' + mask);
    const found = result === 'found';
    const command = vi.spyOn(dispatch, 'getT3ThreadMessages').mockResolvedValue({
      ok: result !== 'failed',
      data: { thread: { threadId: 'pages', title: 'pages', archived: false },
        messages: found ? [{ role: 'assistant', text: signIn }] : [] },
    });
    history.hold(t3.rows.get('pages')!, [
      said('old', 'assistant', `Open [guide](https://docs.example/${mask}).`, 0),
      said('sign-in', 'assistant', masked, 1),
      ...Array.from({ length: 14 }, (_, i) => said('line-' + i, 'assistant', 'Working.', i + 2)),
    ]);
    // The followed thread has already sent its snapshot. Only an earlier part can have the guide.
    t3.messages.get('pages')!.unshift(said(found ? 'old' : 'other', 'assistant', guide, -1));
    t3.state.work.set('pages-1', 37);
    Object.assign(t3.state, { window: 2, part: 2 });
    const starts = history.starts();
    const clock = vi.spyOn(performance, 'now');
    for (let i = 0; i < 120; i++) {
      clock.mockReturnValue(i * 2_500);
      if (writing) {
        history.stores(i);
        d.sync.environmentNews = () => () => String(i);
        d.sync.localLinks!.news = () => String(i);
      }
      const { body } = await d.call('GET', '/threads/pages/messages?limit=16');
      expect(body.messages).toHaveLength(16);
      expect(body.messages[0].text).toBe(found ? guide : 'Open guide.');
      expect(body.messages[1].text).toBe(found ? signIn : masked);
    }
    expect(command).toHaveBeenCalledTimes(found ? 1 : 10);
    const walks = writing && !found ? 10 : 1;
    expect(t3.state.talk.filter((kind) => kind === 'newest')).toHaveLength(walks);
    expect(t3.state.talk.filter((kind) => kind !== 'newest')).toHaveLength(20 * walks);
    expect(history.starts() - starts).toBe(writing || result === 'failed' ? 240 : 20);
  }, 30_000);

  it('tells a quiet page to retry a failed command once and forgets an unused link after ten minutes', async () => {
    const { history, t3, events, read } = await here();
    const whole = 'https://id.example/authorize?response_type=code&client_id=example';
    const masked = whole.replace('client_id=example', 'client_id=[masked:high-entropy]');
    history.hold(t3.rows.get('pages')!, [said('sign-in', 'assistant', masked, 1)]);
    const command = vi.spyOn(dispatch, 'getT3ThreadMessages')
      .mockResolvedValueOnce({ ok: false, data: null })
      .mockResolvedValue({ ok: true, data: { thread: { threadId: 'pages', title: 'pages', archived: false },
        messages: [{ role: 'assistant', text: whole }] } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      expect((await read())[0]).toBe(masked);
      events.length = 0;
      vi.advanceTimersByTime(29_999);
      expect((await read())[0]).toBe(masked);
      expect(command).toHaveBeenCalledTimes(1);
      expect(events).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(events.map((event) => event.threadIds)).toEqual([['pages']]);
      expect((await read())[0]).toBe(whole);
      for (let i = 0; i < 2; i++) {
        vi.advanceTimersByTime(9 * 60_000);
        expect((await read())[0]).toBe(whole);
        expect(command).toHaveBeenCalledTimes(2);
      }
      vi.advanceTimersByTime(10 * 60_000);
      expect((await read())[0]).toBe(whole);
      expect(command).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks the masked words and eligibility again and spaces searches that timed out', async () => {
    const history = ownHistory();
    const config = { ...loadConfig(), ...history.config, excludeThreadTitlePatterns: ['^Hidden'] };
    const row = listed('pages', 'Pages');
    history.hold(row, []);
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const message = { id: 'one', role: 'assistant' as const, createdBy: 'agent', createdAt: at(1),
      text: 'Open [guide](https://docs.example/[masked:high-entropy]).' };
    const whole = 'Open [guide](https://docs.example/guide).';
    let news = 'one';
    const messageTexts = vi.fn(async () => ({ texts: new Map([['one', whole]]), timedOut: false }))
      .mockImplementationOnce(async () => {
        clock.mockReturnValue(5_000);
        return { texts: new Map(), timedOut: true };
      });
    const link = { threadTitle: () => 'Pages', messageTexts, news: () => news };
    const missing = vi.fn();
    const read = async () => (await restoreTimelineLinks(config, 'pages', [message], missing, link))[0].text;
    expect(await read()).toBe('Open guide.');
    expect(missing).toHaveBeenCalledWith(50_000);
    clock.mockReturnValue(49_999);
    expect(await read()).toBe('Open guide.');
    expect(messageTexts).toHaveBeenCalledTimes(1);
    expect(missing).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(50_000);
    expect(await read()).toBe(whole);
    expect(missing).toHaveBeenCalledTimes(2);
    news = 'three';
    clock.mockReturnValue(100_000);
    expect(await read()).toBe(whole);
    expect(messageTexts).toHaveBeenCalledTimes(2);
    history.hold({ ...row, title: 'Hidden' }, []);
    expect(await read()).toBe('Open guide.');
    history.hold(row, []);
    message.text = message.text.replace('guide', 'other');
    expect(await read()).toBe('Open other.');
    expect(messageTexts).toHaveBeenCalledTimes(3);
  });
});
