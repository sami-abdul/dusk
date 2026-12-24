import { act, Children, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { questionsMark, readQuestions, REPLY_MAX_CHARS, type CardQuestion, type T3Drafts } from '@dusk/shared';
import { installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { QuestionForm, ToldAnswers, type QuestionFormProps } from '@/components/inbox/QuestionForm';
import { ApiError } from '@/lib/api';
import { clearAllScopedDrafts, writeScopedDraft } from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';

// As in refused-answer.test.tsx: the suite runs under Node, so the form runs with its state on a root without a
// page, and the elements it returns are kept to read and to press.

const COLOUR = { id: 'colour', header: 'Colour', question: 'Which colour for the **header**?', options: [
  { label: 'Blue', description: 'Like the sea', preview: '`#00f`' }, { label: 'Green', description: 'Green', value: 'g-1' }] };
const PAGES = { id: 'pages', question: 'Which pages?', multiSelect: true, required: true, minSelections: 2, options: [
  { label: 'Home' }, { label: 'Prices' }, { label: 'About' }] };
const WHY = { id: 'why', question: 'Anything else?', required: false, options: [] };

const ask = (...raw: object[]): CardQuestion => {
  const questions = readQuestions(raw)!;
  return { requestId: 'request-1', mark: questionsMark('request-1', questions), questions };
};

let root: Root | undefined;
let view: ReactNode;
let sent: T3Drafts[];
let answer: () => Promise<unknown>;

async function open(question: CardQuestion, props: Partial<QuestionFormProps> = {}) {
  root ??= createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  const Pane = () => {
    const form = QuestionForm({ question, draftKey: 'draft', blocked: null, onSend: (drafts) => { sent.push(drafts); return answer(); }, ...props });
    expect(form.key).toBe(question.mark);
    view = (form.type as (props: unknown) => ReactNode)(form.props);
    return null;
  };
  // Each look at the card is a page of its own, so what it knows comes from the server and from what was kept.
  await act(async () => root!.render(<Pane key={Math.random()} />));
}
async function leave() {
  await act(async () => root?.unmount());
  root = undefined;
}

type Props = Record<string, unknown> & { children?: ReactNode };
/** Every element of the form, with the ones its own small parts return. */
function* all(node: ReactNode): Generator<ReactElement<Props>> {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    yield child;
    yield* all(child.props.children);
  }
}
/** The form as text, with every part rendered. */
const looks = () => renderToStaticMarkup(<FluidProvider>{view}</FluidProvider>);
const parts = (name: string) => [...all(view)].filter((el) => typeof el.type === 'function' && el.type.name === name);
/** One question with the props it has now. Choices are pressed through them. */
const question = (id: string) => parts('Question').find((el) => (el.props.q as { id: string }).id === id)!.props as
  { draft: { picks: number[]; own: string | null }; locked: boolean; onDraft(next: object): void };
const button = () => [...all(view)].find((el) => 'data-send-answers' in el.props)?.props as ComponentProps<'button'> | undefined;
const choose = (id: string, picks: number[], own: string | null = null) => act(async () => question(id).onDraft({ picks, own }));
const press = () => act(async () => button()!.onClick!({} as never));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  sent = [];
  answer = async () => ({});
});
afterEach(async () => {
  await leave();
  clearAllScopedDrafts();
  vi.unstubAllGlobals();
});

describe('a question that T3 waits on', () => {
  it('shows every question in the words of the agent, with its choices and what it says of them', async () => {
    await open(ask(COLOUR, PAGES, WHY));
    const html = looks();
    for (const words of ['Colour', 'Which colour for the <strong>header</strong>?', 'Like the sea', '#00f', 'Which pages?', 'Pick at least 2.',
      'Prices', 'Anything else?', 'You can leave this one open.', 'Your own answer', 'Your answer', 'Send answers']) expect(html).toContain(words);
    // An explanation that only says the choice again is left out.
    expect(html.match(/>Green</g)).toHaveLength(1);
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    // The one that wants picks takes no own answer, as in T3.
    expect(html.match(/<textarea/g)).toHaveLength(2);
  });

  it('sends all answers with one press, once each question that needs one has it', async () => {
    await open(ask(COLOUR, PAGES, WHY));
    expect(button()!.disabled).toBe(true);
    expect(looks()).toContain('2 questions still need an answer.');
    await choose('colour', [1]);
    await choose('pages', [0]);
    expect(button()!.disabled).toBe(true);
    expect(looks()).toContain('1 question still needs an answer.');
    await choose('pages', [0, 2]);
    expect(looks()).toContain('1 question goes out without an answer.');
    await press();
    expect(sent).toEqual([{ colour: { picks: [1], own: null }, pages: { picks: [0, 2], own: null }, why: { picks: [], own: null } }]);
  });

  it('keeps what was chosen while the person looks elsewhere, but not for another question', async () => {
    await open(ask(COLOUR));
    await choose('colour', [], 'Teal');
    await leave();
    await open(ask(COLOUR));
    expect(question('colour').draft).toEqual({ picks: [], own: 'Teal' });
    await leave();
    await open(ask({ ...COLOUR, question: 'Which colour for the footer?' }));
    expect(question('colour').draft).toEqual({ picks: [], own: null });
    expect(looks()).toContain('The agent changed this question. Choose again.');
  });

  it('starts anew without a word of a change where a page from before an update kept something', async () => {
    writeScopedDraft('draft', JSON.stringify({ selected: { colour: ['Blue'] }, custom: {} }), 'an older name');
    await open(ask(COLOUR));
    expect(question('colour').draft).toEqual({ picks: [], own: null });
    expect(looks()).not.toContain('The agent changed this question');
  });

  it('says that it is sending, and takes no second press meanwhile', async () => {
    answer = () => new Promise(() => undefined);
    await open(ask(COLOUR));
    await choose('colour', [0]);
    expect(looks()).toContain('Send answer');
    await press();
    expect(looks()).toContain('Sending…');
    expect(button()!.disabled).toBe(true);
    await press();
    expect(sent).toHaveLength(1);
  });

  it('forgets it once it was sent', async () => {
    await open(ask(COLOUR));
    await choose('colour', [0]);
    await press();
    await leave();
    await open(ask(COLOUR));
    expect(question('colour').draft).toEqual({ picks: [], own: null });
  });
});

