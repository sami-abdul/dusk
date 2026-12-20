/**
 * The product's identity, in one place.
 *
 * "Dusk" is a working name. To rename the product, edit `BRAND` and build. The page title, install
 * manifest, service worker, notifications, server messages and every visible label read it.
 *
 * Internal identifiers keep the `command-inbox` name on purpose: browser storage keys, the session
 * cookie, the database file, `COMMAND_INBOX_*` variables and the service unit. Changing those would
 * sign people out and lose their unsent drafts.
 */

/** Reserved by RFC 2606, so a placeholder can never reach a real site. */
const PLACEHOLDER_ORIGIN = 'https://product.example';

export const BRAND = {
  name: 'Dusk',
  /** Used where space is tight, such as under a phone's home-screen icon. */
  shortName: 'Dusk',
  tagline: 'Every agent decision, in one calm inbox',
  description: 'A calm decision inbox over your T3 Code agents, connectors and messages.',
  platformNote: 'Built for T3 Code',

  /** Placeholders until the real pages exist. Read them with `brandLink`, which hides placeholders. */
  links: {
    website: `${PLACEHOLDER_ORIGIN}/`,
    docs: `${PLACEHOLDER_ORIGIN}/docs`,
    source: `${PLACEHOLDER_ORIGIN}/source`,
    support: `${PLACEHOLDER_ORIGIN}/support`,
    privacy: `${PLACEHOLDER_ORIGIN}/privacy`,
  },

  /**
   * Folders under `~/.config` that may hold the settings, in lookup order. On a rename, add the new
   * name at the end. Removing one would strand the settings of hosts that use it.
   */
  configDirNames: ['command-inbox', 'dusk'],

  /** The colours a caller needs outside CSS. They equal the tokens in `web/src/index.css`. */
  theme: {
    light: {
      canvas: '#F7F5F0',
      surface: '#FEFEFE',
      ink: '#12182A',
      brand: '#3F5F9A',
      violet: '#6B5BB5',
      urgent: '#EE6018',
    },
    dark: {
      canvas: '#1A1C1F',
      surface: '#24262A',
      ink: '#EDEEF0',
      brand: '#8FB2EA',
      violet: '#A99BE8',
      urgent: '#FF6B4A',
    },
  },

  /** The dusk sky behind full-page moments such as onboarding. `at` is a percentage. */
  scenic: {
    angleDeg: 165,
    light: [
      { color: '#6A85BC', at: 0 },
      { color: '#9FAED9', at: 28 },
      { color: '#E4B9B3', at: 60 },
      { color: '#F7CE9E', at: 85 },
      { color: '#E8A67D', at: 100 },
    ],
    dark: [
      { color: '#1E2542', at: 0 },
      { color: '#343763', at: 32 },
      { color: '#6E4B6E', at: 65 },
      { color: '#B86B5E', at: 90 },
      { color: '#D98E63', at: 100 },
    ],
  },

  /**
   * The sunset crescent: a disc with a conic gradient and an off-centre opening. Lengths are
   * fractions of the disc's width, taken from the approved 17px mark.
   */
  logo: {
    startDeg: 210,
    stops: ['#EE6018', '#F59E0B', '#8B5CF6', '#3F5F9A', '#EE6018'],
    opening: { cx: 0.5 + 2.5 / 17, cy: 0.5, r: 3.5 / 17 },
    glow: 'rgba(238, 96, 24, 0.35)',
  },
} as const;

export type BrandLink = keyof typeof BRAND.links;
export type BrandTheme = keyof typeof BRAND.theme;

export function isPlaceholderLink(url: string): boolean {
  return url === PLACEHOLDER_ORIGIN || url.startsWith(`${PLACEHOLDER_ORIGIN}/`);
}

/** The address to open, or null while it is still a placeholder. Show nothing for null. */
export function brandLink(link: BrandLink): string | null {
  const url: string = BRAND.links[link];
  return isPlaceholderLink(url) ? null : url;
}

/** The browser tab title, with the number of open cards in front when there are any. */
export function brandPageTitle(openCount = 0): string {
  return openCount > 0 ? `(${openCount}) ${BRAND.name}` : BRAND.name;
}

/** The dusk sky as a CSS `background` value. */
export function scenicGradient(theme: BrandTheme): string {
  const stops = BRAND.scenic[theme].map(({ color, at }) => `${color} ${at}%`).join(', ');
  return `linear-gradient(${BRAND.scenic.angleDeg}deg, ${stops})`;
}

/** The web app manifest that lets a phone or desktop install the app. */
export function buildWebManifest() {
  return {
    name: BRAND.name,
    short_name: BRAND.shortName,
    description: BRAND.description,
    start_url: '/',
    display: 'standalone',
    background_color: BRAND.theme.light.canvas,
    theme_color: BRAND.theme.light.canvas,
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  };
}

