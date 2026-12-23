import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BRAND } from '@dusk/shared';
import { NotLetIn } from '@/components/NotLetIn';

const page = (login: string | null) => renderToStaticMarkup(<NotLetIn login={login} onRetry={() => {}} />);

describe('The page for somebody who is not let in', () => {
  it('names the visitor their own login and the line that would let it in', () => {
    const html = page('sam@example.com');
    expect(html).toContain(renderToStaticMarkup(<>This {BRAND.name} is private</>));
    expect(html).toContain('>sam@example.com</strong>');
    expect(html).toContain('&quot;tailscaleUsers&quot;: [&quot;sam@example.com&quot;]');
    expect(html).toContain('Try again');
  });

  it('points to the access token when Tailscale names nobody', () => {
    const html = page(null);
    expect(html).toContain('set an access token');
    expect(html).not.toContain('tailscaleUsers');
  });

  it('writes a login with quotes and markup in it as text', () => {
    const html = page('"x"]<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<img');
    expect(html).toContain('[&quot;\\&quot;x\\&quot;]&lt;img src=x onerror=alert(1)&gt;&quot;]');
  });
});
