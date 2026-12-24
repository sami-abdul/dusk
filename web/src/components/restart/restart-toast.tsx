import { BRAND } from '@dusk/shared/brand';
import { toast } from '@/components/liquid-glass/glass-toast';
import { tellElsewhere } from '@/lib/away';
import { restartServer, type RestartStep } from '@/lib/restart-api';
import { StartByHand } from './StartByHand';

const ID = 'restart';

/** One toast tells the whole restart. It changes in place, and stays while the person has something to do. */
function show(step: RestartStep): void {
  tellElsewhere(step.phase === 'restarting' || step.phase === 'away');
  // An update keeps every field it does not name, so what a step does not have is named too.
  const plain = {
    id: ID, description: undefined, action: undefined, duration: Infinity, onDismiss: () => tellElsewhere(false),
  };
  switch (step.phase) {
    case 'restarting':
      toast.loading(`Restarting ${BRAND.name}`, { ...plain, description: 'This page stays open and carries on by itself.' });
      break;
    case 'back':
      toast.success(`${BRAND.name} is running again`, { ...plain, duration: 5_000 });
      break;
    case 'away':
      toast.warning(`${BRAND.name} has not come back yet`, { ...plain, description: <StartByHand status={step.status} /> });
      break;
    case 'blocked':
      toast.error(step.status.problem, { ...plain, description: <StartByHand status={step.status} /> });
      break;
    case 'failed':
      toast.error(`Could not restart ${BRAND.name}`, {
        ...plain,
        description: step.problem,
        action: { label: 'Try again', onAction: restartWithToast, dismiss: false },
      });
  }
}

/** Restarts the program and says in one toast how it goes. */
export function restartWithToast(): void {
  void restartServer(show);
}