// ---- Logo drawing ----

/** The logo is drawn in a 100 by 100 box. */
export const LOGO_VIEW_BOX = 100;

export interface LogoWedge {
  points: string;
  fill: string;
}

function channel(hex: string, index: number): number {
  return Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
}

/** The gradient's colour at a fraction of a full turn, mixed in sRGB as CSS does. */
export function logoColorAt(turn: number): string {
  const { stops } = BRAND.logo;
  const position = (((turn % 1) + 1) % 1) * (stops.length - 1);
  const index = Math.min(Math.floor(position), stops.length - 2);
  const mix = position - index;
  const mixed = [0, 1, 2].map((i) =>
    Math.round(channel(stops[index], i) * (1 - mix) + channel(stops[index + 1], i) * mix)
      .toString(16)
      .padStart(2, '0')
  );
  return `#${mixed.join('')}`.toUpperCase();
}

/**
 * SVG has no conic gradient, so the disc is a fan of thin wedges. Draw them with
 * `shape-rendering="crispEdges"`: like a real gradient, every pixel then takes one colour. With
 * smoothing, wedges narrower than a pixel let the background shine through as a moire pattern.
 *
 * Each wedge reaches a little under the next one, and all of them reach past the disc. The caller cuts
 * the outline and the opening with `LOGO_CUTOUT`, which is smoothed as usual.
 */
export function logoWedges(count = 120): LogoWedge[] {
  const center = LOGO_VIEW_BOX / 2;
  const step = 360 / count;
  const reach = (center * 1.04) / Math.cos(((step * 1.5) / 2) * (Math.PI / 180));
  const point = (turnDeg: number) => {
    const rad = (BRAND.logo.startDeg + turnDeg) * (Math.PI / 180);
    return `${(center + reach * Math.sin(rad)).toFixed(2)},${(center - reach * Math.cos(rad)).toFixed(2)}`;
  };
  return Array.from({ length: count }, (_, i) => ({
    // The last wedge stops at the seam, so it never covers the first.
    points: `${center},${center} ${point(i * step)} ${point(Math.min((i + 1.5) * step, 360))}`,
    fill: logoColorAt((i + 0.5) / count),
  }));
}

/** The disc and its opening, in the logo's 100 by 100 box. */
export const LOGO_CUTOUT = {
  disc: { cx: LOGO_VIEW_BOX / 2, cy: LOGO_VIEW_BOX / 2, r: LOGO_VIEW_BOX / 2 },
  opening: {
    cx: Number((BRAND.logo.opening.cx * LOGO_VIEW_BOX).toFixed(2)),
    cy: Number((BRAND.logo.opening.cy * LOGO_VIEW_BOX).toFixed(2)),
    r: Number((BRAND.logo.opening.r * LOGO_VIEW_BOX).toFixed(2)),
  },
} as const;

function logoMarkup(wedges: number): string {
  const { disc, opening } = LOGO_CUTOUT;
  const fan = logoWedges(wedges).map((w) => `<polygon points="${w.points}" fill="${w.fill}"/>`).join('');
  return (
    `<mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="${LOGO_VIEW_BOX}" height="${LOGO_VIEW_BOX}">` +
    `<circle cx="${disc.cx}" cy="${disc.cy}" r="${disc.r}" fill="#fff"/>` +
    `<circle cx="${opening.cx}" cy="${opening.cy}" r="${opening.r}" fill="#000"/></mask>` +
    `<g mask="url(#cut)" shape-rendering="crispEdges">${fan}</g>`
  );
}

/** The bare mark, for the browser tab. The opening is a real hole, so it suits any tab colour. */
export function renderLogoSvg(wedges = 72): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${LOGO_VIEW_BOX} ${LOGO_VIEW_BOX}">` +
    `${logoMarkup(wedges)}</svg>\n`
  );
}

/** Share of the install icon's width that the mark fills. Phones may crop anything past 80%. */
export const APP_ICON_MARK_SCALE = 0.6;

/** The install icon: the mark on an opaque tile that fills the square, ready for a phone's own mask. */
export function renderAppIconSvg(size: number, wedges = 360): string {
  const mark = size * APP_ICON_MARK_SCALE;
  const inset = (size - mark) / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" fill="${BRAND.theme.light.canvas}"/>` +
    `<svg x="${inset}" y="${inset}" width="${mark}" height="${mark}" viewBox="0 0 ${LOGO_VIEW_BOX} ${LOGO_VIEW_BOX}">` +
    `${logoMarkup(wedges)}</svg></svg>\n`
  );
}
