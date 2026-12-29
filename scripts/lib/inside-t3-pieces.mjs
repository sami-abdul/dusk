/** What goes into T3 Code's interface, and where. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MODELS_FILE, withoutModels } from './inside-t3-models.mjs';
import { APP, CODE } from './product.mjs';
import { readJson } from './versions.mjs';

const WEB = 'apps/web/';
const SRC = `${WEB}src/`;
const SIDEBAR = `${SRC}components/sidebar/SidebarChrome.tsx`;
const BRANDING = `${SRC}branding.ts`;
/** The pages without a side bar, such as the one that pairs a device. */
const ALONE = `${SRC}components/ui/standalone-page.tsx`;
const PALETTE = `${SRC}components/CommandPalette.tsx`;
const CARD = `${SRC}components/wrapped/shareCard.ts`;
const ABOUT = `${SRC}routes/_chat.settings.about.tsx`;
const START = `${WEB}index.html`;

/**
 * The places in T3's own files. `at` stands there once, and `put` takes its place. The `extra` ones of a file are
 * left out where one of them does not fit. Without any other the interface would have no entry, or T3's name on it.
 */
export const PIECES = [
  { what: 'the entry', file: SIDEBAR, at: 'import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";\n',
    put: (at) => `${at}import { CompanionEntry } from "../companion";\n` },
  { what: 'the entry', file: SIDEBAR, at: '            onClick={handleSettingsClick}\n          />\n',
    put: (at) => `${at}          <CompanionEntry item={SidebarUtilityItem} leave={closeMobileSidebar} />\n` },
  { what: 'the name', file: SIDEBAR, at: 'aria-label={gt`T3 Code home`}', put: () => 'aria-label="@NAME@ home"' },
  { what: 'the name', file: SIDEBAR, at: '{"Code"}', put: () => '{"@NAME@"}' },
  { what: 'the name', file: BRANDING, at: '  return window.desktopBridge?.getAppBranding() ?? null;\n',
    put: () => `  const branding = window.desktopBridge?.getAppBranding();
  if (!branding) return null;
  const baseName = "@NAME@";
  return { ...branding, baseName, displayName: formatAppDisplayName({ baseName, stageLabel: branding.stageLabel }) };
` },
  { what: 'the name', file: BRANDING, at: '?? "T3 Code"', put: () => '?? "@NAME@"' },
  { what: 'the name', file: ALONE, at: 'role="img" aria-label="T3 Code"', put: () => 'role="img" aria-label="@NAME@"' },
  { what: 'the name', file: ALONE, at: '>Code</span>', put: () => '>@NAME@</span>' },
  { what: 'the name', file: START, at: 'if (desktopDisplayName) document.title = desktopDisplayName;', put: () => 'document.title = "@NAME@";' },
  // T3's build writes its own name into a title without an attribute.
  { what: 'the name', file: START, at: '<title>T3 Code</title>', put: () => '<title data-name="@NAME@">@NAME@</title>' },
  { what: 'the first screen', file: START, at: '<div id="boot-shell-card" aria-label="T3 Code splash screen">',
    put: () => `<p style="position: fixed; right: 24px; bottom: 24px; left: 24px; margin: 0; text-align: center; font: 12px system-ui; opacity: 0.7">
          @NAME@ is unofficial and not affiliated with T3 Tools, Inc.
        </p>
        <div id="boot-shell-card" aria-label="@NAME@ splash screen">` },
  { what: 'the first screen', file: START, at: 'src="/apple-touch-icon.png" alt="T3 Code"', put: () => 'src="/companion.svg" alt="@NAME@"' },
  { what: 'the line in Settings', file: ABOUT, at: 'component: AboutSettingsPanel', put: () => 'component: About' },
  { what: 'the line in Settings', file: ABOUT, at: '\nexport const Route', put: (at) => `import { CompanionNote } from "../components/companion";

function About() {
  return (
    <>
      <AboutSettingsPanel />
      <CompanionNote />
    </>
  );
}
${at}` },
  { extra: true, file: CARD, at: 'nameBase, "Code", nameSize', put: () => 'nameBase, "@NAME@", nameSize' },
  { extra: true, file: PALETTE, at: 'import { Button } from "./ui/button";\n', put: (at) => `${at}import { CompanionMark, openCompanion } from "./companion";\n` },
  { extra: true, file: PALETTE, at: '\n  if (workflowsReachable) {\n    actionItems.push({\n', put: (at) => `
  actionItems.push({
    kind: "action",
    value: "action:companion",
    searchTerms: ["@NAME@", "inbox", "requests", "waiting"],
    title: "Open @NAME@",
    icon: <CompanionMark />,
    run: async () => openCompanion(),
  });
${at}` },
];

