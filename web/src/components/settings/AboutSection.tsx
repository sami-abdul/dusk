import { useEffect, useState } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { BRAND, type AboutResponse } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import { InlineMarkdown, MarkdownText } from '@/components/MarkdownText';
import { SectionLabel } from '@/components/SectionLabel';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ui/code-block';
import { apiFetch } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { NOTICES, type Notice } from '@/lib/notices';

const READ_TIMEOUT_MS = 10_000;

const CARD = 'divide-y divide-[var(--hairline)] rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]';
const HEADING = 'text-[14px] leading-[20px] text-[var(--ink)]';
const HEADING_WEIGHT = { fontVariationSettings: '"wght" 600' };
const TEXT = 'text-[12.5px] leading-[18px] text-[var(--ink-secondary)]';

function versionWords({ version }: AboutResponse): string {
  if (!version) return 'This copy does not say which version it is.';
  return `Version ${version.name}${version.changed ? ', with changes of your own' : ''}`;
}

/** One piece of work by others. The browser opens and closes it, also by keyboard and when a search finds it. */
function NoticeRow({ notice }: { notice: Notice }) {
  return (
    <details data-notice={notice.title} className="group">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-2xl px-5 py-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--brand)] [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
          <span className="text-[13px] leading-[20px] text-[var(--ink)]">{notice.title}</span>
          {notice.licence && <span className={TEXT}>{notice.licence}</span>}
        </span>
        <ChevronRight
          className="size-3.5 shrink-0 text-[var(--ink-tertiary)] motion-safe:transition-transform group-open:rotate-90"
          aria-hidden
        />
      </summary>
      <div className="space-y-2 px-5 pb-4">
        {notice.body && <MarkdownText content={notice.body} compact />}
        {notice.text && <CodeBlock code={notice.text} language="Text" size="compact" wrap />}
      </div>
    </details>
  );
}

/** What the server says of itself. `serverStart` names its last start, and an update brings a new one. */
export function useAbout(serverStart?: string) {
  const [about, setAbout] = useState<AboutResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let isOver = false;
    setFailed(false);
    apiFetch<AboutResponse>('/api/about', { signal: AbortSignal.timeout(READ_TIMEOUT_MS) }).then(
      (answer) => { if (!isOver) setAbout(answer); },
      () => {
        if (isOver) return;
        setAbout(null);
        setFailed(true);
      },
    );
    return () => { isOver = true; };
  }, [serverStart, tries]);
  const tryAgain = () => setTries((count) => count + 1);
  useAgainWhenBack(failed, tryAgain);
  return { about, failed, tryAgain };
}

/** "About" in Settings: which version runs, how to update it, and the work of others in it. */
export function AboutSection({ serverStart }: { serverStart?: string }) {
  const { about, failed, tryAgain } = useAbout(serverStart);

  return (
    <div className="space-y-6">
      <section aria-labelledby="about-app" className={CARD}>
        <div className="flex items-center gap-3 px-5 py-4">
          <DuskLogo size={28} />
          <div className="min-w-0">
            <h2 id="about-app" className={HEADING} style={HEADING_WEIGHT}>
              {BRAND.name}
            </h2>
            <p data-about-version className={TEXT} aria-live="polite">
              {about ? versionWords(about) : failed ? `Could not ask ${BRAND.name} which version runs.` : 'Loading…'}
            </p>
          </div>
          {failed && (
            <Button type="button" size="compact" variant="secondary" leadingIcon={RefreshCw} className="ml-auto" onClick={tryAgain}>
              Try again
            </Button>
          )}
        </div>
        {about && (
          <div className="space-y-2 px-5 py-4">
            <h3 className={HEADING} style={HEADING_WEIGHT}>
              Update
            </h3>
            <p className={TEXT}>On the computer that runs {BRAND.name}, open a terminal and run this:</p>
            <CodeBlock data-update-command code={about.updateCommand} language="Shell" size="compact" wrap />
            <p className={TEXT}>
              It asks before it changes anything, and keeps your inbox and settings. If the new version does not start, the
              one you have comes back.
            </p>
            <p className={TEXT}>
              <InlineMarkdown text="To return to the version before the last update, with your inbox as it was then, add `--back` to that line." />
            </p>
          </div>
        )}
      </section>

      <section aria-labelledby="about-notices" className="space-y-4">
        <div>
          <h2 id="about-notices" className={HEADING} style={HEADING_WEIGHT}>
            Work by others
          </h2>
          <p className={TEXT}>{NOTICES.intro}</p>
        </div>
        {NOTICES.groups.map((group) => (
          <div key={group.title} className="space-y-2">
            <SectionLabel as="h3">{group.title}</SectionLabel>
            <div className={CARD}>
              {group.notices.map((notice) => (
                <NoticeRow key={notice.title} notice={notice} />
              ))}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
