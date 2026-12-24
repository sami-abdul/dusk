/** Dusk in a browser, for what a person does there. */
import path from 'node:path';
import { openBrowser, sleep } from '../../lib/synthetic-app.mjs';

/** The field for an answer: the composer, or the plain one that a card of a linked machine has. */
const FIELD = '[data-prompt-composer] textarea, [data-linked-reply] textarea';

export class Page {
  constructor(browser, url, out) {
    Object.assign(this, { browser, url, out });
    /** What Dusk answered to the last answer a person sent, to a card or about a draft. */
    browser.cdp.on('Network.responseReceived', ({ response }) => {
      if (/\/(?:reply|confirm)$/.test(new URL(response.url).pathname)) this.status = response.status;
    });
  }

  /** Chrome's first start on a busy machine can take longer than the helper waits, so it gets a second try. */
  static async open(url, out) {
    return new Page(await openBrowser().catch(() => openBrowser()), url, out);
  }

  /** Opens a card, types an answer and sends it. Returns the request the page made for that. */
  async answer(cardId, text, name) {
    const { cdp, navigate, requests } = this.browser;
    const row = `[data-card-id="${cardId}"]`;
    const find = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
    this.status = undefined;
    await navigate(`${this.url}/?view=inbox`);
    await cdp.waitFor(find(row), 'the card in the list', 15_000);
    await cdp.pointerClick(row);
    await cdp.waitFor(find(FIELD), 'a field for the answer', 15_000);
    await cdp.pointerClick(FIELD);
    await cdp.type(text);
    await cdp.waitFor(`${find(FIELD)}?.value === ${JSON.stringify(text)}`, 'the typed answer in the field');
    await this.picture(`${name}-typed`);
    if (await cdp.evalJs(`Boolean(${find('[data-prompt-composer] textarea')})`)) await cdp.press('Enter');
    else {
      await cdp.clickText('Review reply');
      await sleep(300);
      await cdp.clickText('Confirm and send');
    }
    for (let i = 0; i < 150 && !this.status; i++) await sleep(100);
    await sleep(500);
    await this.picture(`${name}-sent`);
    const sent = requests.findLast((one) => one.path.endsWith('/reply') && JSON.stringify(one.body).includes(text));
    if (!sent || !(this.status < 300)) throw new Error(`${sent ? `The answer was refused with ${this.status ?? 'no answer at all'}` : 'The page sent nothing'}. The card says:\n${await this.words()}`);
    return sent;
  }

  /** Opens somebody in Comms, with the draft for them. */
  async openDraft(who) {
    const { cdp, navigate } = this.browser;
    const row = `[...document.querySelectorAll('[data-comms-row]')].find((one) => one.innerText.includes(${JSON.stringify(who)}))`;
    await navigate(`${this.url}/?view=comms`);
    await cdp.pointerClick('[data-comms-title] [data-tab="all"]', 'everybody in Comms');
    await cdp.waitFor(row, `${who} in the list`, 15_000);
    await cdp.evalJs(`(${row}.click(), true)`);
    await cdp.waitFor(`document.querySelector('[data-conversation-header]')?.innerText.includes(${JSON.stringify(who)})`, `${who} opened`);
    await cdp.waitFor(`document.querySelector('[data-comms-dock] [data-draft-confirm]')`, `the draft for ${who}`);
  }

  /** Says that a draft was sent, as a person does with the slider. Returns the request the page made for that. */
  async markSent(who, name) {
    const { cdp } = this.browser;
    await this.openDraft(who);
    await this.picture(`${name}-draft`);
    return this.confirmed(name, async () => {
      await cdp.evalJs(`(document.querySelector('[data-comms-dock] [role="slider"]').focus(), true)`);
      await cdp.press('End');
    });
  }

  /** Asks the agent to change a draft. Returns the request the page made for that. */
  async askForChange(who, words, name) {
    const { cdp } = this.browser;
    const field = `document.querySelector('[data-revision-composer] textarea')`;
    await this.openDraft(who);
    await cdp.click('[data-ask-changes]', 'Ask for changes');
    await cdp.waitFor(field, 'the note to the agent');
    await cdp.evalJs(`(${field}.focus(), true)`);
    await cdp.type(words);
    await cdp.waitFor(`${field}.value === ${JSON.stringify(words)}`, 'the typed note');
    await this.picture(`${name}-typed`);
    return this.confirmed(name, () => cdp.press('Enter'));
  }

  /** Does `step` and waits for Dusk's answer about the draft. */
  async confirmed(name, step) {
    this.status = undefined;
    await step();
    for (let i = 0; i < 200 && !this.status; i++) await sleep(100);
    await sleep(500);
    await this.picture(`${name}-sent`);
    const sent = this.browser.requests.findLast((one) => one.path.endsWith('/confirm'));
    if (!sent || !(this.status < 300)) throw new Error(`${sent ? `It was refused with ${this.status ?? 'no answer at all'}` : 'The page sent nothing'}. The page says:\n${await this.words()}`);
    return sent;
  }

  /** Opens a card, for its picture. */
  async showCard(cardId, name) {
    const { cdp, navigate } = this.browser;
    const row = `[data-card-id="${cardId}"]`;
    await navigate(`${this.url}/?view=inbox`);
    await cdp.pointerClick(row, 'the card in the list');
    await cdp.waitFor(`document.querySelector('[data-card-detail], article')`, 'the card');
    await sleep(500);
    await this.picture(name);
  }

  /** What the open card says, or the whole page without one. */
  words() {
    return this.browser.cdp.evalJs(`(document.querySelector('[data-card-detail], article') ?? document.body).innerText.replace(/\\n{2,}/g, '\\n').slice(0, 1000)`);
  }

  picture(name) {
    return this.browser.cdp.screenshot(path.join(this.out, `${name}.png`));
  }

  close() {
    return this.browser.close();
  }
}
