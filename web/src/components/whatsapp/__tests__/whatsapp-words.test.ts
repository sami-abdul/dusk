import { describe, expect, it } from 'vitest';
import { WHATSAPP_MAC_STATES, type FullDiskAccessHelp, type WhatsAppMacState, type WhatsAppSelection } from '@dusk/shared/whatsapp';
import { afterRestartWords, onDuskMac, permissionSteps, restartWords, rowWords, stateWords, stillNoWords, type StepWords } from '../whatsapp-words';

const none: WhatsAppSelection = { allChats: false, chatIds: [] };
const three: WhatsAppSelection = { allChats: false, chatIds: ['1@s.whatsapp.net', '2@s.whatsapp.net', '3@g.us'] };
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/27.0 Safari/605.1.15';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X) AppleWebKit/605.1.15';

const terminal: FullDiskAccessHelp = {
  name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', kind: 'app', settingsUrl: 'x-apple.systempreferences:test', confirms: false, unlisted: false,
};
const node: FullDiskAccessHelp = { ...terminal, name: 'node', path: '/opt/node/bin/node', kind: 'program' };
const text = (steps: StepWords[]) => steps.flatMap((step) => [step.title, ...step.lines, step.button, step.again]).join('\n');
const ids = (steps: StepWords[]) => steps.map((step) => step.id);

