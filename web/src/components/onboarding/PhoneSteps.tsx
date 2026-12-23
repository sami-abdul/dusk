import { BRAND } from '@dusk/shared';
import { CopyAction } from '@/components/rich/CopyAction';

/** How this Dusk gets on a phone, or what is missing for that. `address` comes from `phoneAddress`. */
export function PhoneSteps({ address }: { address: string | null }) {
  if (!address) {
    return (
      <p className="onb-phone-how" data-onb-phone="unreachable">
        Your phone needs an address that reaches this computer, for example from Tailscale. The {BRAND.name} README says how,
        under “Access from another machine”.
      </p>
    );
  }
  const secure = address.startsWith('https:');
  // Such an address opens on the owner's devices only.
  const tailscale = new URL(address).hostname.endsWith('.ts.net');
  return (
    <>
      <ol className="onb-phone-how" data-onb-phone="address">
        <li>
          Open this address in your phone&apos;s browser{tailscale && ', with Tailscale on and signed in as you'}:
          <span className="onb-phone-address">
            <span>{address}</span>
            <CopyAction label="Copy" getText={() => address} />
          </span>
        </li>
        <li>
          Put it on the Home Screen. On an iPhone: Share, then Add to Home Screen. On Android: the menu, then Add to Home screen.
        </li>
        {secure && <li>Open it from there and turn on alerts in Settings.</li>}
      </ol>
      {!secure && <p className="onb-phone-how">Alerts reach a phone only over an address that starts with https.</p>}
    </>
  );
}
