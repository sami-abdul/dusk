import { ExternalLink } from 'lucide-react';
import { T3_DOWNLOAD } from '@dusk/shared';
import { Button, type ButtonProps } from '@/components/ui/button';

/** Opens the page to get T3 from, in a tab of its own. Setup has a link of its own look for the same. */
export function GetT3Button(props: Pick<ButtonProps, 'size' | 'variant' | 'className'>) {
  return (
    <Button asChild trailingIcon={ExternalLink} data-get-t3 {...props}>
      <a href={T3_DOWNLOAD} target="_blank" rel="noopener noreferrer">Get T3 Code</a>
    </Button>
  );
}
