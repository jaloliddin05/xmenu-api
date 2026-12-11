import { isPushEndpoint, isPushServiceHost } from './push-endpoint';

describe('push endpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://par02p.notify.windows.com/w/?token=abc',
    'https://web.push.apple.com/abc',
    'https://FCM.GoogleAPIs.com/fcm/send/abc',
  ])('accepts %s', (url) => expect(isPushEndpoint(url)).toBe(true));

  it.each([
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://10.0.0.5/x',
    'https://redis/x',
    'https://localhost/x',
    'https://evilfcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.com/x',
    'https://evil.com/fcm.googleapis.com',
    'https://user:pass@fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'not a url',
    '',
  ])('refuses %s', (url) => expect(isPushEndpoint(url)).toBe(false));

  it('refuses non-strings', () =>
    expect(isPushEndpoint(undefined)).toBe(false));

  it('matches hosts by exact name or dotted suffix only', () => {
    expect(isPushServiceHost('web.push.apple.com')).toBe(true);
    expect(isPushServiceHost('a.b.notify.windows.com')).toBe(true);
    expect(isPushServiceHost('xnotify.windows.com')).toBe(false);
  });
});
