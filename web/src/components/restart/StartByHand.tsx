import type { RestartStatusResponse } from '@dusk/shared';
import { BRAND } from '@dusk/shared/brand';
import { CopyAction } from '@/components/rich/CopyAction';

/** What to do in a terminal when the program cannot start itself again. */
export function StartByHand({ status }: { status: RestartStatusResponse }) {
  return (
    <span className="flex min-w-0 flex-col items-start gap-1.5">
      <span>
        {status.runs === 'terminal'
          ? `In the terminal where ${BRAND.name} runs, press Ctrl+C. Then run this there:`
          : `On the computer that runs ${BRAND.name}, open a terminal and run this:`}
      </span>
      <code data-restart-command className="block max-w-full font-mono text-[12px] leading-snug break-words select-text">
        {status.command}
      </code>
      {/* Full ink: a toast draws its description at 70%, and the quiet button would fade away in it. */}
      <span className="-ml-2 [&_button]:text-[var(--ink)]">
        <CopyAction label="Copy command" getText={() => status.command} />
      </span>
    </span>
  );
}