describe('an answer that does not go through', () => {
  it('stays in the form, to change or to send again, when nothing was sent', async () => {
    answer = () => Promise.reject(Object.assign(new ApiError('Laptop is turned off in Connections.', 409), { outcome: {} }));
    await open(ask(COLOUR));
    await choose('colour', [0]);
    await press();
    expect(looks()).toContain('Not sent');
    expect(looks()).toContain('Laptop is turned off in Connections.');
    expect(question('colour')).toMatchObject({ draft: { picks: [0] }, locked: false });
    await choose('colour', [1]);
    expect(looks()).not.toContain('Not sent');
  });

  it('has to be short enough before it is sent', async () => {
    await open(ask(COLOUR));
    await choose('colour', [], 'x'.repeat(REPLY_MAX_CHARS + 1));
    expect(button()!.disabled).toBe(true);
    expect(looks()).toContain('An answer is too long. Shorten it before you send it.');
  });

  it('goes out again as it was when nobody knows whether it arrived, and no other one does', async () => {
    answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await open(ask(COLOUR));
    await choose('colour', [0]);
    await press();
    expect(looks()).toContain('Not known yet whether your answer arrived');
    expect(question('colour').locked).toBe(true);
    answer = async () => ({});
    await press();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it('shows on every page the one that set out, whatever was chosen there', async () => {
    await open(ask(COLOUR));
    await choose('colour', [1]);
    const tried = { colour: { picks: [0], own: null } };
    await open({ ...ask(COLOUR), tried });
    expect(question('colour')).toMatchObject({ draft: tried.colour, locked: true });
    expect(looks()).toContain('Not known yet whether your answer arrived');
    expect(looks()).toContain('Send the same answer again');
    await press();
    expect(sent).toEqual([tried]);
  });

  it('is not in doubt once T3 took it, also on a page that is opened later', async () => {
    const taken = { ...ask(COLOUR), tried: { colour: { picks: [0], own: null } }, taken: true };
    await open(taken);
    expect(looks()).toContain('T3 took your answer');
    expect(looks()).toContain('This card closes once T3 is done with the question.');
    expect(looks()).not.toContain('Not known yet');
    expect(question('colour').locked).toBe(true);
    // Sent once more, it is in doubt again.
    answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await press();
    expect(looks()).toContain('Not known yet whether your answer arrived');
    expect(looks()).not.toContain('T3 took your answer');
  });
});

describe('a question that cannot be answered from here', () => {
  it('says why, and offers no button that would fail', async () => {
    await open(ask(COLOUR), { blocked: 'Laptop can be read, but not answered from here.' });
    expect(looks()).toContain('Laptop can be read, but not answered from here.');
    expect(button()).toBeUndefined();
    expect(question('colour').locked).toBe(true);
  });

  it('lets the person choose while the machine sleeps, and sends nothing', async () => {
    await open(ask(COLOUR), { blocked: 'Laptop cannot be reached right now.', waits: true });
    await choose('colour', [0]);
    expect(question('colour').draft).toEqual({ picks: [0], own: null });
    expect(button()!.disabled).toBe(true);
    await press();
    expect(sent).toEqual([]);
  });
});

it('tells what was answered', () => {
  expect(renderToStaticMarkup(<ToldAnswers told={[{ question: 'Which pages?', answer: ['Home', 'Prices'] }]} />)).toMatch(/>Which pages\?<.*>Home<.*>Prices</s);
});
