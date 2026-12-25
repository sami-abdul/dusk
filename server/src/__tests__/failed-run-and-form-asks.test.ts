import { afterEach, describe, expect, it, vi } from 'vitest';
import { closureOf, emptyEvidence, noteRead, openClosingAsks, settles } from '../t3-host/asks.js';
import { questionOf } from '../t3-host/questions.js';
import type { InboxCard } from '../types.js';
import {
  anotherMachine, at, cleanUp, dusk, FAILED, later, listed, NEEDS, said, type Listed, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

type Dusk = Awaited<ReturnType<typeof dusk>>;

const TITLE = 'Prepare release notes';
const TASK = said('notes-start', 'user', 'Prepare the release notes.', 0);
const DONE_NONE = 'DONE\nNeeds operator: none\nDefault: none';
const FAILED_NONE = 'FAILED\nNeeds operator: none\nDefault: none';
const DISK = 'There is no space left on the disk.';
const COLOUR = {
  id: 'colour', header: 'Accent', question: 'Which accent colour should the banner use?',
  options: [{ label: 'Blue', description: 'Same as the header' }, { label: 'Green', description: 'Same as the logo' }],
};

const cardsOf = (d: Dusk, status?: InboxCard['status']) =>
  d.store.listCards(status).filter((c) => c.threadTitle === TITLE);

const failed = (lastError: string | null, extra: Record<string, unknown> = {}): Listed =>
  listed('notes', TITLE, { status: 'failed', lastError, lastErrorClass: lastError && 'provider_error', ...extra });

describe('Failed runs and form answers beside open closing asks', () => {
  describe('(a) a later run failing without closing lines after an open NEEDS YOU', () => {
    it.each([
      ['stays open', null],
      ['was marked done', 'done'],
      ['was hidden', 'hidden'],
    ] as const)('opens a failed-run card right away when the earlier NEEDS YOU %s', async (_how, putAway) => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) }]);
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(1), updatedAt: at(1),
      }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open').map((c) => c.summary)).toEqual(['Confirm the changelog title']), { timeout: 5000 });
      const askCard = cardsOf(d, 'open')[0];

      if (putAway) {
        await d.call('POST', `/cards/${encodeURIComponent(askCard.id)}/status`, { status: putAway });
        expect(cardsOf(d, 'open')).toEqual([]);
      }

      // Another agent starts a second run which fails without writing any closing block.
      const prompt: Said = { ...said('notes-agent-go', 'user', 'Check the build output.', 2), createdBy: 'agent', runId: 'run:notes:2' };
      const plain: Said = { ...said('notes-plain', 'assistant', 'Checking the build output now.', 3), runId: 'run:notes:2' };
      t3.state.runs.set('notes', [
        { id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) },
        { id: 'run:notes:2', status: 'failed', startedAt: at(2), completedAt: at(3) },
      ]);
      t3.hold(failed(DISK, {
        latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: at(3), updatedAt: at(3),
        latestVisibleMessage: plain,
      }), [TASK, askMsg, prompt, plain]);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => {
        const open = cardsOf(d, 'open');
        expect(open.some((c) => c.kind === 'failed_run' && c.summary === `The run stopped: ${DISK}`)).toBe(true);
      }, { timeout: 5000 });
      const open = cardsOf(d, 'open');
      if (putAway) {
        expect(open).toHaveLength(1);
        expect(d.store.getCardById(askCard.id)?.status).toBe(putAway);
      } else {
        expect(open.map((c) => c.kind).sort()).toEqual(['decision', 'failed_run']);
      }
    });

    it('still opens a failed-run card when the later failed run arrives with only a new runId and no start time yet', async () => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) }]);
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(1), updatedAt: at(1),
      }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open')).toHaveLength(1), { timeout: 5000 });

      t3.state.runs.set('notes', [
        { id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) },
        { id: 'run:notes:2', status: 'failed', startedAt: null, completedAt: at(3) },
      ]);
      t3.hold(failed(DISK, {
        latestRunId: 'run:notes:2', latestRunStartedAt: null, latestRunCompletedAt: at(3), updatedAt: at(3),
      }), [TASK, askMsg]);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => {
        expect(cardsOf(d, 'open').some((c) => c.kind === 'failed_run' && c.summary === `The run stopped: ${DISK}`)).toBe(true);
      }, { timeout: 5000 });
    });

    it('keeps one card when the same run that wrote NEEDS YOU fails', async () => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.hold(failed(DISK, { latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(2), updatedAt: at(2) }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open')).toHaveLength(1), { timeout: 5000 });
      await later();
      expect(cardsOf(d, 'open')).toHaveLength(1);
      expect(cardsOf(d, 'open')[0]).toMatchObject({ kind: 'decision', metadata: { runFailed: true, failure: { reason: DISK } } });
    });
  });

  describe('(b) a FAILED report that needs nothing leaves an earlier open NEEDS YOU open', () => {
    it('does not settle an open NEEDS YOU in asks rules even with default doneRuleFrom (Infinity)', () => {
      const evidence = emptyEvidence('notes');
      const messages = [
        { ...TASK, runId: 'run:notes:1' },
        { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' },
        { ...said('notes-agent-go', 'user', 'Check the build output.', 2), createdBy: 'agent', runId: 'run:notes:2' },
        { ...said('notes-fail', 'assistant', FAILED_NONE, 3), runId: 'run:notes:2' },
      ];
      noteRead(evidence, { messages, runs: [
        { id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) },
        { id: 'run:notes:2', status: 'failed', startedAt: at(2), completedAt: at(3) },
      ] });

      const failIdx = evidence.marks.findIndex((m) => m.id === 'notes-fail');
      expect(settles(evidence, { askId: 'notes-ask' }, failIdx)).toBe(false);
      expect(openClosingAsks(evidence).map((m) => m.id)).toEqual(['notes-fail', 'notes-ask']);
      expect(closureOf({ kind: 'closing', askId: 'notes-ask', askAt: at(1) }, evidence, true)).toBeNull();
    });

    it('still lets a FAILED report with its own ask replace an earlier NEEDS YOU, and supersedes an earlier itemless FAILED', () => {
      const evWithAsk = emptyEvidence('notes');
      noteRead(evWithAsk, {
        messages: [
          TASK,
          said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1),
          said('notes-fail-ask', 'assistant', FAILED('Check the signing key'), 3),
        ],
        runs: [],
      });
      const askFailIdx = evWithAsk.marks.findIndex((m) => m.id === 'notes-fail-ask');
      expect(settles(evWithAsk, { askId: 'notes-ask' }, askFailIdx)).toBe(true);

      const evTwoFails = emptyEvidence('notes');
      noteRead(evTwoFails, {
        messages: [
          TASK,
          said('notes-fail-1', 'assistant', FAILED_NONE, 1),
          said('notes-fail-2', 'assistant', FAILED_NONE, 3),
        ],
        runs: [],
      });
      const secondIdx = evTwoFails.marks.findIndex((m) => m.id === 'notes-fail-2');
      expect(settles(evTwoFails, { askId: 'notes-fail-1' }, secondIdx)).toBe(true);
    });

    it.each(['failed', 'completed'] as const)('keeps both cards open in Dusk when a later %s run writes FAILED with no ask', async (laterStatus) => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) }]);
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(1), updatedAt: at(1),
      }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open').map((c) => c.summary)).toEqual(['Confirm the changelog title']), { timeout: 5000 });

      const prompt: Said = { ...said('notes-agent-go', 'user', 'Check the build output.', 2), createdBy: 'agent', runId: 'run:notes:2' };
      const failMsg: Said = { ...said('notes-fail', 'assistant', FAILED_NONE, 3), runId: 'run:notes:2' };
      t3.state.runs.set('notes', [
        { id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) },
        { id: 'run:notes:2', status: laterStatus, startedAt: at(2), completedAt: at(3) },
      ]);
      const nextRow = laterStatus === 'failed'
        ? failed(DISK, { latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: at(3), updatedAt: at(3), latestVisibleMessage: failMsg })
        : listed('notes', TITLE, { status: 'completed', latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: at(3), updatedAt: at(3), latestVisibleMessage: failMsg });
      t3.hold(nextRow, [TASK, askMsg, prompt, failMsg]);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => expect(cardsOf(d, 'open')).toHaveLength(2), { timeout: 5000 });
      await later();
      expect(cardsOf(d, 'open').map((c) => [c.kind, c.askMessageId]).sort()).toEqual([
        ['decision', 'notes-ask'],
        ['failed_run', 'notes-fail'],
      ]);
    });
  });

  describe('(c) a run that wrote NEEDS YOU, then DONE, and failed opens its failure card immediately', () => {
    it('opens the failure card on the same event when DONE arrives after NEEDS YOU already marked the run failed', async () => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'failed', startedAt: at(0), completedAt: at(2) }]);
      t3.hold(failed(DISK, {
        latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(2), updatedAt: at(2),
      }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => {
        const open = cardsOf(d, 'open');
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({ kind: 'decision', askMessageId: 'notes-ask', metadata: { runFailed: true } });
      }, { timeout: 5000 });

      // Now DONE from the same run arrives in one single update (no second event or restart follows).
      const doneMsg: Said = { ...said('notes-done', 'assistant', DONE_NONE, 2), runId: 'run:notes:1' };
      t3.hold(failed(DISK, {
        latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(2), updatedAt: at(2), latestVisibleMessage: doneMsg,
      }), [TASK, askMsg, doneMsg]);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => {
        const open = cardsOf(d, 'open');
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({ kind: 'failed_run', summary: `The run stopped: ${DISK}` });
      }, { timeout: 5000 });
      expect(cardsOf(d, 'done').find((c) => c.askMessageId === 'notes-ask')?.resolutionNote).toBe('superseded_in_t3');
    });

    it('also opens the failure card immediately when NEEDS YOU, DONE, and run failure arrive in sequence on a live thread', async () => {
      const t3 = await anotherMachine();
      const runningRow = listed('notes', TITLE, {
        status: 'running', activeRunId: 'run:notes:1', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: null, updatedAt: at(0),
      });
      t3.hold(runningRow, [TASK]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['notes']), { timeout: 5000 });

      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.live('notes', 'message.updated', askMsg);
      await vi.waitFor(() => expect(cardsOf(d, 'open').map((c) => c.askMessageId)).toEqual(['notes-ask']), { timeout: 5000 });

      const doneMsg: Said = { ...said('notes-done', 'assistant', DONE_NONE, 2), runId: 'run:notes:1' };
      t3.live('notes', 'message.updated', doneMsg);
      t3.live('notes', 'run.updated', { id: 'run:notes:1', rootNodeId: 'node:1:root', status: 'failed', startedAt: at(0), completedAt: at(3) });

      await vi.waitFor(() => {
        const open = cardsOf(d, 'open');
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({ kind: 'failed_run', summary: 'The run stopped' });
      }, { timeout: 5000 });
    });
  });

  describe('(d) answering a T3 form in the Inbox keeps an earlier open closing ask open', () => {
    it('keeps the closing ask open, allows replying to it, survives restart, and closes once the person writes in T3', async () => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) }]);
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(1), updatedAt: at(1),
      }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open').map((c) => c.askMessageId)).toEqual(['notes-ask']), { timeout: 5000 });
      const closingCard = cardsOf(d, 'open')[0];

      // A second run (started by another agent) raises a T3 form alongside the still-open closing ask.
      const prompt: Said = { ...said('notes-agent-go', 'user', 'Check the banner.', 2), createdBy: 'agent', runId: 'run:notes:2' };
      t3.state.runs.set('notes', [
        { id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) },
        { id: 'run:notes:2', status: 'running', startedAt: at(2), completedAt: null },
      ]);
      const formRow = listed('notes', TITLE, {
        status: 'running', activeRunId: 'run:notes:2', latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: null, updatedAt: at(3),
      });
      t3.asks(formRow, [COLOUR], { id: 'form-banner', createdAt: at(3) }, [TASK, askMsg, prompt]);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => {
        const open = cardsOf(d, 'open');
        expect(open.some((c) => c.id === closingCard.id)).toBe(true);
        expect(open.some((c) => questionOf(c)?.requestId === 'form-banner')).toBe(true);
      }, { timeout: 5000 });
      const formCard = cardsOf(d, 'open').find((c) => questionOf(c)?.requestId === 'form-banner')!;
      const question = questionOf(formCard)!;

      // Answer ONLY the T3 form in the Inbox. T3 echoes async-answer:form-banner as a user message.
      const answerRes = await d.call('POST', `/cards/${encodeURIComponent(formCard.id)}/answer`, {
        requestId: question.requestId, mark: question.mark, answers: { colour: { picks: [1], own: null } },
      });
      expect(answerRes.status).toBe(200);

      // T3 also bumps latestUserAuthoredMessageAt on the thread list to the form answer's timestamp.
      const answerMsg = t3.messages.get('notes')!.find((m) => m.id === 'async-answer:form-banner')!;
      expect(answerMsg).toBeTruthy();
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: answerMsg.updatedAt,
        latestUserMessageAt: answerMsg.createdAt, latestUserAuthoredMessageAt: answerMsg.createdAt, updatedAt: answerMsg.updatedAt,
      }), t3.messages.get('notes')!);
      t3.send(t3.updated(t3.rows.get('notes')!));
      await later();

      // The form card closed, while the earlier closing ask stayed open.
      expect(d.store.getCardById(formCard.id)?.status).toBe('done');
      expect(d.store.getCardById(closingCard.id)?.status).toBe('open');

      // After a restart where async-answer:form-banner has fallen out of the read window, the ask still stays open.
      await d.close();
      const withoutFormMsg = t3.messages.get('notes')!.filter((m) => m.id !== 'async-answer:form-banner');
      t3.hold(t3.rows.get('notes')!, withoutFormMsg);
      const next = await dusk(t3, d.dbPath);
      await vi.waitFor(() => expect(next.store.getCardById(closingCard.id)?.status).toBe('open'), { timeout: 5000 });
      await later();
      expect(next.store.getCardById(closingCard.id)?.status).toBe('open');

      // Replying to the closing ask from the Inbox succeeds (not refused as answered_in_t3).
      t3.hold(t3.rows.get('notes')!, [...withoutFormMsg, answerMsg]);
      const replyRes = await next.call('POST', `/cards/${encodeURIComponent(closingCard.id)}/reply`, {
        message: 'Use "December release" as the changelog title.',
      });
      expect(replyRes.status).toBe(200);
      expect(next.store.getCardById(closingCard.id)?.status).toBe('done');
      await next.close();
    });

    it('still closes the open closing ask once the person later writes a real message in T3 after a form answer', async () => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) }]);
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(1), updatedAt: at(1),
      }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open').map((c) => c.askMessageId)).toEqual(['notes-ask']), { timeout: 5000 });
      const closingCard = cardsOf(d, 'open')[0];

      const prompt: Said = { ...said('notes-agent-go', 'user', 'Check the banner.', 2), createdBy: 'agent', runId: 'run:notes:2' };
      t3.state.runs.set('notes', [
        { id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) },
        { id: 'run:notes:2', status: 'running', startedAt: at(2), completedAt: null },
      ]);
      const formRow = listed('notes', TITLE, {
        status: 'running', activeRunId: 'run:notes:2', latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: null, updatedAt: at(3),
      });
      t3.asks(formRow, [COLOUR], { id: 'form-banner', createdAt: at(3) }, [TASK, askMsg, prompt]);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => expect(cardsOf(d, 'open').some((c) => questionOf(c)?.requestId === 'form-banner')).toBe(true), { timeout: 5000 });
      const formCard = cardsOf(d, 'open').find((c) => questionOf(c)?.requestId === 'form-banner')!;
      const question = questionOf(formCard)!;

      const answerRes = await d.call('POST', `/cards/${encodeURIComponent(formCard.id)}/answer`, {
        requestId: question.requestId, mark: question.mark, answers: { colour: { picks: [0], own: null } },
      });
      expect(answerRes.status).toBe(200);
      await later();
      expect(d.store.getCardById(closingCard.id)?.status).toBe('open');

      // Later, the person writes an actual message in T3 (strictly after the form answer).
      const realReplyTime = new Date(Date.now() + 60_000).toISOString();
      const realReply: Said = {
        ...said('notes-person-reply', 'user', 'Use "December release" as the title.', 10),
        createdAt: realReplyTime, updatedAt: realReplyTime,
      };
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: realReplyTime,
        latestUserMessageAt: realReplyTime, latestUserAuthoredMessageAt: realReplyTime, updatedAt: realReplyTime,
      }), [...t3.messages.get('notes')!, realReply]);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => {
        expect(d.store.getCardById(closingCard.id)).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
      }, { timeout: 5000 });
    });

    it('keeps a form echo receipt past 30 days while an open ask relies on it, drops the form text, and prunes once closed', async () => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) }]);
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: at(1), updatedAt: at(1),
      }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open').map((c) => c.askMessageId)).toEqual(['notes-ask']), { timeout: 5000 });
      const closingCard = cardsOf(d, 'open')[0];

      const prompt: Said = { ...said('notes-agent-go', 'user', 'Check the banner.', 2), createdBy: 'agent', runId: 'run:notes:2' };
      t3.state.runs.set('notes', [
        { id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: at(1) },
        { id: 'run:notes:2', status: 'running', startedAt: at(2), completedAt: null },
      ]);
      const formRow = listed('notes', TITLE, {
        status: 'running', activeRunId: 'run:notes:2', latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: null, updatedAt: at(3),
      });
      t3.asks(formRow, [COLOUR], { id: 'form-old', createdAt: at(3) }, [TASK, askMsg, prompt]);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => expect(cardsOf(d, 'open').some((c) => questionOf(c)?.requestId === 'form-old')).toBe(true), { timeout: 5000 });
      const formCard = cardsOf(d, 'open').find((c) => questionOf(c)?.requestId === 'form-old')!;
      const question = questionOf(formCard)!;

      const answerRes = await d.call('POST', `/cards/${encodeURIComponent(formCard.id)}/answer`, {
        requestId: question.requestId, mark: question.mark, answers: { colour: { picks: [0], own: null } },
      });
      expect(answerRes.status).toBe(200);

      const answerMsg = t3.messages.get('notes')!.find((m) => m.id === 'async-answer:form-old')!;
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:2', latestRunStartedAt: at(2), latestRunCompletedAt: answerMsg.updatedAt,
        latestUserMessageAt: answerMsg.createdAt, latestUserAuthoredMessageAt: answerMsg.createdAt, updatedAt: answerMsg.updatedAt,
      }), t3.messages.get('notes')!);
      t3.send(t3.updated(t3.rows.get('notes')!));
      await later();

      // Age the form receipt and ask beyond 30 days, then run retention pruning while the NEEDS YOU card still waits.
      const oldSentAt = new Date(Date.now() - 35 * 86_400_000).toISOString();
      d.store.db.prepare('UPDATE t3_answers SET sent_at = ? WHERE request_id = ?').run(oldSentAt, 'form-old');
      d.store.db.prepare('UPDATE environment_asks SET created_at = ? WHERE card_id = ?').run(oldSentAt, closingCard.id);
      d.store.pruneOldResolvedCards(30);

      const row = d.store.db.prepare('SELECT drafts_json, answers, written_at FROM t3_answers WHERE request_id = ?')
        .get('form-old') as { drafts_json: string; answers: string; written_at: string | null } | undefined;
      expect(row).toEqual({ drafts_json: 'null', answers: '', written_at: answerMsg.createdAt });

      // Restart with the form echo out of the read window: the open NEEDS YOU card stays open.
      await d.close();
      t3.hold(t3.rows.get('notes')!, t3.messages.get('notes')!.filter((m) => m.id !== 'async-answer:form-old'));
      const next = await dusk(t3, d.dbPath);
      await later();
      expect(next.store.getCardById(closingCard.id)?.status).toBe('open');

      // Once the NEEDS YOU card closes, the next retention pass deletes the aged form receipt.
      next.store.updateCardStatus(closingCard.id, 'done', { resolutionNote: 'manual_done' });
      next.store.pruneOldResolvedCards(30);
      expect(next.store.db.prepare('SELECT 1 FROM t3_answers WHERE request_id = ?').get('form-old')).toBeUndefined();
      await next.close();
    });

    it('backfills or bounds a pre-upgrade null echo timestamp so a later real answer outside the read window still closes a newer ask', async () => {
      const t3 = await anotherMachine();
      const formRow = listed('notes', TITLE, {
        status: 'running', activeRunId: 'run:notes:1', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: null, updatedAt: at(1),
      });
      t3.asks(formRow, [COLOUR], { id: 'form-upgrade', createdAt: at(1) }, [TASK]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open').some((c) => questionOf(c)?.requestId === 'form-upgrade')).toBe(true), { timeout: 5000 });
      const formCard = cardsOf(d, 'open').find((c) => questionOf(c)?.requestId === 'form-upgrade')!;
      const question = questionOf(formCard)!;

      const answerRes = await d.call('POST', `/cards/${encodeURIComponent(formCard.id)}/answer`, {
        requestId: question.requestId, mark: question.mark, answers: { colour: { picks: [0], own: null } },
      });
      expect(answerRes.status).toBe(200);
      await vi.waitFor(() => expect(d.store.getCardById(formCard.id)?.status).toBe('done'), { timeout: 5000 });

      // Simulate upgrading from an older version where written_at started NULL and the echo already left the window.
      const answerMsg = t3.messages.get('notes')!.find((m) => m.id === 'async-answer:form-upgrade')!;
      d.store.db.prepare('UPDATE t3_answers SET written_at = NULL WHERE request_id = ?').run('form-upgrade');

      // Within an hour of the form, the agent posts a new NEEDS YOU while the echo is gone from the read window.
      const newerAskTime = new Date(Date.parse(answerMsg.createdAt) + 60_000).toISOString();
      const newerAsk: Said = { ...said('notes-ask-2', 'assistant', NEEDS('Approve the banner copy'), 5), createdAt: newerAskTime, updatedAt: newerAskTime, runId: 'run:notes:2' };
      t3.state.runs.set('notes', [
        { id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: answerMsg.updatedAt },
        { id: 'run:notes:2', status: 'completed', startedAt: newerAskTime, completedAt: newerAskTime },
      ]);
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:2', latestRunStartedAt: newerAskTime, latestRunCompletedAt: newerAskTime,
        latestUserMessageAt: answerMsg.createdAt, latestUserAuthoredMessageAt: answerMsg.createdAt, updatedAt: newerAskTime,
      }), [TASK, newerAsk]);
      t3.send(t3.updated(t3.rows.get('notes')!));
      await vi.waitFor(() => expect(cardsOf(d, 'open').map((c) => c.askMessageId)).toEqual(['notes-ask-2']), { timeout: 5000 });
      const newerCard = cardsOf(d, 'open')[0];

      // The person answers in T3 and sends a second message; Dusk reconnects after both messages have left the read window.
      await d.close();
      const firstReplyTime = new Date(Date.parse(newerAskTime) + 60_000).toISOString();
      const secondReplyTime = new Date(Date.parse(newerAskTime) + 120_000).toISOString();
      const progress: Said = { ...said('notes-progress', 'assistant', 'Wrapping up.', 9), createdAt: secondReplyTime, updatedAt: secondReplyTime, runId: 'run:notes:3' };
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:3', latestRunStartedAt: firstReplyTime, latestRunCompletedAt: secondReplyTime,
        latestUserMessageAt: secondReplyTime, latestUserAuthoredMessageAt: secondReplyTime, updatedAt: secondReplyTime,
      }), [TASK, newerAsk, progress]);
      const next = await dusk(t3, d.dbPath);

      await vi.waitFor(() => {
        expect(next.store.getCardById(newerCard.id)).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
      }, { timeout: 5000 });
      await next.close();
    });

    it('keeps a single NEEDS YOU card with failure details when a form is answered on the same run before that run fails, and clears failure on retry', async () => {
      const t3 = await anotherMachine();
      const askMsg: Said = { ...said('notes-ask', 'assistant', NEEDS('Confirm the changelog title'), 1), runId: 'run:notes:1' };
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'running', startedAt: at(0), completedAt: null }]);
      t3.hold(listed('notes', TITLE, {
        status: 'running', activeRunId: 'run:notes:1', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: null, updatedAt: at(1),
      }), [TASK, askMsg]);
      const d = await dusk(t3);
      await vi.waitFor(() => expect(cardsOf(d, 'open').map((c) => c.askMessageId)).toEqual(['notes-ask']), { timeout: 5000 });
      const closingCard = cardsOf(d, 'open')[0];

      // On the same run, T3 raises a form and the operator answers it in Dusk.
      const formRow = listed('notes', TITLE, {
        status: 'running', activeRunId: 'run:notes:1', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: null, updatedAt: at(2),
      });
      t3.asks(formRow, [COLOUR], { id: 'form-same-run', createdAt: at(2) }, [TASK, askMsg]);
      t3.ends('notes');
      t3.send(t3.updated(t3.rows.get('notes')!));
      await vi.waitFor(() => expect(cardsOf(d, 'open').some((c) => questionOf(c)?.requestId === 'form-same-run')).toBe(true), { timeout: 5000 });
      const formCard = cardsOf(d, 'open').find((c) => questionOf(c)?.requestId === 'form-same-run')!;
      const question = questionOf(formCard)!;

      const answerRes = await d.call('POST', `/cards/${encodeURIComponent(formCard.id)}/answer`, {
        requestId: question.requestId, mark: question.mark, answers: { colour: { picks: [0], own: null } },
      });
      expect(answerRes.status).toBe(200);

      // The same run then fails after the form echo with no further closing lines.
      const answerMsg = t3.messages.get('notes')!.find((m) => m.id === 'async-answer:form-same-run')!;
      const failTime = new Date(Date.parse(answerMsg.createdAt) + 10_000).toISOString();
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'failed', startedAt: at(0), completedAt: failTime }]);
      t3.hold(failed(DISK, {
        latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: failTime,
        latestUserMessageAt: answerMsg.createdAt, latestUserAuthoredMessageAt: answerMsg.createdAt, updatedAt: failTime,
      }), t3.messages.get('notes')!);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => {
        const open = cardsOf(d, 'open');
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({ id: closingCard.id, kind: 'decision', metadata: { runFailed: true, failure: { reason: DISK } } });
      }, { timeout: 1500 });
      await later();
      expect(cardsOf(d, 'open')).toHaveLength(1);

      // A successful retry of that run clears the stale failure details on the surviving NEEDS YOU card.
      const okTime = new Date(Date.parse(failTime) + 10_000).toISOString();
      t3.state.runs.set('notes', [{ id: 'run:notes:1', status: 'completed', startedAt: at(0), completedAt: okTime }]);
      t3.hold(listed('notes', TITLE, {
        status: 'completed', latestRunId: 'run:notes:1', latestRunStartedAt: at(0), latestRunCompletedAt: okTime,
        latestUserMessageAt: answerMsg.createdAt, latestUserAuthoredMessageAt: answerMsg.createdAt, updatedAt: okTime,
      }), t3.messages.get('notes')!);
      t3.send(t3.updated(t3.rows.get('notes')!));

      await vi.waitFor(() => {
        const card = d.store.getCardById(closingCard.id);
        expect(card?.status).toBe('open');
        expect(card?.metadata.runFailed).toBeUndefined();
        expect(card?.metadata.failure).toBeUndefined();
      }, { timeout: 1500 });
    });
  });
});
