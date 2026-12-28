/**
 * A made-up Zoho, as strict as its pages say the real one is, and stricter where they say nothing: faults come with the
 * status 200, a code works once and for a few minutes, a region knows only its own clients, numbers are texts, a search
 * brings mails of other folders, and a switch makes the reading of a text mark its mail as read. Nothing here opens a
 * connection. Any address that Dusk has no business with fails the test.
 */

export const RIGHTS = ['ZohoMail.accounts.READ', 'ZohoMail.folders.READ', 'ZohoMail.messages.READ', 'ZohoMail.messages.CREATE'];
export const ZOHO_CLIENT = { clientId: '1000.MADEUPCLIENT', clientSecret: 'made-up-secret-of-the-client' };
const INBOX = '9000000002001';
export const SENT = '9000000002005';
export const ARCHIVE = '9000000002009';
export const [DRAFTS, SPAM, TRASH] = ['9000000002011', '9000000002013', '9000000002015'];
const MINUTE = 60_000;

export interface FakeMail {
  id: string;
  /** Zoho names the conversation only once there is an answer. */
  thread?: string;
  folder: string;
  at: number;
  from: string;
  sender: string;
  to: string;
  cc: string;
  subject: string;
  html: string;
  /** The mail below the text, which Zoho leaves out unless it is asked for. */
  quote?: string;
  unread: boolean;
  headers: Record<string, string[]>;
  /** Fields that the list sends in place of the right ones. */
  odd?: Record<string, unknown>;
}

interface Answer { status?: number; body?: unknown; headers?: Record<string, string>; breaks?: boolean }
export interface ZohoRequest { method: string; host: string; path: string; query: URLSearchParams; form: URLSearchParams; body: string; authorization: string }

export class FakeZoho {
  region = 'zoho.com';
  readonly clients = new Map([[ZOHO_CLIENT.clientId, ZOHO_CLIENT.clientSecret]]);
  private readonly codes = new Map<string, { scopes: string[]; endsAt: number }>();
  /** The sessions that are not ended, by their token for renewal. */
  readonly sessions = new Map<string, { scopes: string[] }>();
  readonly tokens = new Map<string, { session: string; endsAt: number }>();
  /** Every secret that Zoho ever gave out. None of them may show anywhere. */
  readonly secrets = new Set<string>([ZOHO_CLIENT.clientSecret]);
  private tokenRequests: number[] = [];
  readonly requests: ZohoRequest[] = [];
  mails: FakeMail[] = [];
  accounts: Record<string, unknown>[] = [{
    accountId: '7000000001', type: 'ZOHO_ACCOUNT', primaryEmailAddress: 'kim@northwind.example', mailboxAddress: 'kim@northwind.example', displayName: 'Kim Reyes',
    emailAddress: [{ mailId: 'kim@northwind.example', isPrimary: true }, { mailId: 'hello@northwind.example', isAlias: true }],
    sendMailDetails: [
      { fromAddress: 'kim@northwind.example', validated: true, status: true }, { fromAddress: 'studio@northwind.example', validated: true, status: true },
    ],
  }];
  /** Reading a text marks its mail as read. */
  marks = false;
  /** Reading only the headers of a mail does so too. */
  marksByHeaders = false;
  /** False when a search leaves out what was sent, which Zoho's pages do not rule out. */
  searchesSent = true;
  /** False when a list does not know what a conversation is, and gives none of its mails. */
  knowsTalks = true;
  /** A search names the recipients, which Zoho's page does not show. */
  searchNamesAll = false;
  /** Happens right after a text was read. */
  afterRead?: (mail: FakeMail) => void;
  /** Answers in Zoho's place. Undefined lets Zoho answer. */
  instead?: (request: ZohoRequest) => Answer | undefined | Promise<Answer | undefined>;
  private next = 1;

  constructor(private readonly now: () => number = Date.now) {}

  code(scopes = RIGHTS, minutes = 10): string {
    const code = `1000.code${this.next++}.madeup`;
    this.codes.set(code, { scopes, endsAt: this.now() + minutes * MINUTE });
    this.secrets.add(code);
    return code;
  }

  /** The values of the form with a new code. */
  form(scopes?: string[]) {
    return { region: this.region, ...ZOHO_CLIENT, code: this.code(scopes) };
  }

