import { BRAND } from '@dusk/shared/brand';
import { asRecord, callService, LIST_ANSWER, ServiceError, statusProblem } from './http.js';
import { isReadingCall, type SignInService } from './services.js';

/**
 * Asks a service's reading tools over HTTP (the Model Context Protocol): a greeting, then one call
 * per list. Tool names and arguments are Dusk's own. What comes back is data, and nothing in it is
 * followed.
 */

/** Asked for in the greeting. The four services all speak it. */
const PROTOCOL_VERSION = '2025-06-18';

export interface ToolCallOptions {
  accessToken: string;
  signal?: AbortSignal;
}

interface Greeting {
  /** Null for a service that keeps no session of its own. */
  sessionId: string | null;
  version: string;
}

interface RpcAnswer {
  result?: Record<string, unknown>;
  error?: Record<string, unknown>;
}

/** The answer to one request in a JSON body, which may also be a list of messages. */
function findAnswer(value: unknown, id: number): RpcAnswer | null {
  for (const message of Array.isArray(value) ? value : [value]) {
    const record = asRecord(message);
    if (record?.id !== id) continue;
    const result = asRecord(record.result);
    const error = asRecord(record.error);
    if (result || error) return { ...(result ? { result } : {}), ...(error ? { error } : {}) };
  }
  return null;
}

/** Reads an event stream piece by piece and stops at the answer: a service may keep the stream open after it. */
class StreamReader {
  answer: RpcAnswer | null = null;
  /** The event that is still coming, in the pieces it came in, so none of them is looked at twice. */
  private event: string[] = [];
  /** Its last characters: the blank line that ends an event may be split between two pieces. */
  private end = '';

  constructor(private readonly id: number) {}

  /** True once the answer is there. */
  push(piece: string): boolean {
    let rest = piece;
    while (!this.answer) {
      const seen = this.end + rest;
      const blank = /\r\n\r\n|\n\n|\r\r/.exec(seen);
      if (!blank) {
        this.event.push(rest);
        this.end = seen.slice(-3);
        return false;
      }
      const cut = blank.index + blank[0].length - this.end.length;
      this.read(this.event.join('') + rest.slice(0, cut));
      this.event = [];
      this.end = '';
      rest = rest.slice(cut);
    }
    return true;
  }

  /** The last event may end with the stream and no blank line. */
  finish(): RpcAnswer | null {
    if (!this.answer) this.read(this.event.join(''));
    return this.answer;
  }

  private read(event: string) {
    const data = event
      .split(/\r\n|\n|\r/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5))
      .join('\n');
    if (!data.trim()) return;
    try {
      this.answer = findAnswer(JSON.parse(data), this.id);
    } catch {
      // Not a message for Dusk.
    }
  }
}

const NO_SUCH_TOOL = /unknown tool|\btool\b.{0,80}\bnot found|no such tool|method not found/i;

function toolProblem(text: string): ServiceError {
  return new ServiceError(NO_SUCH_TOOL.test(text) ? 'no_such_tool' : 'tool_failed');
}

/** The data of a tool's answer: its structured part, or its text read as JSON. */
function toolData(result: Record<string, unknown>): unknown {
  const texts = (Array.isArray(result.content) ? result.content : [])
    .map((block) => asRecord(block)?.text)
    .filter((text): text is string => typeof text === 'string');
  if (result.isError === true) throw toolProblem(texts.join(' ').slice(0, 500));
  const structured = asRecord(result.structuredContent);
  if (structured) {
    const keys = Object.keys(structured);
    return keys.length === 1 && keys[0] === 'result' ? structured.result : structured;
  }
  for (const text of texts) {
    try {
      return JSON.parse(text);
    } catch {
      // Words around the data are skipped. The data is one block of JSON.
    }
  }
  throw new ServiceError('unexpected');
}

export class ToolsClient {
  private greeting: Greeting | null = null;
  private greetingNow: Promise<Greeting> | null = null;
  private lastId = 0;

