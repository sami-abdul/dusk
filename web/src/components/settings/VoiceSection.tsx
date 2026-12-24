import { BRAND } from '@dusk/shared';
import { ToneBadge } from '@/components/ToneBadge';
import type { DashboardSnapshot } from '@/lib/types';

/** Whether answers can be spoken, and how to set that up when they cannot. */
export function VoiceSection({ available }: Pick<DashboardSnapshot['voiceStatus'], 'available'>) {
  return (
    <section
      aria-labelledby="voice-title"
      data-settings-voice
      className="flex items-start justify-between gap-4 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] px-5 py-4"
    >
      <div className="min-w-0">
        <h2 id="voice-title" className="text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
          Speak your answers
        </h2>
        <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
          {available ? (
            <>
              Press the microphone beside an answer and speak. The computer {BRAND.name} runs on writes the words down.
              Your voice goes to no other company.
            </>
          ) : (
            <>
              To set this up, install <Code>ffmpeg</Code> and <Code>uv</Code> on the computer {BRAND.name} runs on, then
              run <Code>uv sync</Code> in its <Code>voice</Code> folder.
            </>
          )}
        </p>
      </div>
      <ToneBadge tone={available ? 'ok' : 'neutral'}>{available ? 'Ready' : 'Not set up'}</ToneBadge>
    </section>
  );
}

function Code({ children }: { children: string }) {
  return <code className="font-mono text-[12px] text-[var(--ink)]">{children}</code>;
}