  /** A mail that came in. Without a time, it came now. */
  mail(over: Partial<FakeMail> & { text?: string } = {}): FakeMail {
    const { text = 'Could you confirm the date of the review?', ...rest } = over;
    const number = this.next++;
    const mail: FakeMail = {
      id: String(1_700_000_000_000 + number), folder: INBOX, at: this.now(), from: 'dana@studio.example', sender: 'Dana Reyes', to: '"Kim Reyes"<kim@northwind.example>', cc: '',
      subject: `Review ${number}`, html: `<div>${text}</div>`, unread: true, headers: {}, ...rest,
    };
    this.mails.push(mail);
    return mail;
  }

  /** The person answers in Zoho itself, on the web or on a phone. */
  answer(mail: FakeMail, over: Partial<FakeMail> = {}): FakeMail {
    mail.thread ??= `8${mail.id.slice(1)}`;
    mail.unread = false;
    return this.mail({ folder: SENT, thread: mail.thread, from: 'kim@northwind.example', sender: 'Kim Reyes', to: mail.from, subject: `Re: ${mail.subject}`, text: 'Yes, Thursday.', unread: false, ...over });
  }

  get replies() {
    return this.requests.filter((one) => one.method === 'POST' && one.host.startsWith('mail.')).map((one) => ({ path: one.path, ...(JSON.parse(one.body) as Record<string, string>) }));
  }

