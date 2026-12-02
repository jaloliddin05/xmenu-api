import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import type { AddressInfo } from 'net';

export interface FakeSmsxabarnomaCall {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: any;
}

type Reply = { status?: number; body?: unknown } | 'drop';
type Handler = (call: FakeSmsxabarnomaCall) => Reply | undefined;

/**
 * In-process smsxabarnoma.uz API for unit tests: answers by "METHOD path" handlers and records every call. Tests
 * point SMSXABARNOMA_BASE_URL at `url`. A handler may answer 'drop': the connection is destroyed without an answer.
 */
export class FakeSmsxabarnomaServer {
  readonly calls: FakeSmsxabarnomaCall[] = [];
  private readonly handlers = new Map<string, Handler>();
  private server?: Server;
  url = '';

  on(route: string, handler: Handler | Reply): this {
    this.handlers.set(
      route,
      typeof handler === 'function' ? handler : () => handler,
    );
    return this;
  }

  callsTo(route: string): FakeSmsxabarnomaCall[] {
    return this.calls.filter((c) => `${c.method} ${c.path}` === route);
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      void readBody(req).then((raw) => this.answer(req, res, raw));
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(0, '127.0.0.1', resolve),
    );
    const { port } = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${port}/api/v1`;
    return this;
  }

  private answer(req: IncomingMessage, res: ServerResponse, raw: string) {
    const call: FakeSmsxabarnomaCall = {
      method: req.method ?? '',
      path: (req.url ?? '').replace(/^\/api\/v1/, ''),
      headers: req.headers,
      body: raw ? JSON.parse(raw) : undefined,
    };
    this.calls.push(call);
    const reply = this.handlers.get(`${call.method} ${call.path}`)?.(call) ?? {
      status: 404,
      body: { code: 'NOT_FOUND' },
    };
    if (reply === 'drop') {
      req.socket.destroy();
      return;
    }
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply.body ?? {}));
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    req.on('end', () => resolve(raw));
  });
}
