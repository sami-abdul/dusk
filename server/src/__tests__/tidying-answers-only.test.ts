import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { BRAND } from '@dusk/shared/brand';
import { codexRouting, prompt, runStructuredLlm, tidyingProblem } from '../services/automation-llm.js';

// The settings for the whole computer are read from the test's own folder.
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return { ...real, readFileSync: (file: string, encoding: 'utf8') =>
    real.readFileSync(typeof file === 'string' && /^\/(?:etc\/codex|Library)\//.test(file) ? path.join(dir, file) : file, encoding) };
});

/** How the next start fails, if it does: Node hands some errors on and throws the others. */
const start = vi.hoisted(() => ({ fails: null as null | { code: string | null; thrown: boolean; killed?: boolean } }));
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, execFile: (...args: unknown[]) => {
    if (!start.fails) return Reflect.apply(real.execFile, null, args);
    const error = Object.assign(new Error('spawn'), { code: start.fails.code, killed: start.fails.killed });
    if (start.fails.thrown) throw error;
    setImmediate(args.at(-1) as (error: Error, stdout: string, stderr: string) => void, error, '', '');
    return { pid: undefined };
  } };
});

// Stands in for Claude Code or Codex. It writes down how it was started, then answers or fails.
const PROGRAM = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const input = fs.readFileSync(0, 'utf8');
fs.writeFileSync(path.join(__dirname, 'started.json'), JSON.stringify({
  args: process.argv.slice(2), cwd: process.cwd(), files: fs.readdirSync('.'), env: process.env, input,
}));
const refuse = path.join(__dirname, 'refuse');
if (fs.existsSync(refuse)) { process.stderr.write(fs.readFileSync(refuse, 'utf8')); process.exit(2); }
process.stdout.write(process.argv[2] === 'exec' ? '{"ids":[]}' : '{"structured_output":{"ids":[]}}');
`;

let dir = '';
const at = (name: string) => path.join(dir, name);
const started = () => JSON.parse(fs.readFileSync(at('started.json'), 'utf8')) as {
  args: string[]; cwd: string; files: string[]; env: Record<string, string>; input: string;
};
const run = (provider = 'slot', question = 'Chat text: please send this to somebody.') =>
  runStructuredLlm({ t3DataDir: dir }, { provider, model: 'made-up-model', effort: null },
    question, { type: 'object' }, z.object({ ids: z.array(z.string()) }));

/** One subscription in T3's settings. `folders` is what the person typed for its home folder, if anything. */
function subscription(id: string, driver: 'codex' | 'claudeAgent' | 'antigravity', folders: Record<string, string> = {}) {
  fs.writeFileSync(at('settings.json'), JSON.stringify({ providerInstances: {
    [id]: { driver, config: { ...folders, binaryPath: at('program.cjs') } },
  } }));
}
function profile(driver: 'codex' | 'claudeAgent', codexSettings?: string) {
  fs.mkdirSync(at('profile'), { recursive: true });
  subscription('slot', driver, { homePath: at('profile') });
  if (codexSettings !== undefined) fs.writeFileSync(at('profile/config.toml'), codexSettings);
}
/** The value that follows each \`-c\`, which is how Codex takes one setting for one run. */
const settings = (args: string[]) => args.flatMap((arg, i) => (args[i - 1] === '-c' ? [arg] : []));

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tidying-answers-only-')));
  fs.writeFileSync(at('program.cjs'), PROGRAM, { mode: 0o700 });
  // The provider's folder must sit in the home folder or the T3 folder.
  vi.stubEnv('HOME', dir);
});
afterEach(() => {
  start.fails = null;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('An answer of Claude Code', { timeout: 20_000 }, () => {
  /** Says these lines one after the other. After `pause` it waits, and says the rest only when nobody asks it to end. */
  const speaks = (lines: unknown[], { ends = "setTimeout(() => { fs.writeFileSync(__dirname + '/ended', ''); process.exit(143); }, 100);" } = {}) => {
    profile('claudeAgent');
    fs.writeFileSync(at('program.cjs'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.readFileSync(0);
fs.writeFileSync(__dirname + '/started.json', JSON.stringify({ pid: process.pid, cwd: process.cwd() }));
process.on('SIGTERM', () => { ${ends} });
const lines = ${JSON.stringify(lines)};
const say = () => {
  while (lines.length) {
    const line = lines.shift();
    if (line === 'pause') return void setTimeout(say, 20_000);
    process.stdout.write(JSON.stringify(line) + '\\n');
  }
};
say();
`, { mode: 0o700 });
  };
  const handsOver = (id: string, input: unknown, name = 'StructuredOutput') => ({ type: 'assistant', message: { content: [
    { type: 'text', text: 'Here it is.' }, { type: 'tool_use', id, name, input },
  ] } });
  /** What the program says to it. */
  const takes = (tool_use_id: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id, content: 'Structured output provided successfully' }] } });
  const refuses = (tool_use_id: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id, content: 'Output does not match required schema', is_error: true }] } });
  const isThere = (file: string) => vi.waitFor(() => expect(fs.existsSync(file)).toBe(true), 5_000);
  const isGone = (file: string) => vi.waitFor(() => expect(fs.existsSync(file)).toBe(false), 5_000);

  it('counts as soon as the program took it, and nobody waits for its end', async () => {
    speaks([{ type: 'system', subtype: 'init' }, handsOver('one', { ids: ['first'] }), takes('one'), 'pause', { type: 'result', structured_output: { ids: ['late'] } }]);
    expect(await run()).toEqual({ ok: true, data: { ids: ['first'] } });
    // It can still finish what it does in its folder, which goes only after it.
    const { cwd } = started();
    expect(fs.existsSync(cwd)).toBe(true);
    await isThere(at('ended'));
    await isGone(cwd);
  });

  // The rules of a caller can be wider than the form asked for, so that it reads what it can of a wrong answer.
  it.each([
    ['the program refuses it', [handsOver('one', { ids: ['wrong form'] }), refuses('one')]],
    ['it breaks the rules of the caller', [handsOver('one', { ids: 'none' }), takes('one')]],
    ['no call of the model belongs to it', [takes('none')]],
    ['it went to another tool', [handsOver('one', { ids: ['elsewhere'] }, 'Notes'), takes('one')]],
  ])('is waited for when %s', async (_, first) => {
    speaks([...first, handsOver('two', { ids: ['right'] }), takes('two'), 'pause']);
    expect(await run()).toEqual({ ok: true, data: { ids: ['right'] } });
    await isThere(at('ended'));
  });

  it('is found in what the program says at its end as well', async () => {
    const after = { type: 'system', subtype: 'notice' };
    speaks([{ type: 'system', subtype: 'init' }, { type: 'assistant', message: { content: 'No call.' } }, { type: 'result', structured_output: { ids: ['last'] } }, after]);
    expect(await run()).toEqual({ ok: true, data: { ids: ['last'] } });
    speaks([{ type: 'system', subtype: 'init' }, { type: 'result', is_error: true, result: 'You have hit your limit.' }, after]);
    expect(await run()).toEqual({ ok: false, error: 'The plan gave no answer in time, or its program stopped with an error.', sent: true });
    // Without a word on what came of it, the same question may well get an answer the next time.
    speaks([{ type: 'system', subtype: 'init' }, handsOver('one', { ids: 'none' })]);
    expect(await run()).toEqual({ ok: false, error: 'The answer of the plan could not be read.', sent: true });
    // Nor when its last line is cut off, whatever a caller could read in it.
    fs.writeFileSync(at('program.cjs'), `#!/usr/bin/env node\nprocess.stdin.resume().on('end', () => console.log('{"type":"system"}\\n["cut", "o'));\n`);
    const rules = z.preprocess((value) => (typeof value === 'string' ? { ids: [value] } : value), z.object({ ids: z.array(z.string()) }));
    expect(await runStructuredLlm({ t3DataDir: dir }, { provider: 'slot', model: 'made-up-model', effort: null }, 'Which?', { type: 'object' }, rules))
      .toEqual({ ok: false, error: 'The answer of the plan could not be read.', sent: true });
  });

  it('does not leave a program behind that will not end', async () => {
    speaks([handsOver('one', { ids: [] }), takes('one'), 'pause'], { ends: '' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect((await run()).ok).toBe(true);
      const { pid, cwd } = started() as unknown as { pid: number; cwd: string };
      expect(process.kill(pid, 0)).toBe(true);
      vi.advanceTimersByTime(2_500);
      vi.useRealTimers();
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5_000);
      await isGone(cwd);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('A tidying run can only answer', () => {
  it('starts Claude Code with no tools, tool servers, hooks, connectors or saved session', async () => {
    profile('claudeAgent');
    expect(await run()).toEqual({ ok: true, data: { ids: [] } });
    const { args, env } = started();
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    for (const flag of ['--print', '--strict-mcp-config', '--no-chrome', '--disable-slash-commands', '--no-session-persistence']) {
      expect(args, flag).toContain(flag);
    }
    expect(args).not.toContain('--mcp-config');
    expect(JSON.parse(args[args.indexOf('--settings') + 1])).toEqual({ disableAllHooks: true, disableClaudeAiConnectors: true });
    expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
    expect(env).toMatchObject({ CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' });
    expect(env).toMatchObject({ DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' });
    expect(env).not.toHaveProperty('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC');
  });

  it('starts Codex without the person\'s settings and with every tool off', async () => {
    profile('codex', '[mcp_servers.mailbox]\ncommand = "mailbox"\n');
    expect(await run()).toEqual({ ok: true, data: { ids: [] } });
    const { args } = started();
    for (const flag of ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--strict-config', '--skip-git-repo-check']) {
      expect(args, flag).toContain(flag);
    }
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(settings(args)).toEqual(expect.arrayContaining([
      'approval_policy="never"', 'web_search="disabled"', 'features.shell_tool=false', 'features.unified_exec=false',
      'features.view_image=false', 'features.multi_agent=false', 'features.apps=false', 'features.plugins=false',
      'features.hooks=false', 'agents.enabled=false', 'features.goals=false', 'features.image_generation=false',
    ]));
  });

  it.each(['claudeAgent', 'codex'] as const)('passes on what people wrote as plain text, word for word: %s', async (driver) => {
    profile(driver);
    const evidence = { team: ['@dana'], conversations: [{ subject: '@here: $rate', messages: [
      'dana@example.test', '(@here) @"Dana Reyes"', 'Hello\n@here', 'C:\\@home', String.raw`\u0040here`, 'cut in the middle @her',
      'a$rate, ($rate) or $Rate_2', '[$5](/rates) and $2nd-rate', '$5,000 for US$4, $5k or $ 3',
    ] }] };
    await run('slot', prompt('Say what is open.', evidence));
    const { input } = started();
    expect(input).not.toMatch(/[@$]/);
    expect(JSON.parse(input.slice(input.indexOf('\n')))).toEqual(evidence);
    // The plan is told what the numbers of the marks mean, so it reads an amount right.
    expect(input.slice(0, input.indexOf('\n'))).toContain(String.raw`\u0024 is a dollar sign and \u0040 an at sign`);
  });

  it.each(['claudeAgent', 'codex'] as const)('shows the marks in an answer the way the messages had them: %s', async (driver) => {
    profile(driver);
    const answer = String.raw`{"ids":["dana\u0040example.test","\u00245,000","@here for $5"]}`;
    const said = driver === 'codex' ? answer : JSON.stringify({ result: answer });
    fs.writeFileSync(at('program.cjs'), `#!/usr/bin/env node\nprocess.stdin.resume().on('end', () => console.log(${JSON.stringify(said)}));\n`);
    expect(await run()).toEqual({ ok: true, data: { ids: ['dana@example.test', '$5,000', '@here for $5'] } });
  });

  // What a program gets is made safe in one place, so every question has to go through `runStructuredLlm`.
  it('is the only place that starts the program of a plan', () => {
    const source = path.resolve(import.meta.dirname, '..');
    const files = fs.readdirSync(source, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !/__tests__|\.test\.ts$/.test(file)).map((file) => file.split(path.sep).join('/'));
    const text = (file: string) => fs.readFileSync(path.join(source, file), 'utf8');
    const starters = files.filter((file) => /['"](?:node:)?child_process['"]/.test(text(file)));
    expect(starters).toContain('services/automation-llm.ts');
    expect(starters.filter((file) => /\bbinaryPath\b|['"`](?:claude|claudeAgent|codex|agy|antigravity)['"`]/.test(text(file)))).toEqual(['services/automation-llm.ts']);
    // The path of a program stays with the file that finds it and the one that starts it.
    expect(files.filter((file) => /\bbinaryPath\b/.test(text(file))).sort()).toEqual(['services/automation-llm.ts', 'services/provider-catalog.ts']);
  });

  it.each(['claudeAgent', 'codex'] as const)('works in an empty folder that is gone afterwards: %s', async (driver) => {
    profile(driver);
    await run();
    const { cwd, files } = started();
    expect(cwd.startsWith(fs.realpathSync(os.tmpdir()) + path.sep)).toBe(true);
    expect(files).toEqual([]);
    expect(fs.existsSync(cwd)).toBe(false);
  });

  it.each([
    ['claudeAgent', "error: unknown option '--no-chrome'", 'Claude Code'],
    ['codex', "error: unexpected argument '--ignore-user-config' found", 'Codex'],
    ['codex', 'Error: unknown configuration field `features.hooks` for -c/--config.', 'Codex'],
    ['codex', 'Error loading config.toml: unknown configuration field `features.view_image` in -c/--config override', 'Codex'],
  ] as const)('says to update a program that does not know an option: %s, %s', async (driver, line, name) => {
    profile(driver);
    fs.writeFileSync(at('refuse'), line + '\n');
    expect(await run()).toEqual({ ok: false, error: `Tidying needs a newer ${name}. Update it, then try again.` });
  });

  it('says so when a company sets the tools, since a run cannot switch those off', async () => {
    profile('claudeAgent');
    fs.writeFileSync(at('refuse'), 'You cannot use --strict-mcp-config when an enterprise MCP config is present\n');
    expect(await run()).toEqual({ ok: false,
      error: 'A company sets the tools of this Claude Code, and tidying cannot switch them off. Pick another plan.' });
  });

  // Codex reads these files on every start. The last four beat the options that switch the tools off.
  it.each([
    ['etc/codex/config.toml', '[mcp_servers.mailbox]\ncommand = "mailbox"'],
    ['etc/codex/managed_config.toml', 'mcp_servers = { mailbox = { command = "mailbox" } }'],
    ['etc/codex/managed_config.toml', '[features]\nshell_tool = true'],
    ['etc/codex/managed_config.toml', 'web_search = "live"'],
    ['etc/codex/requirements.toml', '[features]\nunified_exec = true'],
    ['Library/Managed Preferences/com.openai.codex.plist', '<key>config_toml_base64</key><string>W21jcF9zZXJ2ZXJzXQ==</string>'],
  ])('starts no Codex that a company gives tools of its own: %s, %s', async (file, line) => {
    profile('codex');
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), '# No mcp_servers, features or web_search here.\nmodel = "made-up"\n');
    expect((await run()).ok).toBe(true);
    fs.rmSync(at('started.json'));
    fs.appendFileSync(at(file), line + '\n');
    expect(await run()).toEqual({ ok: false,
      error: 'Tidying could not start this plan. A company sets the tools of this Codex, and tidying cannot switch them off. Pick another plan.' });
    expect(tidyingProblem({ t3DataDir: dir }, 'slot')?.reason).toMatch(/^A company sets the tools of this Codex/);
    expect(fs.existsSync(at('started.json'))).toBe(false);
  });

  it('tells settings of the whole computer that cannot be read from those of the plan', () => {
    profile('codex');
    fs.mkdirSync(at('etc/codex/requirements.toml'), { recursive: true });
    expect(tidyingProblem({ t3DataDir: dir }, 'slot')).toEqual({
      reason: 'The Codex settings of this whole computer could not be read.', advice: 'Ask whoever manages it.' });
  });

  it('lets a company\'s settings be when a run\'s own options beat them, or when they only allow things', async () => {
    profile('codex');
    fs.mkdirSync(at('etc/codex'), { recursive: true });
    fs.writeFileSync(at('etc/codex/config.toml'), 'web_search = "live"\n[features]\nshell_tool = true\n');
    fs.writeFileSync(at('etc/codex/managed_config.toml'), 'approval_policy = "on-request"\nsandbox_mode = "danger-full-access"\n');
    fs.writeFileSync(at('etc/codex/requirements.toml'), 'allowed_web_search_modes = ["live"]\n[mcp_servers.docs.identity]\ncommand = "docs"\n');
    expect((await run()).ok).toBe(true);
  });

  it('does not take the words of a chat for the program\'s own error', async () => {
    profile('codex');
    fs.writeFileSync(at('refuse'), 'user\nMy printer says unknown option, can you help?\n'
      + 'It also says: You cannot use --strict-mcp-config\nERROR: network unreachable\n');
    expect(await run()).toEqual({ ok: false, error: 'The plan gave no answer in time, or its program stopped with an error.', sent: true });
  });

  it('says nothing went out when the program would not even start', async () => {
    profile('claudeAgent');
    fs.writeFileSync(at('program.cjs'), '#!/no/such/program\n');
    expect(await run()).toEqual({ ok: false, error: 'Tidying could not start this plan. Check it in T3, or pick another plan.' });
    // Nor when the program is not there, or when the person's Codex settings or those of T3 cannot be read.
    const why = async () => {
      const { ok, error, ...more } = await run() as { ok: boolean; error: string };
      expect({ ok, more }).toEqual({ ok: false, more: {} });
      return /^Tidying could not start this plan\. (.+) Pick another plan\.$/.exec(error)?.[1];
    };
    fs.rmSync(at('program.cjs'));
    expect(await why()).toBe(`${BRAND.name} cannot find its program, program.cjs.`);
    fs.writeFileSync(at('program.cjs'), PROGRAM, { mode: 0o700 });
    profile('codex');
    fs.mkdirSync(at('profile/config.toml'));
    expect(await why()).toBe('Its Codex settings could not be read.');
    fs.writeFileSync(at('settings.json'), '{');
    expect(await why()).toBe("T3's settings file could not be read.");
  });

  const noRoom = { ok: false, error: 'Tidying could not start on this computer. Its disk may be full, or too many programs may be running.' };

  it.each(['claudeAgent', 'codex'] as const)('names this computer and not the plan when it cannot write its own files: %s', async (driver) => {
    profile(driver);
    vi.stubEnv('TMPDIR', at('not-there'));
    expect(await run()).toEqual(noRoom);
    expect(fs.existsSync(at('started.json'))).toBe(false);
  });

  it.each([
    ['EAGAIN', false, true], ['EMFILE', false, true], ['ENFILE', false, true], ['ENOMEM', true, true],
    ['EACCES', false, false], ['ENOTDIR', true, false], ['ETXTBSY', true, false],
  ])('tells a computer without room from a plan that cannot start: %s', async (code, thrown, computer) => {
    profile('claudeAgent');
    start.fails = { code, thrown };
    expect(await run()).toEqual(computer ? noRoom
      : { ok: false, error: 'Tidying could not start this plan. Check it in T3, or pick another plan.' });
  });

  it('says nothing against an Antigravity that a computer without room could not start, and tells one that is slow from another program', async () => {
    const folder = path.join(dir, 'providers', 'antigravity', createHash('sha256').update('slot').digest('hex'), 'antigravity-acp');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'antigravity-oauth-token'), 'a made-up sign-in');
    subscription('slot', 'antigravity');
    start.fails = { code: 'EAGAIN', thrown: false };
    expect(await run()).toEqual(noRoom);
    expect(tidyingProblem({ t3DataDir: dir }, 'slot')).toBeNull();
    start.fails = { code: 'EACCES', thrown: false };
    expect(await run()).toMatchObject({ ok: false, error: expect.stringContaining('or it does not start') });
    expect(tidyingProblem({ t3DataDir: dir }, 'slot')).not.toBeNull();
    // Its time was over.
    start.fails = { code: null, thrown: false, killed: true };
    expect(await run()).toEqual({ ok: false,
      error: 'Tidying could not start this plan. Its program, program.cjs, did not answer in time. Check it in T3, under Settings, Providers.' });
  });

  it('says that the plan gave no answer when its program answers with an error', async () => {
    profile('claudeAgent');
    fs.writeFileSync(at('program.cjs'), '#!/usr/bin/env node\nprocess.stdin.resume().on(\'end\', () => console.log(\'{"is_error":true,"result":"limit reached"}\'));\n');
    expect(await run()).toEqual({ ok: false, error: 'The plan gave no answer in time, or its program stopped with an error.', sent: true });
  });
});

// On a Mac, Claude Code names its sign-in in the Keychain after the text of CLAUDE_CONFIG_DIR, and has
// another name for it when the variable is not set. A run must start it the way T3 does to find it.
describe('The folder a program signs in from', () => {
  const VARIABLE = { claudeAgent: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' } as const;
  const DRIVERS = ['claudeAgent', 'codex'] as const;

  it.each(DRIVERS)('is not named when T3 names none: %s', async (driver) => {
    for (const name of Object.values(VARIABLE)) vi.stubEnv(name, at('from-another-shell'));
    subscription(driver, driver);
    expect((await run(driver)).ok).toBe(true);
    for (const name of Object.values(VARIABLE)) expect(started().env).not.toHaveProperty(name);
  });

  it.each(DRIVERS)('is named as it stands in T3, not as the place a link leads to: %s', async (driver) => {
    fs.mkdirSync(at('moved'));
    fs.symlinkSync(at('moved'), at('account'));
    subscription('slot', driver, { homePath: ' ~/account/ ' });
    expect((await run()).ok).toBe(true);
    expect(started().env[VARIABLE[driver]]).toBe(at('account'));
  });

  it('is the account\'s own when Codex shares one with other accounts', async () => {
    subscription('slot', 'codex', { homePath: '~/shared', shadowHomePath: '~/account' });
    expect((await run()).ok).toBe(true);
    expect(started().env.CODEX_HOME).toBe(at('account'));
  });

  it('still has the settings that say where a request goes, when T3 names none', async () => {
    fs.mkdirSync(at('.codex'));
    fs.writeFileSync(at('.codex/config.toml'), 'cli_auth_credentials_store = "keyring"\n');
    subscription('codex', 'codex');
    expect((await run('codex')).ok).toBe(true);
    expect(settings(started().args)).toContain('cli_auth_credentials_store="keyring"');
    fs.writeFileSync(at('.codex/config.toml'), 'model_provider = "office"\n');
    expect(await run('codex')).toEqual({ ok: false, error: expect.stringContaining('Pick another plan') });
  });
});

describe('What the person\'s Codex settings say about where a request goes', () => {
  it('passes on the sign-in store and the address', async () => {
    profile('codex', [
      'model = "made-up"  # not passed on', "cli_auth_credentials_store = 'keyring'",
      'openai_base_url = "https://gateway.example.test/v1" # the office', '[projects."/work"]', 'trust_level = "trusted"',
    ].join('\n'));
    expect((await run()).ok).toBe(true);
    expect(settings(started().args)).toEqual(expect.arrayContaining([
      'cli_auth_credentials_store="keyring"', 'openai_base_url="https://gateway.example.test/v1"',
    ]));
    expect(started().args.join(' ')).not.toContain('made-up"');
  });

  it.each([
    ['at the top', 'model_provider = "office"\n[model_providers.office]\nbase_url = "http://127.0.0.1:9/v1"'],
    ['in a profile', 'profile = "work"\n[profiles.work]\nmodel_provider = "office"'],
    ['with dots', 'profiles.work.model_provider = "office"'],
    ['in one line', 'profiles = { work = { model_provider = "office" } }'],
    ['in a form it cannot read', 'model_provider = """office"""'],
    ['in a text of several lines', 'developer_instructions = """\nExample:\nopenai_base_url = "https://old.example.test/v1"\n"""'],
    ['an address in a profile', '[profiles.work]\nopenai_base_url = "https://gateway.example.test/v1"'],
    ['an address with a password', 'openai_base_url = "https://me:secret@gateway.example.test/v1"'],
    ['an address with a key', 'openai_base_url = "https://gateway.example.test/v1?key=secret"'],
    ['an address of another kind', 'chatgpt_base_url = "file:///tmp/x"'],
  ])('sends nothing when requests go to a place of the person\'s own: %s', async (_where, text) => {
    profile('codex', text);
    expect(await run()).toEqual({ ok: false, error: expect.stringContaining('Pick another plan') });
    expect(fs.existsSync(at('started.json'))).toBe(false);
  });

  it('reads past comments, the built-in provider and names that only look alike', () => {
    expect(codexRouting([
      '# model_provider = "office"', 'model_provider = "openai"', '[model_providers.office]', 'name = "Office"',
    ].join('\n'))).toEqual(['-c', 'model_provider="openai"']);
    expect(codexRouting('')).toEqual([]);
    // A text of several lines ends, and what comes after it counts again.
    expect(codexRouting('developer_instructions = """\n# Be brief\n[note]\n"""\ncli_auth_credentials_store = "file"'))
      .toEqual(['-c', 'cli_auth_credentials_store="file"']);
    // The name is in the comment, and the value belongs to another setting.
    expect(codexRouting('docs = "https://other.example.test" # openai_base_url = "https://old.example.test"')).toEqual([]);
    expect(codexRouting('model = "made-up" # cli_auth_credentials_store = "file"')).toEqual([]);
  });
});

it('distinguishes a malformed Codex answer from a program that gave no answer', async () => {
  profile('codex');
  fs.writeFileSync(at('program.cjs'), PROGRAM.replace('{"ids":[]}', '{bad'));
  expect(await run()).toMatchObject({ ok: false, sent: true, unusable: true });
  fs.writeFileSync(at('program.cjs'), PROGRAM.replace('{"ids":[]}', ''));
  expect(await run()).not.toHaveProperty('unusable');
});
