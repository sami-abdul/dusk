import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FluidProvider } from '@/lib/fluid-provider';
import { ModelEffortPicker, shortPlanName, type ModelEffortPickerProps } from '@/components/composer/ModelEffortPicker';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';

const plan = (providerId: string, provider: string, label: string, status: ProviderCatalogEntry['status'] = 'ok'): ProviderCatalogEntry => ({
  providerId, provider, label, status, models: [{ id: `${providerId}-model`, label: `${label} Model` }],
});
const plans = [
  plan('claude_work', 'claudeAgent', 'Studio Claude'),
  plan('codex', 'codex', 'Codex', 'limited'),
  plan('cursor', 'cursor', 'Cursor', 'signed_out'),
  plan('mystery', 'acpRegistry', 'Northwind Agent', 'unknown'),
];
const show = (props: Partial<ModelEffortPickerProps> = {}) => renderToStaticMarkup(
  <FluidProvider>
    <ModelEffortPicker entries={plans} providerId="claude_work" model="claude_work-model" effort="high" onSelect={() => undefined} {...props} />
  </FluidProvider>
);
/** The words and logos of one plan's button in the list. */
const row = (id: string) => {
  const html = show({ mode: 'inline' });
  const from = html.indexOf(`data-picker-provider="${id}"`);
  const button = html.slice(from, html.indexOf('</button>', from));
  return { html: button, logo: /data-logo="([^"]+)"/.exec(button)?.[1], text: button.replace(/^[^>]*>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
};

describe('the list of plans', () => {
  it('names every plan in full, next to its own logo', () => {
    expect(row('claude_work')).toMatchObject({ logo: 'claude', text: 'Studio Claude' });
    expect(row('codex').logo).toBe('openai');
    expect(row('cursor').logo).toBe('cursor');
  });

  it('says in words what keeps a plan from serving, and nothing when that is not known', () => {
    expect(row('codex').text).toBe('Codex Out of room');
    expect(row('cursor').text).toBe('Cursor Signed out');
    expect(row('mystery').text).toBe('NA Northwind Agent');
  });

  it('marks the plan in use, not the one whose models are open', () => {
    expect(row('claude_work').html).toContain('lucide-check');
    expect(row('codex').html).not.toContain('lucide-check');
  });
});

describe('the button that opens the list', () => {
  it('shows the logo and the name of the plan with its model, and says all of it in its title', () => {
    const html = show();
    expect(html).toContain('data-logo="claude"');
    expect(html).toContain('Studio Claude · ');
    expect(html).toContain('title="Studio Claude · Studio Claude Model · High"');
  });

  it('leaves the name of the plan to its logo in a narrow reply box, unless two plans have the same logo', () => {
    const narrow = /<span data-pill-plan="true" class="[^"]*@max-\[36rem\]\/composer:hidden/;
    expect(show()).toMatch(narrow);
    const two = [...plans, plan('claude_home', 'claudeAgent', 'Home Claude')];
    expect(show({ entries: two })).toContain('data-pill-plan');
    expect(show({ entries: two })).not.toMatch(narrow);
    // The other plans of the list still have a logo of their own.
    expect(show({ entries: two, providerId: 'codex', model: 'codex-model' })).toMatch(narrow);
  });

  it('keeps what tells two plans of one company apart where there is little room', () => {
    const two = [plan('a', 'claudeAgent', 'Claude Work'), plan('b', 'claudeAgent', 'Claude Home')];
    const html = show({ entries: two, providerId: 'a', model: 'a-model' });
    expect(html).toMatch(/<span class="truncate @max-\[36rem\]\/composer:hidden">Claude Work<\/span><span class="truncate @min-\[36rem\]\/composer:hidden">Work<\/span>/);
    expect(html).toContain('title="Claude Work · Claude Work Model · High"');
  });

  it.each([
    ['claude-slot-2', ['claude-slot-1', 'Home'], 'slot-2'],
    ['Claude Max (US East)', ['Claude Pro', 'Claude Max (US West)'], '(US East)'],
    ['Claude dana-work@northwind.example', ['Claude dana-home@northwind.example'], 'dana-work@northwind.example'],
    ['Claude Work', ['Claude'], 'Work'],
    ['claude-work', ['claude'], 'work'],
    ['Claude - Work', ['Claude Home'], 'Work'],
    ['Claude 2', ['Claude 1'], '2'],
    // Words that also stand in the name of another plan are not enough by themselves.
    ['Claude Max Work', ['Claude Max Home', 'Claude Pro Work'], 'Max Work'],
    ['Claude Work', ['Claude Home', 'Work'], 'Claude Work'],
    ['Claude Code', ['Claude Code 2'], 'Claude Code'],
    ['Claude Code 2', ['Claude Code'], 'Code 2'],
    // Nothing is left out where the first word differs, or where nothing else would be left.
    ['Studio Claude', ['Home Claude'], 'Studio Claude'],
    ['Claudette Work', ['Claude Home'], 'Claudette Work'],
    ['Claude', ['Claude Work'], 'Claude'],
    ['Claude', ['Claude'], 'Claude'],
  ])('shortens %s beside %j to %s', (name, others, short) => {
    expect(shortPlanName(name, others)).toBe(short);
  });

  it('shows no plan while a new thread uses the choice of its project', () => {
    const html = show({ providerId: '', model: '', effort: null, projectDefaultSelected: true });
    expect(html).not.toContain('data-logo');
    expect(html).toContain('title="Project default"');
  });
});
