import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { useSoughtWords } from '../GroupPanel';

it('takes the words of a search on the page along, and lets go of them once that search is over', async () => {
  installBrowser();
  let sought: { words: string } | null = { words: 'certificate' };
  const hook = () => useSoughtWords(sought);
  const view = await mount(hook);
  const words = () => view.now()[0];
  expect(words()).toBe('certificate');
  sought = { words: 'door sign' };
  await view.again(hook);
  expect(words()).toBe('door sign');
  sought = null;
  await view.again(hook);
  expect(words()).toBe('');
  // What the person typed here themself stays
  sought = { words: 'certificate' };
  await view.again(hook);
  await act(async () => view.now()[1]('sign'));
  sought = null;
  await view.again(hook);
  expect(words()).toBe('sign');
  await view.unmount();
  vi.unstubAllGlobals();
});