  constructor(
    private readonly service: SignInService,
    private readonly deps: { fetch: typeof fetch; now: () => number }
  ) {}

  /** Calls one reading tool and returns its data. A call that is not on the service's list is not sent. */
  async call(tool: string, args: Record<string, unknown>, options: ToolCallOptions): Promise<unknown> {
    if (!isReadingCall(this.service, tool, args)) throw new Error(`${tool} is not on the list of reading calls.`);
    const ask = async (greeting: Greeting) => {
      const id = ++this.lastId;
      return this.post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool, arguments: args } }, id, greeting, options);
    };
    const kept = this.greeting;
    let { answer, dropped } = await ask(kept ?? (await this.greet(options.accessToken)));
    if (dropped && kept) {
      // The service dropped the session it gave out earlier. One new greeting starts another.
      if (this.greeting === kept) this.greeting = null;
      ({ answer, dropped } = await ask(await this.greet(options.accessToken)));
    }
    if (dropped || !answer) throw new ServiceError('unexpected');
    if (answer.error) {
      throw toolProblem(`${answer.error.code === -32601 ? 'method not found' : ''} ${String(answer.error.message ?? '')}`.slice(0, 500));
    }
    return toolData(answer.result!);
  }

  /** Reads that start together share one greeting. */
  private async greet(accessToken: string): Promise<Greeting> {
    if (this.greeting) return this.greeting;
    this.greetingNow ??= this.sayHello({ accessToken }).finally(() => {
      this.greetingNow = null;
    });
    this.greeting = await this.greetingNow;
    return this.greeting;
  }

  private async sayHello(options: ToolCallOptions): Promise<Greeting> {
    const id = ++this.lastId;
    const { answer, headers } = await this.post(
      { jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: BRAND.name, version: '1' } } },
      id, null, options
    );
    const version = answer?.result?.protocolVersion;
    if (typeof version !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(version)) throw new ServiceError('unexpected');
    const sessionId = headers.get('mcp-session-id');
    const greeting = { sessionId: sessionId && /^[\x21-\x7e]{1,1024}$/.test(sessionId) ? sessionId : null, version };
    // The service gets to hear that its answer arrived. What it says to that changes nothing.
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, null, greeting, options).catch(() => undefined);
    return greeting;
  }

  /** Sends one message. `id` is null for one that has no answer. */
  private async post(
    message: Record<string, unknown>, id: number | null, greeting: Greeting | null, options: ToolCallOptions
  ): Promise<{ answer: RpcAnswer | null; dropped: boolean; headers: Headers }> {
    const stream = id === null ? null : new StreamReader(id);
    const isStream = (headers: Headers) => /^text\/event-stream\b/i.test(headers.get('content-type') ?? '');
    const response = await callService(this.deps.fetch, this.service.resource, {
      method: 'POST',
      headers: {
        ...this.service.headers,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${options.accessToken}`,
        ...(greeting ? { 'MCP-Protocol-Version': greeting.version } : {}),
        ...(greeting?.sessionId ? { 'Mcp-Session-Id': greeting.sessionId } : {}),
      },
      body: JSON.stringify(message),
      limits: LIST_ANSWER,
      signal: options.signal,
      enough: (piece, headers) => stream !== null && isStream(headers) && stream.push(piece),
    });
    const { status, headers } = response;
    if (status === 401) throw new ServiceError('signed_out');
    // A service that greets with 404 has these tools turned off for this person.
    if (status === 403 || (status === 404 && !greeting)) throw new ServiceError('forbidden');
    const problem = statusProblem(response, this.deps.now());
    if (problem) throw problem;
    if ((status === 404 || status === 400) && greeting?.sessionId) return { answer: null, dropped: true, headers };
    if (status > 299) throw new ServiceError('unexpected');
    if (!stream) return { answer: null, dropped: false, headers };
    if (isStream(headers)) return { answer: stream.finish(), dropped: false, headers };
    try {
      return { answer: findAnswer(JSON.parse(response.body), id!), dropped: false, headers };
    } catch {
      throw new ServiceError('unexpected');
    }
  }
}
