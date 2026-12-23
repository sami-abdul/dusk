import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FluidProvider } from '@/lib/fluid-provider';
import { NOTICES, readNotices } from '@/lib/notices';
import { AboutSection } from '../AboutSection';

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
