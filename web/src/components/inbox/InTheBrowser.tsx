import type { ComponentProps } from 'react';
import { Globe } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IN_THE_BROWSER, type ThreadLink } from '@/lib/open-in-t3';

/** The thread on T3's own page, beside a button that leads to T3's app. */
export function InTheBrowser({ link, ...look }: { link: ThreadLink | null } & Pick<ComponentProps<typeof Button>, 'size' | 'variant'>) {
  return link && (
    <Button asChild variant="secondary" trailingIcon={Globe} {...look}>
      <a {...link}>{IN_THE_BROWSER}</a>
    </Button>
  );
}