describe('what the WhatsApp panel says', () => {
  const everything = WHATSAPP_MAC_STATES.flatMap((state) =>
    [none, three].flatMap((selection) => [true, false].flatMap((here) => [false, true].map((noChats) => ({
      state, here, selection, words: stateWords({ state, selection }, here, noChats),
    }))))
  );

  it('says in every state what is so, and offers at most one thing to press', () => {
    for (const { state, words } of everything) {
      expect(words.title, state).not.toBe('');
      // These are done on the Mac's own screen, or by the steps and the list below the words.
      const pressed = !['not_mac', 'asking', 'needs_full_disk_access', 'ready'].includes(state);
      if (pressed) expect(words.next, state).not.toBeNull();
    }
    expect(stateWords({ state: 'ready', selection: none }, true, true).next).toEqual({ text: 'Open WhatsApp', href: 'whatsapp://' });
  });

  it('never tells anyone to restart, and never calls Dusk a web app', () => {
    const all = [
      ...everything.map(({ words }) => [words.title, ...words.lines, words.next?.text ?? ''].join('\n')),
      ...[terminal, node, { ...node, unlisted: true }, { ...terminal, confirms: true }].flatMap((help) => [true, false].map((here) => text(permissionSteps(help, here)))),
    ].join('\n');
    expect(all).not.toMatch(/restart|web app/i);
    expect(all).not.toMatch(/[—()]/);
  });

  it('offers no link to the Mac, and does not call it "this Mac", on another device', () => {
    for (const { state, here, words } of everything) {
      if (here) continue;
      expect([words.title, ...words.lines].join('\n'), state).not.toMatch(/this Mac|your screen/);
      if (words.next && 'href' in words.next) expect.unreachable(`${state} links to ${words.next.href}`);
    }
  });

  it('speaks of a place elsewhere only on another device', () => {
    const said = (state: WhatsAppMacState, here: boolean) => stateWords({ state, selection: none }, here).lines.join('\n');
    expect(said('not_installed', true)).toContain('Install it and sign in');
    expect(said('not_installed', false)).toContain('Install it there and sign in');
    expect(said('not_connected', true)).toContain('macOS may ask whether you allow it. Press **Allow** then.');
    expect(said('not_connected', false)).toContain('macOS may ask on the Mac that runs Dusk whether you allow it. Press **Allow** there.');
    expect(said('needs_full_disk_access', true)).toContain('The permission covers all files on this Mac.');
    expect(said('needs_full_disk_access', false)).toContain('The permission covers all files there.');
  });

  it('says before anything is read that names come from the contacts, and of whom', () => {
    for (const here of [true, false]) {
      const said = stateWords({ state: 'not_connected', selection: none }, here).lines.join('\n');
      expect(said).toContain('reads only the chats you choose next.');
      expect(said).toContain("To name the people in them, it looks them up in WhatsApp's contacts, and reads your own number in its settings.");
    }
    // The connectors connect at the first press, so these are the first words there.
    expect(stateWords({ state: 'ready', selection: none }, true).lines)
      .toEqual(['Dusk can read WhatsApp now. It reads only what you choose here, the contacts of the people in it, and your own number.']);
  });

  it('asks for the sign-in, and does not say that WhatsApp was never opened, while it has no chats file', () => {
    for (const here of [true, false]) {
      const words = stateWords({ state: 'not_opened', selection: none }, here);
      expect(words.title).toBe(here ? 'Sign in to WhatsApp on this Mac' : 'Sign in to WhatsApp on the Mac that runs Dusk');
      expect([words.title, ...words.lines].join('\n')).not.toMatch(/not opened|never opened/);
    }
  });

  it('says that the choice is kept in every state that stops the reading', () => {
    for (const { state, selection, words } of everything) {
      if (selection !== three || ['not_mac', 'not_connected', 'asking', 'ready'].includes(state)) continue;
      expect(words.lines, state).toContain('The chats you chose are kept.');
    }
  });

  it('says how to update Dusk when WhatsApp keeps its chats in a new way', () => {
    const words = (here: boolean) => stateWords({ state: 'schema_mismatch', selection: three }, here);
    expect(words(true)).toMatchObject({ update: true, next: { text: 'Check now' } });
    expect(words(true).lines.at(-1)).toBe('To update Dusk, open a terminal and run this:');
    expect(words(false).lines.at(-1)).toBe('To update Dusk, open a terminal on the Mac that runs it and run this:');
  });

  it('tells a permission taken away from one never given', () => {
    const title = (selection: WhatsAppSelection) => stateWords({ state: 'needs_full_disk_access', selection }, true).title;
    expect(title(none)).toBe('Let Dusk read WhatsApp');
    expect(title(three)).toBe('macOS no longer lets Dusk read WhatsApp');
  });

  it('counts as on the Mac only on that Mac', () => {
    expect(onDuskMac('localhost', MAC)).toBe(true);
    expect(onDuskMac('127.0.0.1', MAC)).toBe(true);
    expect(onDuskMac('studio.example', MAC)).toBe(false);
    expect(onDuskMac('studio.example', IPHONE)).toBe(false);
    // A tunnel to the Mac from another computer.
    expect(onDuskMac('localhost', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/150.0')).toBe(false);
  });
});

describe('the steps to the permission', () => {
  it('copies the path before the settings open, and ends back in Dusk', () => {
    const steps = permissionSteps(terminal, true);
    expect(ids(steps)).toEqual(['copy', 'open', 'add', 'switch', 'back']);
    expect(steps.map((step) => step.button)).toEqual(['Copy path', 'Open System Settings', 'I added it', 'It is on', 'Check now']);
    expect(text(steps)).toContain('macOS knows Dusk as **Terminal**, because Dusk runs inside it.');
    expect(text(steps)).toContain('Then press **Open**.');
    expect(text(steps)).toContain('If macOS wants to quit Terminal, press **Later**.');
  });

  it('names the program that runs Dusk when no app does', () => {
    const steps = text(permissionSteps(node, true));
    expect(steps).toContain('macOS knows Dusk as **node**, the program that runs it.');
    expect(steps).toContain('Add node to the list');
    expect(steps).not.toContain('Later');
  });

  it('walks through the questions macOS 27.3 asks, before the switch', () => {
    const steps = permissionSteps({ ...terminal, confirms: true }, true);
    expect(ids(steps)).toEqual(['copy', 'open', 'add', 'confirm', 'switch', 'back']);
    const confirm = steps[3].lines.join('\n');
    expect(confirm).toContain('**Bypass System Protections**');
    expect(confirm).toContain('**Turn On Full Disk Access**');
    expect(confirm).toContain('press **Later**');
    expect(steps[4].lines.join('\n')).not.toContain('Later');
    // The question has a blue button that leads elsewhere, so the step before it already says where to look.
    expect(steps[2].lines).toContain('Then press **Add**. macOS asks you to confirm, and the next step shows how.');
  });

  it('does not have a person wait for a row that macOS 26.1 leaves out', () => {
    const step = permissionSteps({ ...node, unlisted: true }, true).find(({ id }) => id === 'switch')!;
    expect(step.title).toBe('Do not wait for node to show');
    expect(step.button).toBe('Go on');
    // The last step does not send them to a row or a switch that is not there.
    const last = [stillNoWords, restartWords, afterRestartWords].map((words) => words({ ...node, unlisted: true })).join('\n');
    expect(last).not.toMatch(/switch|Select/);
  });

  it('has nothing to copy or open on another device', () => {
    const steps = permissionSteps(terminal, false);
    expect(ids(steps)).toEqual(['open', 'add', 'switch', 'back']);
    expect(text(steps)).toContain('type the path below');
    expect(text(steps)).not.toMatch(/paste|Copy|browser/);
  });

  it('ends a line between keys pressed together only after "Command ⌘"', () => {
    expect(text(permissionSteps(terminal, true))).toContain('press **Command\u00a0⌘ Shift\u00a0⇧\u00a0G** together');
  });

  it('says what is left after a restart that did not help, for the program macOS lists', () => {
    expect(afterRestartWords(terminal)).toContain('Quit Terminal with **Command\u00a0⌘\u00a0Q**, open it again and run this in it:');
    expect(afterRestartWords(node)).toContain('Select it there and press **−**. Then add it again.');
  });
});

describe('the WhatsApp row in setup', () => {
  const row = (state: WhatsAppMacState, selection = none, connected = true, unsaved: number | 'all' | null = null) =>
    rowWords({ state, selection, connected }, true, unsaved);

  it('is connected only with chats chosen that Dusk can read', () => {
    expect(row('not_connected', none, false)).toMatchObject({ state: 'not_connected', pill: null, button: 'Connect' });
    expect(row('ready', three)).toMatchObject({ state: 'connected', pill: { text: 'Connected' }, line: '3 chats on this Mac' });
    expect(row('ready', { allChats: true, chatIds: [] })).toMatchObject({ state: 'connected', line: 'All chats on this Mac' });
    // Busy passes within moments, and Dusk keeps reading.
    expect(row('busy', three).state).toBe('connected');
  });

  it('says what is missing while it is not finished', () => {
    expect(row('ready')).toMatchObject({ state: 'not_connected', pill: { text: 'Not finished' }, line: 'Choose the chats Dusk reads', button: 'Finish' });
    expect(row('needs_full_disk_access')).toMatchObject({ pill: { text: 'Not finished' }, line: 'macOS wants your permission first' });
  });

  it('says so when Dusk can no longer read the chosen chats', () => {
    for (const state of ['needs_full_disk_access', 'not_installed', 'schema_mismatch', 'unreadable'] as const) {
      expect(row(state, three), state).toMatchObject({ state: 'sign_in_again', pill: { tone: 'high', text: 'Cannot read' }, button: 'See what to do' });
    }
  });

  it('does not hide picks that were not saved', () => {
    expect(row('ready', none, true, 1).line).toBe('1 chat picked, not saved yet');
    expect(row('ready', none, true, 4999).line).toBe('4,999 chats picked, not saved yet');
    expect(row('ready', three, true, 'all').line).toBe('All chats picked, not saved yet');
    expect(row('ready', three, true, 0).line).toBe('No chats picked, not saved yet');
  });
});
