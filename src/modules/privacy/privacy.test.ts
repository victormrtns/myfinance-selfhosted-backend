import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { buildTestApp, authHeader, resetDb } from '../../../test/helpers.js';
import { prisma } from '../../shared/db/prisma.js';

const app = await buildTestApp();
afterAll(() => app.close());
beforeEach(resetDb);

const h = authHeader();
const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers: h, payload });
const code = (r: { json(): { error?: { code?: string } } }) => r.json().error?.code;

// ── A software platform authenticator: real ES256 keys and signatures, so nothing in the verification is mocked. ──
const ORIGIN = 'http://localhost:5173';
const RP_ID = 'localhost';
const b64 = (b: Buffer) => b.toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const clientData = (type: string, challenge: string, origin: string) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

class Authenticator {
  readonly credId = randomBytes(16);
  private readonly key: KeyObject;
  private readonly cose: Buffer;
  counter = 0;
  constructor() {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.key = pair.privateKey;
    const jwk = pair.publicKey.export({ format: 'jwk' });
    // COSE EC2 key as CBOR: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
    this.cose = Buffer.concat([Buffer.from('a50102032620012158' + '20', 'hex'), Buffer.from(jwk.x!, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(jwk.y!, 'base64url')]);
  }
  register(challenge: string, { origin = ORIGIN, rpId = RP_ID } = {}) {
    const len = Buffer.alloc(2); len.writeUInt16BE(this.credId.length);
    const authData = Buffer.concat([sha256(rpId), Buffer.from([0x45]), u32(this.counter), Buffer.alloc(16), len, this.credId, this.cose]); // flags: UP | UV | AT
    // CBOR: {"fmt": "none", "attStmt": {}, "authData": bytes}
    const attestationObject = Buffer.concat([Buffer.from('a363666d74646e6f6e656761747453746d74a0686175746844617461' + '58', 'hex'), Buffer.from([authData.length]), authData]);
    return {
      id: b64(this.credId), rawId: b64(this.credId), type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64(clientData('webauthn.create', challenge, origin)), attestationObject: b64(attestationObject), transports: ['internal'] },
    };
  }
  assert(challenge: string, { origin = ORIGIN, rpId = RP_ID, bump = true } = {}) {
    if (bump) this.counter++;
    const authData = Buffer.concat([sha256(rpId), Buffer.from([0x05]), u32(this.counter)]); // flags: UP | UV
    const cdj = clientData('webauthn.get', challenge, origin);
    return {
      id: b64(this.credId), rawId: b64(this.credId), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64(cdj), authenticatorData: b64(authData), signature: b64(sign('sha256', Buffer.concat([authData, sha256(cdj)]), this.key)) },
    };
  }
}

const regOptions = async () => (await call('POST', '/privacy/webauthn/register/options')).json();
const authOptions = async () => (await call('POST', '/privacy/webauthn/auth/options')).json();
const regVerify = (response: object, deviceName = 'iPhone') => call('POST', '/privacy/webauthn/register/verify', { response, deviceName });
const authVerify = (response: object) => call('POST', '/privacy/webauthn/auth/verify', { response });
async function enrolled() {
  const device = new Authenticator();
  const r = await regVerify(device.register((await regOptions()).challenge));
  expect(r.statusCode).toBe(201);
  return device;
}

describe('privacy settings', () => {
  it('defaults: hide on open, 5 minutes, nothing registered', async () => {
    expect((await call('GET', '/privacy')).json()).toEqual({ hideOnOpen: true, autoHideMinutes: 5, hasPin: false, pinLockedUntil: null, credentials: [] });
  });
  it('saves hideOnOpen and the 1/5/15 timer, nothing else', async () => {
    expect((await call('PATCH', '/privacy', { hideOnOpen: false, autoHideMinutes: 15 })).json()).toMatchObject({ hideOnOpen: false, autoHideMinutes: 15 });
    expect((await call('PATCH', '/privacy', { autoHideMinutes: 1 })).json()).toMatchObject({ hideOnOpen: false, autoHideMinutes: 1 });
    expect((await call('PATCH', '/privacy', { autoHideMinutes: 10 })).statusCode).toBe(400);
    expect((await call('PATCH', '/privacy', { pinHash: 'x' })).statusCode).toBe(400);
  });
  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: '/privacy' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/privacy/pin/verify', payload: { pin: '1234' } })).statusCode).toBe(401);
  });
});

