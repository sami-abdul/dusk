import type { ToolId } from '@dusk/shared';
import antigravity from './files/antigravity.svg';
import claude from './files/claude.svg';
import cursor from './files/cursor.svg';
import cursorDark from './files/cursor-dark.svg';
import fx from './files/fx.svg';
import fxDark from './files/fx-dark.svg';
import gemini from './files/gemini.svg';
import github from './files/github.svg';
import githubDark from './files/github-dark.svg';
import gitlab from './files/gitlab.svg';
import gmail from './files/gmail.svg';
import grok from './files/grok.svg';
import grokDark from './files/grok-dark.svg';
import jira from './files/jira.svg';
import kiro from './files/kiro.svg';
import linear from './files/linear.svg';
import linearDark from './files/linear-dark.svg';
import missive from './files/missive.svg';
import missiveDark from './files/missive-dark.svg';
import muse from './files/muse.svg';
import openai from './files/openai.svg';
import openaiDark from './files/openai-dark.svg';
import opencode from './files/opencode.svg';
import opencodeDark from './files/opencode-dark.svg';
import outlook from './files/outlook.svg';
import pi from './files/pi.svg';
import piDark from './files/pi-dark.svg';
import plane from './files/plane.svg';
import planeDark from './files/plane-dark.svg';
import slack from './files/slack.svg';
import whatsapp from './files/whatsapp.svg';
import zohoMail from './files/zoho-mail.svg';

/** One company's logo file and how it is drawn. Where each file comes from: SOURCES.md. */
export interface Mark {
  file: string;
  /** The company's file for dark screens, when it has one. */
  dark?: string;
  /** How much of the file's longer side the mark fills. The rest is clear space that belongs to it. */
  fills: number;
  /** How large the mark is drawn, so that a thin one, a wide one and a solid one look alike in size. */
  scale: number;
  /** The file is a tile with the mark on it, so it takes the place of the tile drawn here. */
  tile?: true;
}

export type LogoId =
  | 'antigravity' | 'claude' | 'cursor' | 'fx' | 'gemini' | 'github' | 'gitlab' | 'gmail' | 'grok' | 'jira' | 'kiro'
  | 'linear' | 'missive' | 'muse' | 'openai' | 'opencode' | 'outlook' | 'pi' | 'plane' | 'slack' | 'whatsapp' | 'zoho-mail';

export const MARKS: Readonly<Record<LogoId, Mark>> = {
  github: { file: github, dark: githubDark, fills: 1, scale: 0.83 },
  gitlab: { file: gitlab, fills: 0.41, scale: 0.92 },
  linear: { file: linear, dark: linearDark, fills: 1, scale: 0.78 },
  plane: { file: plane, dark: planeDark, fills: 1, scale: 0.94 },
  jira: { file: jira, fills: 1, scale: 1, tile: true },
  slack: { file: slack, fills: 1, scale: 0.81 },
  whatsapp: { file: whatsapp, fills: 1, scale: 0.89 },
  missive: { file: missive, dark: missiveDark, fills: 1, scale: 1 },
  outlook: { file: outlook, fills: 0.79, scale: 1 },
  gmail: { file: gmail, fills: 0.92, scale: 0.86 },
  'zoho-mail': { file: zohoMail, fills: 0.98, scale: 0.86 },

  claude: { file: claude, fills: 1, scale: 0.92 },
  openai: { file: openai, dark: openaiDark, fills: 0.5, scale: 0.9 },
  gemini: { file: gemini, fills: 0.92, scale: 0.95 },
  antigravity: { file: antigravity, fills: 0.86, scale: 0.94 },
  cursor: { file: cursor, dark: cursorDark, fills: 1, scale: 0.88 },
  opencode: { file: opencode, dark: opencodeDark, fills: 1, scale: 0.8 },
  grok: { file: grok, dark: grokDark, fills: 1, scale: 0.86 },
  fx: { file: fx, dark: fxDark, fills: 1, scale: 0.86 },
  kiro: { file: kiro, fills: 1, scale: 1, tile: true },
  muse: { file: muse, fills: 1, scale: 1 },
  pi: { file: pi, dark: piDark, fills: 1, scale: 0.72 },
};

const TOOL_LOGOS: Readonly<Record<ToolId, LogoId>> = {
  github: 'github',
  gitlab: 'gitlab',
  linear: 'linear',
  plane: 'plane',
  jira: 'jira',
  slack: 'slack',
  whatsapp: 'whatsapp',
  missive: 'missive',
  'outlook-zoho': 'outlook',
  'zoho-mail': 'zoho-mail',
  gmail: 'gmail',
};

/** The logo of a tool, by the id its connection is stored under. */
export function toolLogo(id: string): LogoId | null {
  return Object.hasOwn(TOOL_LOGOS, id) ? TOOL_LOGOS[id as ToolId] : null;
}

/** The plans T3 runs, by the name of T3's driver, and the shorter names older installs keep. */
const PLAN_LOGOS: ReadonlyMap<string, LogoId> = new Map<string, LogoId>([
  ['claudeagent', 'claude'], ['claude', 'claude'], ['codex', 'openai'], ['openai', 'openai'], ['gemini', 'gemini'],
  ['antigravity', 'antigravity'], ['cursor', 'cursor'], ['opencode', 'opencode'], ['grok', 'grok'],
  ['fx', 'fx'], ['kiro', 'kiro'], ['muse', 'muse'], ['pi', 'pi'],
]);

/** The logo of a plan, by T3's driver or by the id of one of its profiles, such as `codex_2`. */
export function planLogo(driver: string): LogoId | null {
  const name = /^[a-z]+/.exec(driver.toLowerCase())?.[0] ?? '';
  return PLAN_LOGOS.get(name) ?? null;
}
