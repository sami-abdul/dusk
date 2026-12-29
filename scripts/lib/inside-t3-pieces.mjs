/** What goes into T3 Code's interface, and where. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP, CODE } from './product.mjs';

/** The only file of T3's that changes. Each piece goes in after a text that stands there once. */
const SIDEBAR = 'apps/web/src/components/sidebar/SidebarChrome.tsx';
export const PIECES = [
  ['import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";\n',
    'import { COMPANION, CompanionMark } from "../companion";\n'],
  ['            onClick={handleSettingsClick}\n          />\n', `          <SidebarUtilityItem
            icon={<CompanionMark />}
            label={COMPANION}
            onClick={() => {
              closeMobileSidebar();
              void navigate({ to: "/companion" });
            }}
          />
`],
];
export const NEW_FILES = { 'companion.tsx': 'apps/web/src/components/companion.tsx', 'route.tsx': 'apps/web/src/routes/_chat.companion.tsx' };
/** All that differs from T3's source after a build. The last two are written by the build. */
export const OWN = [SIDEBAR, ...Object.values(NEW_FILES), 'apps/web/src/routeTree.gen.ts', 'apps/web/dist/'];

/** Puts the entry into T3's source. Returns why it does not fit, or null. */
export function putIn(source, words) {
  const sidebar = path.join(source, SIDEBAR);
  if (!fs.existsSync(sidebar)) return `${SIDEBAR} is gone`;
  let text = fs.readFileSync(sidebar, 'utf8');
  for (const [after, piece] of PIECES) {
    const parts = text.split(after);
    if (parts.length !== 2) return `${SIDEBAR} no longer has the place where the entry goes`;
    text = parts.join(after + piece);
  }
  for (const [name, target] of Object.entries(NEW_FILES)) {
    const file = path.join(source, target);
    if (fs.existsSync(file)) return `T3 Code has a file ${target} of its own now`;
    const filled = fs.readFileSync(path.join(CODE, 'scripts', 'inside-t3', name), 'utf8').replace(/@(NAME|ADDRESS|MARK)@/g, (_, word) => words[word]);
    fs.writeFileSync(file, filled);
  }
  fs.writeFileSync(sidebar, text);
  return null;
}

export async function wordsFor(about) {
  const url = typeof about === 'string' ? about : 'http://127.0.0.1:8470';
  const { renderLogoSvg } = await import(path.join(CODE, 'packages/shared/src/brand.ts'));
  return { NAME: APP, ADDRESS: url, MARK: `data:image/svg+xml;base64,${Buffer.from(renderLogoSvg()).toString('base64')}` };
}

/** Stands in until the pieces bring their own. */
export async function fingerprint() {
  const files = Object.keys(NEW_FILES).map((name) => fs.readFileSync(path.join(CODE, 'scripts', 'inside-t3', name), 'utf8'));
  return crypto.createHash('sha256').update(JSON.stringify([await wordsFor(''), PIECES, ...files])).digest('hex');
}