/** Files of ours at a place where T3 has none, and in the place of T3's. */
export const NEW_FILES = {
  'companion.tsx': `${SRC}components/companion.tsx`, 'companion-link.ts': `${SRC}components/companion-link.ts`,
  'route.tsx': `${SRC}routes/_chat.companion.tsx`, 'companion.svg': `${WEB}public/companion.svg`,
};
const IN_PLACE = {
  'T3Wordmark.tsx': `${SRC}components/T3Wordmark.tsx`, 'T3AppIcon.tsx': `${SRC}components/T3AppIcon.tsx`,
  't3WordmarkPath.ts': `${SRC}components/t3WordmarkPath.ts`,
  'manifest.webmanifest': `${WEB}public/manifest.webmanifest`,
  'favicon.ico': `${WEB}public/favicon.ico`, 'icons/16.png': `${WEB}public/favicon-16x16.png`, 'icons/32.png': `${WEB}public/favicon-32x32.png`,
  'icons/180.png': `${WEB}public/apple-touch-icon.png`, 'icons/192.png': `${WEB}public/icon-192x192.png`, 'icons/512.png': `${WEB}public/icon-512x512.png`,
};
/** Not in every version. An older T3 has the drawing in its wordmark alone. */
const NEWER = IN_PLACE['t3WordmarkPath.ts'];
/** T3's files that change. */
export const CHANGED = [...new Set(PIECES.map(({ file }) => file)), ...Object.values(IN_PLACE)];
/** All that differs from T3's source after a build. The last two are written by the build. */
export const OWN = [...CHANGED, MODELS_FILE, ...Object.values(NEW_FILES), `${SRC}routeTree.gen.ts`, `${WEB}dist/`];

const brand = await import(path.join(CODE, 'packages/shared/src/brand.ts'));
/** An icon file that holds one picture of 48 by 48. */
function icoOf(png) {
  const head = Buffer.alloc(22);
  for (const [value, at] of [[1, 2], [1, 4], [1, 10], [32, 12]]) head.writeUInt16LE(value, at);
  head.set([48, 48], 6);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(head.length, 18);
  return Buffer.concat([head, png]);
}
/** The outline of the logo, 56 across in the middle of the box of T3's. The opening goes the other way round. */
function markPath() {
  const { disc, opening } = brand.LOGO_CUTOUT;
  const short = (value) => Number(value.toFixed(2));
  const circle = ({ cx, cy, r }, way) => {
    const [x, y, radius] = [34.73 + cx * 0.56, 37 + cy * 0.56, r * 0.56];
    const half = (to) => `A${short(radius)} ${short(radius)} 0 1 ${way} ${short(to)} ${short(y)}`;
    return `M${short(x - radius)} ${short(y)}${half(x + radius)}${half(x - radius)}Z`;
  };
  return circle(disc, 1) + circle(opening, 0);
}
/** One of our files, as it lies in the repository or as the name and the logo make it. */
function ownFile(name) {
  const at = (...parts) => fs.readFileSync(path.join(CODE, ...parts));
  if (name === 'companion.svg') return Buffer.from(brand.renderLogoSvg());
  if (name === 't3WordmarkPath.ts') return Buffer.from(at('scripts/inside-t3', name).toString().replace('@MARK@', markPath()));
  if (name === 'favicon.ico') return icoOf(at('scripts/inside-t3/icons/48.png'));
  if (['icons/192.png', 'icons/512.png'].includes(name)) return at('web/public', `icon-${path.basename(name)}`);
  if (name === 'manifest.webmanifest') {
    const { canvas } = brand.BRAND.theme.dark;
    return Buffer.from(`${JSON.stringify({
      id: '/', name: APP, short_name: APP, start_url: '/', scope: '/', display: 'standalone', background_color: canvas, theme_color: canvas,
      description: `${APP} is unofficial and not affiliated with, endorsed by or maintained by T3 Tools, Inc.`,
      icons: [['/favicon-32x32.png', 32], ['/apple-touch-icon.png', 180], ['/icon-192x192.png', 192], ['/icon-512x512.png', 512]]
        .map(([src, size]) => ({ src, sizes: `${size}x${size}`, type: 'image/png' })),
    }, null, 2)}\n`);
  }
  return at('scripts/inside-t3', name);
}
const files = { ...NEW_FILES, ...IN_PLACE };

