import { BRAND } from '@dusk/shared';
import { onDuskComputer } from '@/components/connectors/tool-words';
import { CopyAction } from '@/components/rich/CopyAction';
import { useTouchPrimary } from '@/hooks/use-touch-primary';

/** How this Dusk gets on a phone, or what is missing for that. `address` comes from `phoneAddress`. */
export function PhoneSteps({ address }: { address: string | null }) {
  // On the phone itself the address is open already.
  const onPhone = useTouchPrimary() && !onDuskComputer();
  if (!address) {
    return (
      <p className="onb-phone-how" data-onb-phone="unreachable">
        Your phone needs an address that reaches this computer, for example from Tailscale. The {BRAND.name} README says how,
        under “Access from another machine”.
      </p>
    );
  }
  return (
    <ol className="onb-phone-how" data-onb-phone="address">
      {!onPhone && (
        <li>
          Open this address in your phone&apos;s browser:
          <span className="onb-phone-address">
            <span>{address}</span>
            <CopyAction label="Copy" getText={() => address} />
          </span>
        </li>
      )}
      <li>
        Put it on the Home Screen. On an iPhone: Share, then Add to Home Screen. On Android: the menu, then Add to Home screen.
      </li>
      {address.startsWith('https:') && <li>Open it from there and turn on alerts in Settings.</li>}
    </ol>
  );
}
