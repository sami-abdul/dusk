/* In place of T3 Code's own file. This interface is unofficial, so it does not carry T3's icon. */
import { AppWindowIcon } from "lucide-react";

export function T3AppIcon(props: { readonly className?: string }) {
  return <AppWindowIcon aria-hidden className={props.className} />;
}
