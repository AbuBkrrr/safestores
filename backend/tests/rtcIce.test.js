const { request } = require('./helpers/app');
const { createSuperAdmin, superToken } = require('./helpers/factories');
const crypto = require('crypto');

describe('Support call relay (TURN)', () => {
  afterEach(() => { delete process.env.TURN_URL; delete process.env.TURN_SECRET; });
  it('makes time-limited credentials from a coturn shared secret', async () => {
    process.env.TURN_URL = 'turn:102.68.85.97:3478'; process.env.TURN_SECRET = 'shared-secret';
    const sa = { Authorization: `Bearer ${superToken(await createSuperAdmin())}` };
    const r = await request().get('/api/rtc/ice').set(sa);
    const turn = r.body.iceServers.find((x) => x.username);
    expect(turn.urls).toEqual(['turn:102.68.85.97:3478']);
    expect(Number(turn.username.split(':')[0])).toBeGreaterThan(Date.now() / 1000);
    expect(turn.credential).toBe(crypto.createHmac('sha1', 'shared-secret').update(turn.username).digest('base64'));
  });
  it('needs sign-in', async () => { expect((await request().get('/api/rtc/ice')).status).toBe(401); });
});
