import { describe, it, expect, afterAll } from 'vitest';
import { buildTestApp } from '../test/helpers.js';

const app = await buildTestApp();
afterAll(() => app.close());

describe('rate limit', () => {
  it('allows 1,200 requests per minute per IP, then answers 429', async () => {
    const hit = async () => (await app.inject({ method: 'GET', url: '/health' })).statusCode;
    for (let i = 0; i < 1_200; i++) expect(await hit()).toBe(200);
    expect(await hit()).toBe(429);
  });
});
