import { Button } from '@/components/ui/button';
import { useMachines } from '@/hooks/use-machines';
import { isConnected, isConnecting, machineButton } from '@/lib/machines';

/**
 * Connects the machine a card is about, on the card itself, which closes once that is done. What keeps the machine away is said
 * under the button, in the words of Connections.
 */
export function ConnectMachine({ machine: id, className }: { machine: string; className?: string }) {
  const { machines, pressed, note, connect } = useMachines(true);
  const machine = machines?.find((one) => one.environmentId === id);
  // Also before the list is there: the press goes out all the same.
  const connecting = pressed.includes(id) || (machine !== undefined && isConnecting(machine));
  const label = connecting ? 'Connecting…' : machine ? machineButton(machine) : 'Connect';
  return (
    <>
      {machine?.connection.fix === 'link'
        ? <Button asChild className={className}><a data-alert-fix href="?view=settings&tab=connections">{label}</a></Button>
        : label && <Button type="button" data-alert-fix className={className} loading={connecting} onClick={() => connect([id])}>{label}</Button>}
      <p role="status" data-connect-result className="w-full text-[13px] leading-[19px] text-[var(--ink-secondary)] empty:hidden">
        {note ?? (machine && isConnected(machine) ? 'Connected.' : machine?.connection.reason)}
      </p>
    </>
  );
}
