import { existsSync, readFileSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * What a run on an Antigravity plan needs so that it can only answer. Antigravity has no option that leaves
 * the person's own set-up out, so a run gets a home folder of its own, where none of it is: no instructions,
 * skills, hooks, plugins or tool servers. In it lie an agent without tools and rules that refuse everything.
 * The first line the program writes says which agent and which rules it runs with, and only then it gets the
 * question. `automation-llm.ts` starts it.
 */

const AGENT = 'answer-only';
/**
 * `finish` hands over the answer in the form asked for. The program adds a tool that looks after its own commands
 * in the background, and there never are any, since nothing can start one.
 */
const AGENT_FILE = `---
name: ${AGENT}
description: Answers from the question alone.
tools: [finish]
excludeDefaultComponents: true
mainAgent: true
subagent: false
commandExecutionPolicy: off
---
You turn the text you are given into the JSON that is asked for.
`;
/** The second wall, in case a version gives an agent more tools than it names. */
const RULES = {
  toolPermission: 'strict',
  permissions: {
    deny: ['command', 'unsandboxed', 'read_file', 'write_file', 'read_url', 'execute_url', 'mcp'].map((kind) => `${kind}(*)`),
  },
  enableTerminalSandbox: true,
  disableSlashCommands: true,
  historySize: 0,
  // What the person would pay for beside the plan.
  useG1Credits: false,
};
/** Where the program keeps its own things in a home folder. */
const STATE = path.join('.gemini', 'antigravity-cli');

/** Rules of a company for the whole computer. They beat those of a run. */
const COMPANY_RULES = ['/etc/antigravity/admin_settings.json', '/Library/Application Support/Antigravity/admin_settings.json'];
export const companyRules = () => COMPANY_RULES.some((file) => existsSync(file));

/** The one T3 installed itself, if it did. T3 uses it while there is no `agy` on PATH. */
export function ownAntigravity(t3Home: string): string[] {
  const folder = path.join(t3Home, 'tools', 'antigravity-acp', `${process.platform}-${process.arch}`);
  try {
    const { releaseId } = record(JSON.parse(readFileSync(path.join(folder, 'active.json'), 'utf8')));
    // It becomes part of a path, so it has to be what T3 writes there.
    return typeof releaseId === 'string' && /^[a-f0-9]{64}$/.test(releaseId) ? [path.join(folder, 'versions', releaseId, 'antigravity')] : [];
  } catch {
    return [];
  }
}

/**
 * The first version that all of this was tried with. One before 1.5.27 writes a renewed sign-in into the file
 * itself, and so through the link into T3's own.
 */
export const OLDEST = [1, 5, 28];

/**
 * Whether a program will do, by its answer to `--version`. Null when that is no version, as with the editor
 * of the same name, which would open a window.
 */
export function isNewEnough(answer: string): boolean | null {
  const [, numbers, early] = /^v?(\d+\.\d+\.\d+)(-[\w.-]+)?$/.exec(answer.trim()) ?? [];
  if (!numbers) return null;
  const version = numbers.split('.').map(Number);
  const at = version.findIndex((part, i) => part !== OLDEST[i]);
  // An early build of a version comes before the version itself.
  return at < 0 ? !early : version[at] > OLDEST[at];
}

const SIGN_IN = 'antigravity-oauth-token';
const UNIFIED = `${SIGN_IN}-unified`;

/** The file with the sign-in T3 holds for a plan, found as T3 finds it, or null without one. Nothing here reads it. */
export function signInFile(profile: string, variables: Readonly<Record<string, string>>): string | null {
  const at = (name: string) => path.join(profile, 'antigravity-acp', name);
  const unified = ['', '1', 'true', 'on'].includes((variables.AGY_UNIFIED_LOGIN ?? '').trim().toLowerCase()) && existsSync(at(`${UNIFIED}-session`));
  const file = at(unified ? UNIFIED : SIGN_IN);
  return existsSync(file) ? file : null;
}

/** Variables that T3 takes out before it starts Antigravity, so one that a plan has never counts. */
const TAKEN_OUT = new Set([
  'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_CLOUD_QUOTA_PROJECT', 'GOOGLE_GENAI_USE_VERTEXAI', 'GCLOUD_PROJECT', 'CLOUDSDK_CORE_PROJECT', 'AGY_ACP_CCPA_PROJECT',
  'AGY_ACP_ENABLE_OAUTH', 'GEMINI_HOME', 'AGY_ACP_FORCE_FILE_STORAGE', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
  'AGY_CLI_DISABLE_AUTO_UPDATE', 'BROWSER', 'PYTHONUNBUFFERED', 'ELECTRON_RUN_AS_NODE', 'CHROME_CRASHPAD_PIPE_NAME',
]);
export const takenOut = (name: string) => TAKEN_OUT.has(name.toUpperCase());

/** The variables of a run in `home`, as T3 gives them to the program when it reads the usage of a plan. */
export function antigravityEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const real = env.HOME || os.homedir();
  const named = (name: string, usual: string) => env[name] || process.env[name] || usual;
  return {
    ...Object.fromEntries(Object.entries(env).filter(([name]) => !takenOut(name))),
    HOME: home,
    // A program that mise put on PATH looks for its version there, also where this computer has mise in another place.
    MISE_CONFIG_DIR: named('MISE_CONFIG_DIR', path.join(named('XDG_CONFIG_HOME', path.join(real, '.config')), 'mise')),
    MISE_DATA_DIR: named('MISE_DATA_DIR', path.join(named('XDG_DATA_HOME', path.join(real, '.local', 'share')), 'mise')),
    // The sign-in is the file in `home`, not one in the system's keychain, and no browser opens for it.
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_ACP_FORCE_FILE_STORAGE: '1',
    SSH_CONNECTION: env.SSH_CONNECTION || '127.0.0.1 0 127.0.0.1 0',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
  };
}

