import { describe, expect, it } from 'vitest';
import {
  APP_ICON_MARK_SCALE, BRAND, brandLink, brandPageTitle, buildWebManifest, isPlaceholderLink, LOGO_CUTOUT,
  logoColorAt, logoWedges, renderAppIconSvg, renderLogoSvg, scenicGradient, type BrandLink,
} from '../index.js';

describe('names and links', () => {
  it('puts the open count in front of the product name', () => {
    expect(brandPageTitle()).toBe(BRAND.name);
    expect(brandPageTitle(0)).toBe(BRAND.name);
    expect(brandPageTitle(3)).toBe(`(3) ${BRAND.name}`);
  });

  it('hides every link that is still a placeholder', () => {
    for (const link of Object.keys(BRAND.links) as BrandLink[]) {
      if (isPlaceholderLink(BRAND.links[link])) expect(brandLink(link)).toBeNull();
      else expect(brandLink(link)).toMatch(/^https:\/\//);
    }
    expect(isPlaceholderLink('https://product.example/docs')).toBe(true);
    expect(isPlaceholderLink('https://product.example.com/docs')).toBe(false);
  });

  it('keeps looking in the settings folder that existing hosts use first', () => {
    expect(BRAND.configDirNames[0]).toBe('command-inbox');
    expect(new Set(BRAND.configDirNames).size).toBe(BRAND.configDirNames.length);
  });
});

describe('install manifest', () => {
  it('takes its text and colours from the brand', () => {
    const manifest = buildWebManifest();
    expect(manifest).toMatchObject({
      name: BRAND.name, short_name: BRAND.shortName, description: BRAND.description,
      start_url: '/', display: 'standalone', theme_color: BRAND.theme.light.canvas,
    });
    expect(manifest.icons.map((icon) => icon.src)).toEqual(['/icon.svg', '/icon-192.png', '/icon-512.png']);
  });
});

/** Counts how many edges a ray to the right crosses. */
function isInside([x, y]: [number, number], corners: [number, number][]): boolean {
  let inside = false;
  corners.forEach(([ax, ay], i) => {
    const [bx, by] = corners[(i + 1) % corners.length];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  });
  return inside;
}

describe('sunset crescent', () => {
  it('walks the approved gradient and closes it without a seam', () => {
    const { stops } = BRAND.logo;
    stops.forEach((color, i) => expect(logoColorAt(i / (stops.length - 1))).toBe(color));
    expect(stops.at(-1)).toBe(stops[0]);
    // Halfway from #EE6018 to #F59E0B, as a CSS gradient mixes it.
    expect(logoColorAt(0.125)).toBe('#F27F12');
  });

  it('keeps the proportions of the approved 17px mark, with the opening inside the disc', () => {
    const { disc, opening } = LOGO_CUTOUT;
    expect(opening.r / disc.r).toBeCloseTo(3.5 / 8.5, 3);
    expect((opening.cx - disc.cx) / disc.r).toBeCloseTo(2.5 / 8.5, 3);
    expect(opening.cy).toBe(disc.cy);
    expect(opening.cx + opening.r).toBeLessThan(disc.cx + disc.r);
  });

  it.each([12, 72, 120, 360])('paints the gradient\'s colour at every angle with %i wedges, and leaves no gap', (count) => {
    const { disc } = LOGO_CUTOUT;
    const wedges = logoWedges(count).map(({ points, fill }) => ({
      fill, corners: points.split(' ').map((pair) => pair.split(',').map(Number) as [number, number]),
    }));
    expect(wedges).toHaveLength(count);
    const samples = count * 5;
    for (let i = 0; i < samples; i += 1) {
      const turn = (i + 0.5) / samples;
      const rad = (BRAND.logo.startDeg + turn * 360) * (Math.PI / 180);
      for (const radius of [disc.r * 0.12, disc.r]) {
        const at: [number, number] = [disc.cx + radius * Math.sin(rad), disc.cy - radius * Math.cos(rad)];
        const onTop = wedges.findLast(({ corners }) => isInside(at, corners));
        expect(onTop?.fill, `at ${turn} of a turn`).toBe(logoColorAt((Math.floor(turn * count) + 0.5) / count));
      }
    }
  });

  it('smooths the outline but not the edges between wedges', () => {
    for (const svg of [renderLogoSvg(), renderAppIconSvg(192)]) {
      expect(svg.match(/shape-rendering/g)).toHaveLength(1);
      expect(svg).toContain('<g mask="url(#cut)" shape-rendering="crispEdges"><polygon');
    }
  });

  it('draws the tab icon without a background and the install icon on an opaque tile', () => {
    expect(renderLogoSvg()).not.toContain('<rect');
    const icon = renderAppIconSvg(512);
    expect(icon).toContain(`<rect width="512" height="512" fill="${BRAND.theme.light.canvas}"/>`);
    // Phones may crop an icon to a circle that covers 80% of its width.
    expect(APP_ICON_MARK_SCALE).toBeLessThanOrEqual(0.8);
  });

  it('puts no text in an icon, so a rename never needs new artwork', () => {
    for (const svg of [renderLogoSvg(), renderAppIconSvg(192)]) {
      expect(svg).not.toMatch(/<text|<title/);
      expect(svg).not.toContain(BRAND.name);
    }
  });

  it('builds the scenic gradient for both themes', () => {
    expect(scenicGradient('light')).toBe(
      'linear-gradient(165deg, #6A85BC 0%, #9FAED9 28%, #E4B9B3 60%, #F7CE9E 85%, #E8A67D 100%)'
    );
    expect(scenicGradient('dark')).toMatch(/^linear-gradient\(165deg, #1E2542 0%/);
  });
});