  readonly fetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const body = String(init.body ?? '');
    const request: ZohoRequest = {
      method: init.method ?? 'GET', host: url.host, path: url.pathname, query: url.searchParams, form: new URLSearchParams(body), body,
      authorization: new Headers(init.headers).get('authorization') ?? '',
    };
    this.requests.push(request);
    const { status = 200, body: answer, headers = {}, breaks } = (await this.instead?.(request)) ?? this.reply(request);
    if (init.signal?.aborted) throw init.signal.reason;
    if (breaks) throw new TypeError('fetch failed');
    return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer), { status, headers });
  };

  private reply(request: ZohoRequest): Answer {
    if (request.host === `accounts.${this.region}`) return this.signIn(request);
    // Another region answers the same way, and knows nobody from here.
    if (/^accounts\.zoho/.test(request.host)) return { body: { error: 'invalid_client' } };
    if (request.host === `mail.${this.region}` && request.path.startsWith('/api/accounts')) return this.mailbox(request);
    throw new Error(`Dusk has no business with ${request.host}${request.path}`);
  }

  private signIn({ path, form, authorization }: ZohoRequest): Answer {
    if (path === '/oauth/v2/revoke/token') {
      const [id, secret] = Buffer.from(authorization.replace('Basic ', ''), 'base64').toString().split(':').map(decodeURIComponent);
      if (this.clients.get(id) !== secret) return { status: 401, body: { error: 'invalid_client' } };
      if (!this.sessions.delete(form.get('token') ?? '')) return { status: 400, body: { error: 'invalid_token' } };
      return { body: { status: 'success' } };
    }
    if (path !== '/oauth/v2/token') throw new Error(`Zoho has no ${path}`);
    this.tokenRequests = this.tokenRequests.filter((at) => at > this.now() - 10 * MINUTE);
    if (this.tokenRequests.length >= 10) return { status: 400, body: { error_description: 'You have made too many requests continuously. Please try again after some time.', error: 'Access Denied', status: 'failure' } };
    this.tokenRequests.push(this.now());
    const secret = this.clients.get(form.get('client_id') ?? '');
    if (secret === undefined) return { body: { error: 'invalid_client' } };
    if (secret !== form.get('client_secret')) return { body: { error: 'invalid_client_secret' } };
    const grant = (session: string) => {
      const access_token = `1000.access${this.next++}.madeup`;
      this.tokens.set(access_token, { session, endsAt: this.now() + 60 * MINUTE });
      this.secrets.add(access_token);
      return { access_token, api_domain: 'https://www.zohoapis.com', token_type: 'Bearer', expires_in: 3600 };
    };
    if (form.get('grant_type') === 'refresh_token') {
      const session = form.get('refresh_token') ?? '';
      return this.sessions.has(session) ? { body: grant(session) } : { body: { error: 'invalid_code' } };
    }
    const code = this.codes.get(form.get('code') ?? '');
    this.codes.delete(form.get('code') ?? '');
    if (!code || code.endsAt < this.now()) return { body: { error: 'invalid_code' } };
    const refresh_token = `1000.refresh${this.next++}.madeup`;
    this.sessions.set(refresh_token, { scopes: code.scopes });
    this.secrets.add(refresh_token);
    return { body: { ...grant(refresh_token), refresh_token } };
  }

  private mailbox({ method, path, query, body, authorization }: ZohoRequest): Answer {
    const fault = (code: number, errorCode: string, status = 200): Answer => ({ status, body: { status: { code, description: 'Invalid Input' }, data: { errorCode } } });
    const good = (data: unknown): Answer => ({ body: { status: { code: 200, description: 'success' }, data } });
    const token = this.tokens.get(authorization.replace('Zoho-oauthtoken ', ''));
    const session = token && token.endsAt > this.now() ? this.sessions.get(token.session) : undefined;
    if (!session) return fault(404, 'INVALID_OAUTHTOKEN', 404);
    const needs = (right: string) => (session.scopes.includes(right) ? null : fault(403, 'INVALID_OAUTHSCOPE'));
    const at = path.replace('/api/accounts', '');
    if (at === '') return needs('ZohoMail.accounts.READ') ?? good(this.accounts);
    const box = '/7000000001';
    if (at === `${box}/folders`) {
      return needs('ZohoMail.folders.READ') ?? good([
        { folderId: '9000000002777', folderType: 'Inbox', path: '/Clients', folderName: 'Clients' },
        { folderId: INBOX, folderType: 'Inbox', path: '/Inbox', folderName: 'Inbox' },
        { folderId: SENT, folderType: 'Sent', path: '/Sent', folderName: 'Sent' },
        ...Object.entries({ Drafts: DRAFTS, Spam: SPAM, Trash: TRASH }).map(([name, folderId]) => ({ folderId, folderType: name, path: `/${name}`, folderName: name })),
      ]);
    }
    if (at === `${box}/messages/view` && method === 'GET') return needs('ZohoMail.messages.READ') ?? this.list(query, fault, good);
    if (at === `${box}/messages/search` && method === 'GET') return needs('ZohoMail.messages.READ') ?? (/^to:/.test(query.get('searchKey') ?? '') ? this.searchTo(query, good) : this.search(query, fault, good));
    const one = new RegExp(`^${box}/folders/(\\d+)/messages/(\\d+)/(content|header|details)$`).exec(at);
    if (one && method === 'GET') {
      const mail = this.mails.find(({ id, folder }) => id === one[2] && folder === one[1]);
      if (!mail) return needs('ZohoMail.messages.READ') ?? fault(404, 'INVALID_MESSAGE_ID', 404);
      if (needs('ZohoMail.messages.READ')) return needs('ZohoMail.messages.READ')!;
      if (one[3] === 'header') {
        if (this.marksByHeaders) mail.unread = false;
        const headers = { Received: 'by mail.zoho.com', Subject: [mail.subject], ...mail.headers };
        // One text, unless it is asked for otherwise.
        const raw = Object.entries(headers).flatMap(([name, value]) => [value].flat().map((line) => `${name}: ${line}\r\n`)).join('');
        return good({ headerContent: query.get('raw') === 'false' ? headers : raw, messageId: Number(mail.id) });
      }
      if (one[3] === 'details') return good(this.row(mail, true));
      if (this.marks) mail.unread = false;
      this.afterRead?.(mail);
      return good({ messageId: Number(mail.id), content: mail.html + (query.get('includeBlockContent') === 'true' ? mail.quote ?? '' : '') });
    }
    const target = new RegExp(`^${box}/messages/(\\d+)$`).exec(at);
    if (target && method === 'POST') {
      if (needs('ZohoMail.messages.CREATE')) return needs('ZohoMail.messages.CREATE')!;
      const mail = this.mails.find(({ id }) => id === target[1]);
      const { action, fromAddress, toAddress, content } = JSON.parse(body) as Record<string, string>;
      if (action !== 'reply' || !mail || !content) return fault(400, 'JSON_PARSE_ERROR', 400);
      this.answer(mail, { from: fromAddress, to: toAddress, html: content });
      return good({ fromAddress, toAddress });
    }
    throw new Error(`Dusk has no business with ${method} ${path}`);
  }

  /** The mails to one address, without their recipients, as Zoho's own page shows a search. */
  private searchTo(query: URLSearchParams, good: (data: unknown) => Answer): Answer {
    const address = /^to:([^:"\s]+)$/.exec(query.get('searchKey') ?? '')?.[1];
    if (!address) throw new Error('Dusk has no business with this search');
    const found = this.mails.filter((mail) => `${mail.to},${mail.cc}`.includes(address) && mail.at < Number(query.get('receivedTime')) && (this.searchesSent || mail.folder !== SENT));
    return good(found.sort((a, b) => b.at - a.at).slice(0, Number(query.get('limit'))).map((mail) => ({ messageId: mail.id, folderId: mail.folder, threadId: 0, fromAddress: mail.from, subject: mail.subject, receivedtime: mail.at })));
  }

  private list(query: URLSearchParams, fault: (code: number, errorCode: string, status?: number) => Answer, good: (data: unknown) => Answer): Answer {
    const [start, limit] = [Number(query.get('start') ?? 1), Number(query.get('limit') ?? 10)];
    if (!(start >= 1) || !(limit >= 1) || limit > 200) return fault(400, 'EXTRA_KEY_FOUND_IN_JSON', 400);
    const [folder, thread] = [query.get('folderId'), query.get('threadId')];
    // Without a folder, two kinds of mail come only when they are asked for.
    const isHidden = ({ folder: its }: FakeMail) => (its === SENT && query.get('includesent') !== 'true') || (its === ARCHIVE && query.get('includearchive') !== 'true');
    const isWanted = (mail: FakeMail) => (folder === null ? !isHidden(mail) : mail.folder === folder) && (thread === null || (this.knowsTalks && mail.thread === thread)) && (query.get('status') !== 'unread' || mail.unread);
    const found = this.mails.filter(isWanted).sort((a, b) => b.at - a.at || Number(b.id) - Number(a.id));
    return good(found.slice(start - 1, start - 1 + limit).map((mail) => this.row(mail, query.get('includeto') === 'true')));
  }

  private row(mail: FakeMail, hasTo: boolean): Record<string, unknown> {
    return {
      messageId: mail.id, folderId: mail.folder, ...(mail.thread ? { threadId: mail.thread, threadCount: String(this.mails.filter(({ thread }) => thread === mail.thread).length) } : {}), receivedTime: String(mail.at), sentDateInGMT: String(mail.at),
      fromAddress: mail.from, sender: mail.sender, ...(hasTo ? { toAddress: mail.to.replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;') } : {}), ccAddress: mail.cc || 'Not Provided',
      subject: mail.subject, summary: mail.html.replace(/<[^>]*>/g, ' ').trim().slice(0, 100), status: mail.unread ? '0' : '1', ...mail.odd,
    };
  }

  /** What a search brings, in the form that its own page shows. It knows the operators, so a sign that got into a word shows. */
  private search(query: URLSearchParams, fault: (code: number, errorCode: string, status?: number) => Answer, good: (data: unknown) => Answer): Answer {
    const [start, limit, before] = [Number(query.get('start') ?? 1), Number(query.get('limit') ?? 10), Number(query.get('receivedTime') ?? this.now() - 2 * MINUTE)];
    const key = query.get('searchKey') ?? '';
    if (!key || !(start >= 1) || !(limit >= 1) || limit > 200) return fault(400, 'EXTRA_KEY_FOUND_IN_JSON', 400);
    const holds = ({ subject, html, from, sender }: FakeMail, part: string) => {
      const word = /^entire:([^:"]+)$/.exec(part)?.[1];
      if (!word) throw new Error(`Dusk has no business with the search ${key}`);
      return `${subject} ${html} ${from} ${sender}`.toLowerCase().includes(word);
    };
    const found = this.mails.filter((mail) => mail.at < before && ![SPAM, TRASH].includes(mail.folder) && key.split(':or:').some((side) => side.split('::').every((part) => holds(mail, part))))
      .sort((a, b) => b.at - a.at || Number(b.id) - Number(a.id));
    return good(found.slice(start - 1, start - 1 + limit).map((mail) => {
      const { receivedTime, toAddress: _, ccAddress, status, ...row } = this.row(mail, false);
      return { threadId: 0, ...row, receivedtime: receivedTime, status: status === '0' ? 'unread' : 'read', ...(this.searchNamesAll && { toAddress: this.row(mail, true).toAddress, ccAddress }), ...mail.odd };
    }));
  }
}