describe('privacy PIN', () => {
  const verify = (pin: string) => call('POST', '/privacy/pin/verify', { pin });
  const settings = () => prisma.userSettings.findFirstOrThrow();

  it('accepts 4 to 8 digits only and stores a salted hash, never the PIN', async () => {
    for (const bad of ['123', '123456789', '12a4', '']) expect((await call('PUT', '/privacy/pin', { pin: bad })).statusCode).toBe(400);
    const r = await call('PUT', '/privacy/pin', { pin: '482915' });
    expect(r.json()).toMatchObject({ hasPin: true });
    expect(r.body).not.toContain('scrypt');
    const { pinHash } = await settings();
    expect(pinHash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(pinHash).not.toContain('482915');
    await call('PUT', '/privacy/pin', { pin: '482915' });
    expect((await settings()).pinHash).not.toBe(pinHash); // new salt each time
  });

  it('right PIN passes; a wrong one counts a try and a right one clears the count', async () => {
    await call('PUT', '/privacy/pin', { pin: '4829' });
    expect((await verify('4829')).json()).toEqual({ ok: true });
    const wrong = await verify('0000');
    expect(wrong.statusCode).toBe(403);
    expect(code(wrong)).toBe('PIN_INVALID');
    expect(wrong.json().error.message).toContain('Restam 4 tentativas');
    expect((await settings()).pinFailedCount).toBe(1);
    expect((await verify('4829')).statusCode).toBe(200);
    expect((await settings()).pinFailedCount).toBe(0);
  });

  it('locks for 15 minutes after 5 wrong tries: even the right PIN is refused until it expires', async () => {
    await call('PUT', '/privacy/pin', { pin: '4829' });
    for (let i = 0; i < 4; i++) expect(code(await verify('0000'))).toBe('PIN_INVALID');
    const fifth = await verify('0000');
    expect(fifth.statusCode).toBe(429);
    expect(code(fifth)).toBe('PIN_LOCKED');
    const until = (await settings()).pinLockedUntil!;
    expect(Math.round((until.getTime() - Date.now()) / 60_000)).toBe(15);
    expect(code(await verify('4829'))).toBe('PIN_LOCKED');
    expect((await call('GET', '/privacy')).json().pinLockedUntil).toBe(until.toISOString());

    await prisma.userSettings.updateMany({ data: { pinLockedUntil: new Date(Date.now() - 1000) } });
    expect((await call('GET', '/privacy')).json().pinLockedUntil).toBeNull();
    expect(code(await verify('0000'))).toBe('PIN_INVALID'); // a fresh set of tries
    expect((await verify('4829')).statusCode).toBe(200);
  });

  it('parallel guesses cannot get more than 5 tries between them', async () => {
    await call('PUT', '/privacy/pin', { pin: '4829' });
    const codes = (await Promise.all(Array.from({ length: 12 }, (_, i) => verify(String(1000 + i))))).map(code);
    expect(codes.filter((c) => c === 'PIN_INVALID').length).toBeLessThanOrEqual(4);
    expect(codes.every((c) => c === 'PIN_INVALID' || c === 'PIN_LOCKED')).toBe(true);
    expect(code(await verify('4829'))).toBe('PIN_LOCKED');
  });

  it('no PIN registered: nothing to verify; removing it works', async () => {
    expect(code(await verify('4829'))).toBe('PIN_NOT_SET');
    await call('PUT', '/privacy/pin', { pin: '4829' });
    expect((await call('PUT', '/privacy/pin', { pin: null })).json()).toMatchObject({ hasPin: false });
    expect(code(await verify('4829'))).toBe('PIN_NOT_SET');
  });
});

describe('privacy WebAuthn', () => {
  it('asks for a platform authenticator with user verification, on the configured rpId', async () => {
    const o = await regOptions();
    expect(o.rp).toEqual({ name: 'MaiLaife', id: RP_ID });
    expect(o.authenticatorSelection).toMatchObject({ authenticatorAttachment: 'platform', userVerification: 'required' });
    expect(o.attestation).toBe('none');
    const row = await prisma.webauthnChallenge.findFirstOrThrow();
    expect(row).toMatchObject({ kind: 'registration', challenge: o.challenge });
    expect(Math.round((row.expiresAt.getTime() - Date.now()) / 1000)).toBeGreaterThan(110);
    expect(row.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(120_000);
    expect((await regOptions()).challenge).not.toBe(o.challenge);
  });

  it('registers a device, lists it by name and removes it', async () => {
    const device = new Authenticator();
    const r = await regVerify(device.register((await regOptions()).challenge), '  iPhone do Victor ');
    expect(r.statusCode).toBe(201);
    const [cred] = r.json().credentials;
    expect(cred).toMatchObject({ deviceName: 'iPhone do Victor', lastUsedAt: null });
    expect(Object.keys(cred).sort()).toEqual(['createdAt', 'deviceName', 'id', 'lastUsedAt']); // no key material leaves the server
    expect(await prisma.webauthnChallenge.count()).toBe(0);
    expect((await regOptions()).excludeCredentials).toEqual([{ id: b64(device.credId), type: 'public-key', transports: ['internal'] }]);

    expect((await call('DELETE', `/privacy/webauthn/credentials/${cred.id}`)).json().credentials).toEqual([]);
    expect((await call('DELETE', `/privacy/webauthn/credentials/${cred.id}`)).statusCode).toBe(404);
    expect(code(await call('POST', '/privacy/webauthn/auth/options'))).toBe('WEBAUTHN_NO_CREDENTIAL');
  });

  it('verifies an assertion, updates the signature counter and lastUsedAt', async () => {
    const device = await enrolled();
    const o = await authOptions();
    expect(o).toMatchObject({ rpId: RP_ID, userVerification: 'required', allowCredentials: [{ id: b64(device.credId) }] });
    expect((await authVerify(device.assert(o.challenge))).json()).toEqual({ ok: true });
    let row = await prisma.webauthnCredential.findFirstOrThrow();
    expect(Number(row.counter)).toBe(1);
    expect(row.lastUsedAt).not.toBeNull();
    expect((await authVerify(device.assert((await authOptions()).challenge))).statusCode).toBe(200);
    row = await prisma.webauthnCredential.findFirstOrThrow();
    expect(Number(row.counter)).toBe(2);
  });

  it('refuses a counter that did not move forward (cloned authenticator)', async () => {
    const device = await enrolled();
    expect((await authVerify(device.assert((await authOptions()).challenge))).statusCode).toBe(200);
    const replayed = await authVerify(device.assert((await authOptions()).challenge, { bump: false }));
    expect(code(replayed)).toBe('WEBAUTHN_FAILED');
    expect(Number((await prisma.webauthnCredential.findFirstOrThrow()).counter)).toBe(1);
  });

  it('refuses a reused challenge, on registration and on authentication', async () => {
    const first = new Authenticator();
    const { challenge } = await regOptions();
    expect((await regVerify(first.register(challenge))).statusCode).toBe(201);
    const again = await regVerify(new Authenticator().register(challenge));
    expect(again.statusCode).toBe(400);
    expect(code(again)).toBe('WEBAUTHN_CHALLENGE');
    expect(await prisma.webauthnCredential.count()).toBe(1);

    const o = await authOptions();
    const assertion = first.assert(o.challenge);
    expect((await authVerify(assertion)).statusCode).toBe(200);
    expect(code(await authVerify(assertion))).toBe('WEBAUTHN_CHALLENGE'); // the exact replay
    expect(code(await authVerify(first.assert(o.challenge)))).toBe('WEBAUTHN_CHALLENGE'); // a fresh signature over the old challenge
  });

  it('a challenge is spent even when the verification fails', async () => {
    const device = await enrolled();
    const { challenge } = await authOptions();
    expect(code(await authVerify(device.assert(challenge, { origin: 'https://evil.example' })))).toBe('WEBAUTHN_FAILED');
    expect(code(await authVerify(device.assert(challenge)))).toBe('WEBAUTHN_CHALLENGE');
  });

  it('refuses an expired challenge', async () => {
    const device = new Authenticator();
    const reg = await regOptions();
    await prisma.webauthnChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(code(await regVerify(device.register(reg.challenge)))).toBe('WEBAUTHN_CHALLENGE');
    expect(await prisma.webauthnCredential.count()).toBe(0);

    const ok = await enrolled();
    const o = await authOptions();
    await prisma.webauthnChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(code(await authVerify(ok.assert(o.challenge)))).toBe('WEBAUTHN_CHALLENGE');
    await authOptions(); // asking again sweeps the expired rows
    expect(await prisma.webauthnChallenge.count()).toBe(1);
  });

  it('refuses a challenge the server never issued, and one issued for the other ceremony', async () => {
    const device = await enrolled();
    expect(code(await authVerify(device.assert(b64(randomBytes(32)))))).toBe('WEBAUTHN_CHALLENGE');
    expect(code(await authVerify(device.assert((await regOptions()).challenge)))).toBe('WEBAUTHN_CHALLENGE');
    expect(code(await authVerify({ id: 'x', response: { clientDataJSON: 'not-json' } }))).toBe('WEBAUTHN_CHALLENGE');
  });

  it('refuses the wrong origin and the wrong rpId', async () => {
    const device = new Authenticator();
    expect(code(await regVerify(device.register((await regOptions()).challenge, { origin: 'https://evil.example' })))).toBe('WEBAUTHN_FAILED');
    expect(code(await regVerify(device.register((await regOptions()).challenge, { rpId: 'evil.example' })))).toBe('WEBAUTHN_FAILED');
    expect(await prisma.webauthnCredential.count()).toBe(0);

    const ok = await enrolled();
    expect(code(await authVerify(ok.assert((await authOptions()).challenge, { origin: 'https://evil.example' })))).toBe('WEBAUTHN_FAILED');
    expect(code(await authVerify(ok.assert((await authOptions()).challenge, { rpId: 'evil.example' })))).toBe('WEBAUTHN_FAILED');
    expect((await authVerify(ok.assert((await authOptions()).challenge))).statusCode).toBe(200);
  });

  it('refuses a credential that is not registered and a forged signature', async () => {
    const device = await enrolled();
    expect(code(await authVerify(new Authenticator().assert((await authOptions()).challenge)))).toBe('WEBAUTHN_FAILED');
    const forged = device.assert((await authOptions()).challenge);
    forged.response.signature = new Authenticator().assert('x').response.signature;
    expect(code(await authVerify(forged))).toBe('WEBAUTHN_FAILED');
  });
});
