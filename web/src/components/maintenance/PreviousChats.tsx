import { BRAND } from '@dusk/shared/brand';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCw, Trash2, Unplug } from 'lucide-react';
import { CenterState } from '@/components/center-state';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { toast } from '@/components/liquid-glass/glass-toast';
import { SideLine } from '@/components/side-panel';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { failedWords, isAnswer } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { momentWords } from '@/lib/comms-words';
import { maintenanceApi } from '@/lib/maintenance-api';
import { deleteChat, goTo, isHere, leaveList, useMaintenanceChat, type Unsent } from '@/lib/maintenance-chat';
import type { MaintenancePreviousChat } from '@/lib/types';
import { cn } from '@/lib/utils';

/** So many rows stand there at first, and so many more come with each press. */
const ROWS = 50;

interface Row extends Omit<MaintenancePreviousChat, 'state'> {
  state: MaintenancePreviousChat['state'] | 'unsent';
}
const STATE: Record<NonNullable<Row['state']>, { words: string; ink: string }> = {
  asks: { words: 'Needs you', ink: 'text-[var(--u-high-ink)]' },
  works: { words: 'Working', ink: 'text-[var(--brand-ink)]' },
  unsent: { words: 'Not sent', ink: 'text-[var(--u-urgent-ink)]' },
};

/** The rows of the list. A chat that holds nothing but words which never got through has one too, or nobody would find them. */
export function rowsOf(chats: readonly MaintenancePreviousChat[], elsewhere: readonly Unsent[]): Row[] {
  const left = new Map(elsewhere.map((one) => [one.chat!, one]));
  const known = new Set(chats.map(({ id }) => id));
  return [
    ...[...left].filter(([id]) => !known.has(id)).map(([id, { text, at }]): Row => ({ id, text, at: new Date(at).toISOString(), state: 'unsent' })),
    ...chats.map((one): Row => (left.has(one.id) ? { ...one, state: 'unsent' } : one)),
  ];
}

/** The chats that are not open, in place of the talk. A press opens one as it was. */
export function PreviousChats({ onGone }: { onGone: () => void }) {
  const chat = useMaintenanceChat((now) => now.chat);
  const unsent = useMaintenanceChat((now) => now.unsent);
  const [chats, setChats] = useState<MaintenancePreviousChat[] | null>(null);
  const [lost, setLost] = useState(false);
  const [most, setMost] = useState(ROWS);
  const [busy, setBusy] = useState(false);
  /** Of two answers on their way the one to the later question counts. */
  const asked = useRef(0);
  const look = useCallback(async () => {
    const turn = ++asked.current;
    try {
      const all = await maintenanceApi.previous();
      if (turn !== asked.current) return;
      setChats(all);
      setLost(false);
    } catch {
      if (turn === asked.current) setLost(true);
    }
  }, []);
  // The revision counts every change of any chat
  useEffect(() => void look(), [look, chat?.revision]);
  useAgainWhenBack(lost, () => void look());
  const rows = useMemo(() => (chats ? rowsOf(chats, unsent.filter((one) => !isHere(one, chat))) : null), [chats, unsent, chat]);
  const isEmpty = rows?.length === 0;
  useEffect(() => { if (isEmpty) leaveList(); }, [isEmpty]);
  const list = useRef<HTMLUListElement>(null);
  const hover = useFluidHover(list, { axis: 'y' });

  /** One press at a time: two chats cannot both be the open one. */
  const once = async (refused: string, press: () => Promise<unknown>, lost?: { title: string; line: string }) => {
    if (busy) return;
    setBusy(true);
    try {
      await press();
    } catch (err) {
      if (lost && !isAnswer(err)) toast.error(lost.title, { description: lost.line });
      else toast.error(refused, { description: failedWords(err) });
    } finally {
      setBusy(false);
    }
  };
  const remove = ({ id, text }: Row) => once('The chat was not deleted', async () => {
    const takeBack = await deleteChat(id);
    onGone();
    toast('Chat deleted', {
      description: text,
      action: { label: 'Undo', onAction: () => takeBack().catch((err: unknown) => toast.error('The chat was not brought back', { description: failedWords(err) })) },
    });
  }, { title: 'No answer came', line: `The list shows whether the chat is gone once ${BRAND.name} answers.` });

  if (!rows) {
    return lost ? (
      <CenterState data-maintenance-lost="" icon={Unplug} tone="care" title="Your chats could not be read" line="They come back by themselves.">
        <Button type="button" size="default" variant="secondary" leadingIcon={RotateCw} onClick={() => void look()}>Try again</Button>
      </CenterState>
    ) : <div role="status" aria-label="Reading your chats" className="min-h-0 flex-1" />;
  }
  const nowMs = Date.now();
  return (
    <div data-maintenance-list className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2 pb-[max(8px,env(safe-area-inset-bottom))]">
      <ul ref={list} {...hover.handlers} className="relative">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        {rows.slice(0, most).map((row, index) => {
          const state = row.state && STATE[row.state];
          return (
            <li key={row.id} data-maintenance-previous={row.state ?? 'rests'} className="relative flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <SideLine
                  index={index}
                  register={hover.registerItem}
                  text={<span className="block truncate">{row.text}</span>}
                  meta={<>{momentWords(row.at, nowMs)}{state && <span className={cn('font-medium', state.ink)}> · {state.words}</span>}</>}
                  data-maintenance-open=""
                  onPress={() => void once('The chat was not opened', () => goTo(row.id))}
                />
              </div>
              <Tooltip content="Delete chat">
                <Button type="button" size="icon-compact" variant="ghost" aria-label={`Delete chat: ${row.text}`} data-maintenance-delete className="shrink-0" onClick={() => void remove(row)}><Trash2 /></Button>
              </Tooltip>
            </li>
          );
        })}
      </ul>
      {rows.length > most && <Button type="button" size="compact" variant="ghost" className="mt-1" data-maintenance-more onClick={() => setMost(most + ROWS)}>Show more</Button>}
    </div>
  );
}
