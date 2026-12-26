import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { NOW, matter, message, wait } from '@/lib/__tests__/work-builders';
import { Conversation } from '../WorkMessages';

const about = 'task:abc';
const log = { headings: [], workstream: 'shop', nowMs: NOW, onOpen: vi.fn(), failed: false, refresh: vi.fn() };
const heading = { matter: matter(about, 'Choose a price', { waits: [wait('Theo', about)] }), said: [message('s1', about, 'Please review <script> today.')] };

it('keeps the message together with the task, who said it, the channel and a draft button', () => {
  const html = renderToStaticMarkup(<Conversation heading={heading} log={log} label />);
  for (const word of ['Choose a price', 'Theo', 'Slack', 'Please review &lt;script&gt; today.', 'Write a reminder', 'Open']) {
    expect(html).toContain(word);
  }
  expect(html).not.toContain('Yes, about this');
  expect(html).not.toContain('<script>');
});

it('asks both ways about a proposed link and leaves an unsafe address out', () => {
  const proposed = {
    matter: matter(about, 'Tax', { url: 'javascript:alert(1)' }),
    said: [message('s2', about, 'What about tax?', { link: 'proposed', why: 'Mentions tax' })],
  };
  const html = renderToStaticMarkup(<Conversation heading={proposed} log={log} label />);
  for (const word of ['Yes, about this', 'Not about this', 'Mentions tax']) expect(html).toContain(word);
  expect(html).not.toContain('javascript:');
});
