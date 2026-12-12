import { createServer } from 'node:http';
import { WebPushSender } from './web-push.sender';

/** The sender never connects to a name that resolves to a non-public address (audit B-03). */
describe('WebPushSender destination check', () => {
  const saved = { ...process.env };
  beforeAll(() => {
    process.env.WEB_PUSH_VAPID_PUBLIC_KEY =
      'BHP4ACfXvV8uE98UzA2N97fUQokHUFjIH9YMs-wGIJjhDLfhzTOLV8e4LZsClOcegRgYICe55ZmwcHYN-fHhc4Y';
    process.env.WEB_PUSH_VAPID_PRIVATE_KEY =
      'hYZ22uh4yiji8kAy5MF8YSP4EIoJytarY2LHj-o0NwM';
    process.env.WEB_PUSH_SUBJECT = 'mailto:ops@xmenu.uz';
  });
  afterAll(() => {
    process.env = saved;
  });

  const target = (endpoint: string) => ({
    endpoint,
    p256dh:
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  });
  const options = { ttl: 60, topic: 'abc' };

  it('a loopback endpoint is rejected without a retry and nothing connects', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address() as { port: number };
      // localhost resolves to 127.0.0.1 / ::1: not public
      const result = await new WebPushSender().send(
        target(`https://localhost:${port}/x`),
        '{}',
        options,
      );
      expect(result).toEqual({ kind: 'rejected', status: 0 });
      expect(hits).toBe(0);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