/** Puts the agent and the rules into the home folder of a run. */
export async function furnishHome(home: string): Promise<void> {
  const agents = path.join(home, '.gemini', 'config', 'agents');
  for (const folder of [agents, path.join(home, STATE)]) await mkdir(folder, { recursive: true });
  await writeFile(path.join(agents, `${AGENT}.md`), AGENT_FILE);
  await writeFile(path.join(home, STATE, 'settings.json'), JSON.stringify(RULES));
}

/** Lets a run use the sign-in. When the program renews it, its own file takes the place of the link, and T3's stays as it was. */
export async function linkSignIn(home: string, file: string): Promise<void> {
  const link = path.join(home, STATE, path.basename(file));
  await symlink(file, link);
  if (path.basename(file) === UNIFIED) await writeFile(`${link}-session`, '');
}

export const antigravityArgs = (schemaFile: string, model: string, effort: string | null) => [
  '--input-format', 'stream-json', '--output-format', 'stream-json', '--agent', AGENT, '--json-schema', schemaFile,
  '--model', model, ...(effort ? ['--effort', effort] : []),
];

/** The program leaves out the middle of a question of 192,000 bytes or more, and does not say so. */
export const LONGEST_QUESTION = 190_000;
export const antigravityQuestion = (text: string) => JSON.stringify({ event: 'user', message: { content: text } }) + '\n';

/**
 * An answer is there after three steps. While it has not the form asked for, or asks for a tool, the program
 * puts the whole question to the model again, two steps each time, and never gives up.
 */
const LAST_STEP = 10;

/** What to do after a line of the program: hand it the question, stop it, or read on. */
export function afterLine(line: string, asked: boolean): 'ask' | 'stop' | null {
  const said = event(line);
  if (!asked) {
    const { agent, permission_mode: rules } = record(said.init);
    return said.event === 'init' && agent === AGENT && rules === RULES.toolPermission ? 'ask' : 'stop';
  }
  return Number(record(said.step_update).step_index) > LAST_STEP ? 'stop' : null;
}

/** The answer, from the last line, in the shape in which Claude Code gives one. */
export function antigravityAnswer(output: string) {
  const { status, structured_output, response } = record(event(output.trimEnd().split('\n').at(-1)!).result);
  return { is_error: status !== 'SUCCESS', structured_output, result: response };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function event(line: string): Record<string, unknown> {
  try {
    return record(JSON.parse(line));
  } catch {
    return {};
  }
}
