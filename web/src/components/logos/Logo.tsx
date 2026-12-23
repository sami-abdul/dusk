import { cn } from '@/lib/utils';
import { MARKS, planLogo, toolLogo, type LogoId } from './marks';

/** From this size down a logo stands without its tile, or nothing of it could be told apart. */
const NO_TILE_UP_TO = 20;

/**
 * A company's own mark in a square of `size`, in the version for light or dark screens. Decorative:
 * the words next to it always name the tool or the plan.
 */
export function Logo({ id, size, className }: { id: LogoId; size: number; className?: string }) {
  const { file, dark, fills, scale } = MARKS[id];
  // The file may reach past the square with its clear space. Nothing of it is cut off.
  const side = Math.round((size * scale * 10) / fills) / 10;
  const image = (src: string, shown: string) => (
    <img src={src} alt="" draggable={false} className={cn('max-w-none shrink-0 object-contain', shown)} style={{ width: side, height: side }} />
  );
  return (
    <span
      aria-hidden="true"
      data-logo={id}
      className={cn('inline-flex shrink-0 items-center justify-center', className)}
      style={{ width: size, height: size }}
    >
      {image(file, dark ? 'block dark:hidden' : 'block')}
      {dark && image(dark, 'hidden dark:block')}
    </span>
  );
}

/** Letters smaller than this cannot be read, so a small tile holds one of them. */
const LETTERS_FROM_PX = 9;

/** Initials for something without a logo, such as `Ac` for Acme. */
function initials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length >= 2) return (Array.from(words[0])[0] + Array.from(words[1])[0]).toUpperCase();
  const [first = '?', second = ''] = Array.from(words[0] ?? '?');
  return first.toUpperCase() + second.toLowerCase();
}

function LogoTile({ id, name, size }: { id: LogoId | null; name: string; size: number }) {
  if (id && size <= NO_TILE_UP_TO) return <Logo id={id} size={size} />;
  const box = { width: size, height: size, borderRadius: size / 4 };
  if (!id) {
    return (
      <span
        aria-hidden="true"
        data-logo="initials"
        className="inline-flex shrink-0 items-center justify-center bg-[#475569] font-bold text-white"
        style={{ ...box, fontSize: Math.max(LETTERS_FROM_PX, Math.round(size * 0.36)) }}
      >
        {size < 2 * LETTERS_FROM_PX ? Array.from(initials(name))[0] : initials(name)}
      </span>
    );
  }
  const own = MARKS[id].tile;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        own ? 'overflow-hidden' : 'border border-[rgb(18_24_42/0.1)] bg-white dark:border-white/10 dark:bg-white/[0.06]'
      )}
      style={box}
    >
      <Logo id={id} size={own ? size : size * 0.72} />
    </span>
  );
}

/** A tool's logo, by the id of its connector. On a tile, or bare when it is as small as text. */
export function ToolLogo({ id, name, size = 32 }: { id: string; name: string; size?: number }) {
  return <LogoTile id={toolLogo(id)} name={name} size={size} />;
}

/** A plan's logo, by T3's driver or profile id. On a tile, or bare when it is as small as text. */
export function PlanLogo({ driver, name, size = 32 }: { driver: string; name: string; size?: number }) {
  return <LogoTile id={planLogo(driver)} name={name} size={size} />;
}
