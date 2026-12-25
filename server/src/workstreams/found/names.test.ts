import { describe, expect, it } from 'vitest';
import { withoutGroup } from './groups.js';
import { areAlike, branchStart, isFolder, isHead, isName, isPeriod, nameKey, partsOf, saysTime, shown, slugWords, spell, withoutMoment, withoutVerb } from './names.js';

describe('names of work', () => {
  it.each([
    ['HQ: Patient app', null, 'Patient app'],
    ['Patient app HQ', null, 'Patient app'],
    ['🚀 Website relaunch', null, 'Website relaunch'],
    ['[WIP] Billing', null, 'Billing'],
    ['W13: Billing', null, 'Billing'],
    ['2. Newsletter', null, 'Newsletter'],
    ['Acme: Patient app', 'Acme', 'Patient app'],
    ['[Acme] Billing', 'Acme', 'Billing'],
    ['Acme - Billing', 'Acme', 'Billing'],
    ['Acme | Billing (old)', 'Acme', 'Billing'],
    ['Acme / Patient app / Sign-in', 'Acme', 'Patient app'],
    ['Acme/Patient app', 'Acme', 'Patient app'],
    ['Shop W13: Returns', 'Shop', 'Returns'],
    ['CI/CD pipeline', null, 'CI/CD pipeline'],
    ['S3 bucket cleanup', null, 'S3 bucket cleanup'],
    ['Standup at 10:30', null, 'Standup at 10:30'],
    ['New thread', null, ''],
    ['Draft: Price list', null, 'Price list'],
    ['New York trip', null, 'New York trip'],
    ['Todo app', null, 'Todo app'],
  ])('reads %s', (title, area, name) => {
    expect(partsOf(title)).toMatchObject({ area, name });
  });

  it.each(['Patient app', 'Billing', 'Design system', 'Order history', 'Reports & Exports', 'Tax 2026', 'HR', 'Wohnungssuche', 'Recetas de cocina', '患者アプリ'])('takes %s for a name', (title) => {
    expect(isName(title)).toBe(true);
  });

  it.each([
    'Fix the login', 'fixing login', 'Updating docs', 'Design the login page', 'Review the new checkout flow', 'Why is the build slow?', 'Checkout is slow', 'test', 'hello', 'Untitled 3', 'DE',
    'See #214', 'https://example.com/a', 'src/index.ts', 'Rechnungen prüfen', 'Behebe den Fehler', 'Corrige el inicio', 'ログインページのバグを修正してください', '…', '',
  ])('takes %s for no name', (title) => {
    expect(isName(title)).toBe(false);
  });

  it('spells out what a computer calls it', () => {
    expect(['patient-app', 'patient_app', 'patientApp', 'PatientApp', 'qr-menu', 'ios-client', 'GitHub-tools', 'B2B-Shop', 'shop.git'].map((slug) => spell(slugWords(slug))))
      .toEqual(['Patient app', 'Patient app', 'Patient app', 'Patient app', 'QR menu', 'iOS client', 'GitHub tools', 'B2B shop', 'Shop']);
    expect(['patient-app', 'order api', 'iPhone app', 'E-mail', 'Sign-in', 'PayPal', 'CI/CD', 'Patient app', 'Acme-Web-App', 'acme/shop'].map(shown))
      .toEqual(['Patient app', 'Order API', 'iPhone app', 'E-mail', 'Sign-in', 'PayPal', 'CI/CD', 'Patient app', 'Acme web app', 'Acme shop']);
  });

  it('keeps the vowels of a word that writes them as marks', () => {
    expect(shown('योजना')).toBe('योजना');
    expect(nameKey('योजना सूची')).toBe('योजना सूची');
  });

  it('says what a task is about', () => {
    expect(['Compare health insurance offers', 'Plan the trip to Lisbon', 'Patient app', 'Fix'].map(withoutVerb)).toEqual(['health insurance offers', 'trip to Lisbon', 'Patient app', 'Fix']);
  });

  it('knows one name in several spellings', () => {
    for (const other of ['patient-app', 'The Patient App', 'Patient apps', 'patientApp', 'Patient app 2']) expect(nameKey(other)).toBe(nameKey('Patient app'));
    expect(nameKey('Rückgaben')).toBe(nameKey('ruckgaben'));
    expect(nameKey('Phase 2')).not.toBe(nameKey('Phase 1'));
    expect(nameKey('プラン')).not.toBe(nameKey('フラン'));
  });

  it('tells two names apart by the number at their end, also with a mark after it', () => {
    expect([['Shops', 'Shop'], ['Acme (2)', 'Acme 2'], ['Acme (2)', 'Acme'], ['Acme 2', 'Acme 3'], ['Acme 2.', 'acme']].map(([one, other]) => areAlike(one, other))).toEqual([true, true, false, false, false]);
  });

  it('knows a folder that holds everything', () => {
    expect(['projects', 'My stuff', 'No project', 'scratch 2', 'agent', ''].map(isFolder)).toEqual([true, true, true, true, true, true]);
    expect(['Northwind site', 'Tax 2026', 'Home network'].map(isFolder)).toEqual([false, false, false]);
  });

  it('knows a thread that steers the work', () => {
    expect(['Orbit HQ', 'HQ: Orbit', 'Shop command centre', 'Orbit', 'HQL reports'].map(isHead)).toEqual([true, true, true, false, false]);
  });

  it('knows a name that only says when', () => {
    expect(['18 Nov 2026', 'Sprint 12', 'Q4 2026', 'Week 7'].map(isPeriod)).toEqual([true, true, true, true]);
    expect(['Tax 2026', 'Release party', 'Phase one of the move'].map(isPeriod)).toEqual([false, false, false]);
  });

  it('takes the start of a branch for a name, unless every kind of work has it', () => {
    expect(['boiler-shop/fix-the-cart', 'feat/nw-7-card', 'main', '2026/12', null].map(branchStart)).toEqual(['boiler-shop', null, null, null, null]);
  });

  it('sees that only the time differs', () => {
    for (const title of ['Morning check 09:30', 'Morning check 2026-12-24', 'Morning check, Monday', 'Morning check 24 Dec', 'Morning check 9 am']) {
      expect(saysTime(title)).toBe(true);
      expect(withoutMoment(title)).toBe('morning check');
    }
    expect(['Patient app 2', 'Move to Python 3.12'].map(saysTime)).toEqual([false, false]);
  });

  it.each([
    ['Acme: Launch security', 'Acme: Launch', 'Security'],
    ['Launch: Security', 'Acme: Launch', 'Security'],
    ['Acme - Launch - Security', 'Acme: Launch', 'Security'],
    ['Acme / Security', 'Acme', 'Security'],
    ['Acme security', 'Acme', 'Security'],
    ['Acme Labs: Security', 'Acme', 'Security'],
    ['Acme: Security', 'Acme Labs', 'Security'],
    ["Acme's website", 'Acme', 'Website'],
    ['Acme: Website 2', 'Acme', 'Website 2'],
    ['Website 2', 'Acme', 'Website 2'],
    ['Acme 2', 'Acme', 'Acme 2'],
    ['Acme 2: Website', 'Acme', 'Acme 2: Website'],
    ['Acme and Globex', 'Acme', 'Acme and Globex'],
    ['Acme', 'Acme', 'Acme'],
    ['Acme: Launch', 'Acme: Launch', 'Acme: Launch'],
    ['Fabrikam labs website', 'Fabrikam', 'Website'],
    ['Acme lab orders', 'Acme', 'Lab orders'],
    ['Acme labs orders', 'Acme', 'Orders'],
    ['Contoso team calendar', 'Contoso', 'Team calendar'],
    ['Contoso app portal', 'Contoso', 'App portal'],
    ['Contoso app redesign', 'Contoso', 'App redesign'],
    ['Contoso Team: Calendar', 'Contoso', 'Calendar'],
    ['Acme Labs', 'Acme', 'Acme Labs'],
    ['Acme HQ', 'Acme', 'Acme HQ'],
    ['ABC: Lab orders', 'ABC', 'Lab orders'],
    ['Acme: App', 'Acme', 'App'],
    ['New York trip', 'New', 'New York trip'],
    ['Open source work', 'Open', 'Open source work'],
    ['東京：ウェブサイト', '東京', 'ウェブサイト'],
    ['Personal taxes', 'Personal', 'Personal taxes'],
    ['Work: Billing', 'Work', 'Work: Billing'],
  ])('cuts the group "%s" in "%s" to "%s"', (name, group, expected) => {
    expect(withoutGroup(name, group)).toBe(expected);
  });
});
