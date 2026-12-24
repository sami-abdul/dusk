import { ExternalLink, Monitor } from 'lucide-react';
import { T3_DOWNLOAD, type T3InstallState } from '@dusk/shared';
import { Button } from '@/components/ui/button';

/**
 * Settings, Connections, on a computer without T3: one calm line in place of its card, because nothing is wrong. A T3 that
 * is opened there is found by itself, and connected by itself once setup is done.
 */
export function NoT3Here({ name, t3, onPair }: {
  /** The computer the app runs on, while the page is open on another one. */
  name: string | null;
  t3: T3InstallState | undefined;
  /** Opens the form for a pairing link. Missing while another computer's T3 is connected. */
  onPair?: () => void;
}) {
  const unopened = t3 === 'not_opened';
  return (
    <div className="env-without" data-env-without={t3}>
      <p>
        {unopened ? `T3 Code is on ${name ?? 'this computer'}, but it has not been opened yet. Open it once, and it shows up here by itself.`
          : `T3 Code is not on ${name ?? 'this computer'}. Get it and open it once, and it shows up here by itself.`}
      </p>
      {!unopened && (
        <Button asChild size="compact" variant={onPair ? 'primary' : 'secondary'} trailingIcon={ExternalLink} data-env-get>
          <a href={T3_DOWNLOAD} target="_blank" rel="noopener noreferrer">Get T3 Code</a>
        </Button>
      )}
      {onPair && (
        <Button type="button" size="compact" variant="secondary" leadingIcon={Monitor} data-env-elsewhere onClick={onPair}>
          My T3 is on another computer
        </Button>
      )}
    </div>
  );
}
