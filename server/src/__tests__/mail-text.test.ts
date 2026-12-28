import { describe, expect, it } from 'vitest';
import { mailText } from '../linked-accounts/mail-text.js';

const read = (html: string, subject = 'Re: The plan') => mailText(html, subject);

describe('The text of a mail', () => {
  it.each([
    ['Gmail', '<div dir="ltr">Thursday works.</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Mon, 21 Dec 2026 at 10:02, Kim Reyes &lt;<a href="mailto:kim@northwind.example">kim@northwind.example</a>&gt; wrote:<br></div><blockquote class="gmail_quote">Which day?</blockquote></div>'],
    ['Gmail in German', '<div>Thursday works.</div><div class="gmail_quote"><div class="gmail_attr">Am Mo., 21. Dez. 2026 um 10:02 Uhr schrieb Kim Reyes &lt;kim@northwind.example&gt;:<br></div><blockquote>Which day?</blockquote></div>'],
    ['Outlook on the web', '<div>Thursday works.</div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg" dir="ltr"><b>From:</b> Kim Reyes &lt;kim@northwind.example&gt;<br><b>Sent:</b> Monday<br></div><div>Which day?</div>'],
    ['Outlook on a computer', '<p>Thursday works.</p><div style="border:none;border-top:solid #E1E1E1 1.0pt"><p><b>From:</b> Kim Reyes<br><b>Sent:</b> Monday, 21 December 2026<br><b>To:</b> Dana Reyes</p></div><p>Which day?</p>'],
    ['Zoho', '<div>Thursday works.<br></div><div class="zmail_extra"><div>---- On Mon, 21 Dec 2026 10:02:11 +0100 <b>Kim Reyes &lt;kim@northwind.example&gt;</b> wrote ----<br></div><blockquote>Which day?</blockquote></div>'],
    ['plain text', 'Thursday works.\r\n\r\nOn Mon, 21 Dec 2026 at 10:02, Kim Reyes\r\n<kim@northwind.example> wrote:\r\n> Which day?\r\n> Kim'],
  ])('leaves out the mail that %s quotes', (_name, html) => {
    expect(read(html)).toBe('Thursday works.');
  });

  it('keeps an answer below a quote and one between the quoted lines', () => {
    expect(read('<div class="gmail_quote"><div>On Mon, 21 Dec 2026 at 10:02, Kim &lt;kim@northwind.example&gt; wrote:</div><blockquote>Which day?</blockquote></div><div>Thursday.</div>')).toBe('Thursday.');
    expect(read('> Which day?\nThursday.\n> And where?\nAt ours.')).toBe('Thursday.\nAt ours.');
  });

  it('keeps the whole of a mail that was passed on', () => {
    expect(read('<div>See below.</div><blockquote>From: Dana\nThe offer is 400.</blockquote>', 'Fwd: The offer')).toContain('The offer is 400.');
  });

  it('keeps a quote when there is nothing else', () => {
    expect(read('<blockquote>Thursday, as I wrote.</blockquote>')).toBe('Thursday, as I wrote.');
  });

  it('keeps sentences that only look like the start of a quote', () => {
    const text = 'Please write to these people:\nDana <dana@studio.example>\nFrom: here to there we go by train.\nOn Friday I wrote: yes.';
    expect(read(text)).toBe(text);
  });

  it('keeps a journey that begins like the head of a quoted mail', () => {
    const text = 'Please book this trip:\nFrom: Berlin\nDate: 5 May\nCan you confirm today?';
    expect(read(text)).toBe(text);
  });

  it('keeps what a form on a website says below its sender and date', () => {
    const text = 'New enquiry\nFrom: Dana Reyes\nDate: 21 December 2026\nMessage: Could you call me on Thursday?';
    expect(read(text, 'New enquiry')).toBe(text);
  });

  it('has no script, style, comment, title or picture', () => {
    const html = '<html><head><title>Mail</title><style>p{color:red}</style></head><body><!--[if mso]><p>For Outlook</p><![endif]--><script>steal()</script><p>Hello <img src="https://studio.example/pixel.gif" alt=""></p></body></html>';
    expect(read(html)).toBe('Hello');
  });

  it('reads Arabic, and says nothing for a mail without a text', () => {
    expect(read('<div dir="rtl">هل يناسبك يوم الخميس؟</div>')).toBe('هل يناسبك يوم الخميس؟');
    expect(read('')).toBe('');
    expect(read('<div><br></div>')).toBe('');
  });

  it.each([
    ['many tags', `<div>Hello.</div>${'<div><span class="x">word</span></div>'.repeat(55_000)}`],
    ['many openings', `Hello.<p>${'<div '.repeat(400_000)}`],
    ['quotes in quotes', `<p>Hello.</p>${'<blockquote>'.repeat(90_000)}${'</blockquote>'.repeat(90_000)}`],
    ['blank lines', `<p>Hello.</p>${'\n'.repeat(2_000_000)}`],
    ['a long line', `<p>Hello.</p>From: ${'a <b@c.de> '.repeat(180_000)}`],
  ])('reads two megabytes of %s in no time', (_name, html) => {
    const before = performance.now();
    expect(read(html)).toContain('Hello.');
    expect(performance.now() - before).toBeLessThan(1_500);
  });
});
