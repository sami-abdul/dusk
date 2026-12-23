import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FluidProvider } from '@/lib/fluid-provider';
import { NOTICES, readNotices } from '@/lib/notices';
import { AboutSection, useAbout } from '../AboutSection';

describe('the notices', () => {
  it('reads groups and entries, and the name of a licence without its copyright line', () => {
    const text = [
      '# Notices', '', 'First words.', '', '## Code', '', '### Glass', '', 'Buttons.', '',
      '- Licence: MIT License. Copyright (c) 2026 Dana Reyes', '- Files: `glass/`', '', '## Texts', '', '### MIT License', '', 'Its words.', '', '```text', 'Line one', '  line two', '```', '',
    ].join('\n');
    expect(readNotices(text)).toEqual({
      intro: 'First words.',
      groups: [
        {
          title: 'Code',
          notices: [{
            title: 'Glass', licence: 'MIT License',
            body: 'Buttons.\n\n- Licence: MIT License. Copyright (c) 2026 Dana Reyes\n- Files: `glass/`',
          }],
        },
        { title: 'Texts', notices: [{ title: 'MIT License', body: 'Its words.', text: 'Line one\n  line two' }] },
      ],
    });
  });

  it('shows every entry of the file, closed, with all of its text in the page', () => {
    const html = renderToStaticMarkup(<FluidProvider><AboutSection /></FluidProvider>);
    const entries = NOTICES.groups.flatMap((group) => group.notices);
    expect(entries.length).toBeGreaterThan(15);
    expect(html.match(/<details data-notice="/g)).toHaveLength(entries.length);
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).toContain('Copyright (c) 2026 Bilal Abdullah Gürşen');
    expect(html).toContain('Permission is hereby granted, free of charge');
  });
});

describe('the version that runs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is asked for again when the server has started anew, and an answer from before does not count', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }));
    const answers: ((name: string) => Promise<void>)[] = [];
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => {
      answers.push((name) => act(async () => resolve(Response.json({ version: { name, changed: false }, updateCommand: 'sh scripts/update.sh' }))));
    }));
    let seen: ReturnType<typeof useAbout>;
    const Page = ({ serverStart }: { serverStart: string }) => {
      seen = useAbout(serverStart);
      return null;
    };
    // The suite runs without a browser, so the root holds nothing.
    const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
    const show = (serverStart: string) => act(async () => root.render(<Page serverStart={serverStart} />));

    await show('first');
    await answers[0]!('2026-12-23 (old)');
    expect(seen!.about?.version?.name).toBe('2026-12-23 (old)');
    await show('first');
    expect(answers).toHaveLength(1);

    await show('second');
    expect(seen!.about).toBeNull();
    await show('third');
    await answers[2]!('2026-12-24 (new)');
    await answers[1]!('2026-12-23 (old)');
    expect(seen!.about?.version?.name).toBe('2026-12-24 (new)');
    await act(async () => root.unmount());
  });
});
