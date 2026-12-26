import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser } from '@/components/comms/__tests__/harness';
import { mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import { Tooltip } from '@/components/ui/tooltip';
import { FluidProvider } from '@/lib/fluid-provider';
import { useMaintenanceChat, type ChatState } from '@/lib/maintenance-chat';
import { MaintenanceButton } from '../MaintenanceButton';

vi.mock('@/lib/maintenance-chat', () => ({ useMaintenanceChat: vi.fn(), toggleChat: vi.fn() }));

const button = (state: Pick<ChatState, 'open' | 'news'>) => {
  vi.mocked(useMaintenanceChat).mockImplementation(((pick: (state: object) => unknown) => pick(state)) as typeof useMaintenanceChat);
  return /<button[\s\S]*<\/button>/.exec(renderToStaticMarkup(<FluidProvider><MaintenanceButton variant="secondary" /></FluidProvider>))![0];
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installBrowser();
});
afterEach(async () => {
  await unmountAll();
  vi.unstubAllGlobals();
});

it('says whether the chat is open, shows a hover tooltip, and notes an unseen answer', async () => {
  expect(button({ open: false, news: false })).toMatch(/aria-label="Maintenance agent"[^>]*aria-expanded="false"/);
  expect(button({ open: true, news: false })).toContain('aria-expanded="true"');
  const news = button({ open: false, news: true });
  expect(news).toContain('aria-label="Maintenance agent, a new answer"');
  expect(news).toContain('data-maintenance-news');
  expect(button({ open: false, news: false })).not.toContain('data-maintenance-news');
  vi.mocked(useMaintenanceChat).mockImplementation(((pick: (state: object) => unknown) => pick({ open: false, news: false })) as typeof useMaintenanceChat);
  const shown = await mount(() => MaintenanceButton({ variant: 'secondary' }));
  expect(shown.view()).toMatchObject({ type: Tooltip, props: { content: 'Maintenance agent' } });
});
