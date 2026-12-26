import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AboutResponse } from '@dusk/shared';
import * as aboutHook from '@/hooks/useAbout';
import { useAbout } from '@/hooks/useAbout';
import { FluidProvider } from '@/lib/fluid-provider';
import { NOTICES, readNotices } from '@/lib/notices';
import { AboutSection, versionWords } from '../AboutSection';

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

  it('names the files that are not as they came, and nothing when an older server says less', () => {
    const words = (version: object) => versionWords({ version, updateCommand: '' } as AboutResponse);
    expect(words({ name: '2026-12-24 (0123456)', changes: 'README.md' })).toBe('Version 2026-12-24 (0123456), with changes in README.md');
    expect(words({ name: '2026-12-24 (0123456)', changes: '' })).toBe('Version 2026-12-24 (0123456)');
    // As after `update.sh --back`, while the page is still the newer one.
    expect(words({ name: '2026-12-23 (89abcde)', changed: false })).toBe('Version 2026-12-23 (89abcde)');
  });

  it('distinguishes two versions on one day and falls back to the version time', () => {
    const versionAt = new Date(2026, 11, 24, 12, 40).getTime();
    const installedAt = new Date(2026, 11, 24, 23, 13).getTime();
    const version = { name: '2026-12-24 (0123456)', changes: '', versionAt };
    expect(versionWords({ version, updateCommand: '' })).toContain('12:40');
    const installed = versionWords({ version: { ...version, installedAt }, updateCommand: '' });
    expect(installed).toMatch(/Installed .*23:13/);
    expect(installed).not.toContain('12:40');
  });

  it('gives the file command its own Copy and keeps the path of this installation', () => {
    const command = 'sh ~/other/scripts/update.sh';
    const about = vi.spyOn(aboutHook, 'useAbout').mockReturnValue({
      about: { updateCommand: command, version: null }, failed: false, tryAgain: vi.fn(),
    });
    try {
      const html = renderToStaticMarkup(<FluidProvider><AboutSection /></FluidProvider>).split('id="about-notices"')[0];
      expect(html).toContain('Got the new version as a file? Add its name:');
      expect(html).toContain(`>${command} ~/Downloads/dusk.tar.gz</code>`);
      expect(html.match(/aria-label="Copy code"/g)).toHaveLength(2);
    } finally {
      about.mockRestore();
    }
  });

  it('is asked for again when the server has started anew, and shows only what the server that runs has said', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }));
    const answers: ((name: string | null) => Promise<void>)[] = [];
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve, reject) => {
      answers.push((name) => act(async () => (name === null ? reject(new TypeError('no answer'))
        : resolve(Response.json({ version: { name, changes: '' }, updateCommand: 'sh scripts/update.sh' })))));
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

    // An answer that was asked for before the last start comes late.
    await show('second');
    await show('third');
    await answers[2]!('2026-12-24 (new)');
    await answers[1]!('2026-12-23 (old)');
    expect(seen!.about?.version?.name).toBe('2026-12-24 (new)');

    await show('fourth');
    await answers[3]!(null);
    expect(seen!).toMatchObject({ about: null, failed: true });
    await act(async () => seen!.tryAgain());
    await answers[4]!('2026-12-24 (new)');
    expect(seen!).toMatchObject({ about: { version: { name: '2026-12-24 (new)' } }, failed: false });
    await act(async () => root.unmount());
  });
});