/** T3's drawn logo, and the folder with its icons. */
const LOGO = /M33\.4509 93V47|assets\/(prod|nightly|dev)\//;
/** The first file of T3's interface that shows its logo and is not one that we replace. */
function logoLeft(root) {
  return fs.readdirSync(path.join(root, SRC), { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile() && /\.(tsx?|css|svg)$/.test(one.name) && !/\.test\./.test(one.name)).map((one) => path.join(one.parentPath, one.name))
    .find((file) => !Object.values(IN_PLACE).includes(path.relative(root, file)) && LOGO.test(fs.readFileSync(file, 'utf8')));
}

const source = readJson(path.join(CODE, 'package.json')).repository;

/** Tells whether a build has what we add today. T3's version and commit are not in it. */
export function fingerprint() {
  const hash = crypto.createHash('sha256').update(JSON.stringify([APP, source, PIECES.map((one) => [one.file, one.at, one.put(one.at), Boolean(one.extra)])]));
  for (const [name, target] of Object.entries(files)) hash.update(`\0${target}\0`).update(ownFile(name));
  hash.update(fs.readFileSync(new URL('./inside-t3-models.mjs', import.meta.url)));
  return hash.digest('hex');
}

/** What stands between two @ in the pieces and the files. */
export const wordsFor = ({ version, commit }) => ({ NAME: APP, VERSION: version, COMMIT: commit, PARTS: fingerprint(), SOURCE: source });

/** Puts all of it into T3's source, or nothing. Returns why it does not fit, or null. */
export function putIn(root, words) {
  const at = (file) => path.join(root, file);
  const filled = (text) => text.replace(/@(NAME|VERSION|COMMIT|PARTS|SOURCE)@/g, (_, word) => words[word]);
  const texts = new Map();
  const extra = PIECES.filter((one) => one.extra);
  const gone = CHANGED.find((file) => !fs.existsSync(at(file)) && file !== NEWER && !extra.some((one) => one.file === file));
  if (gone) return `${gone} is gone`;
  for (const { file } of PIECES) if (fs.existsSync(at(file))) texts.set(file, fs.readFileSync(at(file), 'utf8'));
  const own = Object.values(NEW_FILES).find((file) => fs.existsSync(at(file)));
  if (own) return `T3 Code has a file ${own} of its own now`;
  const fits = ({ file, at: place }) => texts.get(file)?.split(place).length === 2;
  const misfit = PIECES.find((one) => !one.extra && !fits(one));
  if (misfit) return `${misfit.file} no longer has the place where ${misfit.what} goes`;
  const logo = logoLeft(root);
  if (logo) return `T3's logo stands in ${path.relative(root, logo)} now`;
  const models = withoutModels(root);
  if (models.why) return models.why;
  const without = extra.filter((one) => !fits(one)).map((one) => one.file);
  for (const one of PIECES.filter(({ file }) => !without.includes(file))) {
    texts.set(one.file, texts.get(one.file).split(one.at).join(filled(one.put(one.at))));
  }
  for (const [file, text] of texts) fs.writeFileSync(at(file), text);
  models.leave();
  for (const [name, file] of Object.entries(files)) {
    const content = ownFile(name);
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), /\.tsx?$/.test(name) ? filled(content.toString()) : content);
  }
  return null;
}
