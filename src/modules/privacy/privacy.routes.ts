import type { FastifyInstance } from 'fastify';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';
import * as svc from './privacy.service.js';

const pin = z.string().regex(/^\d{4,8}$/, 'PIN de 4 a 8 dígitos');
const settingsSchema = z.object({
  hideOnOpen: z.boolean().optional(),
  autoHideMinutes: z.union([z.literal(1), z.literal(5), z.literal(15)]).optional(),
}).strict();
// The library validates the rest; here only what the routes themselves read.
const webauthnResponse = z.object({ id: z.string().min(1), response: z.object({ clientDataJSON: z.string().min(1) }).passthrough() }).passthrough();
const registerSchema = z.object({ response: webauthnResponse, deviceName: z.string().trim().min(1).max(60) });
const authSchema = z.object({ response: webauthnResponse });
const idParam = z.object({ id: z.string().uuid() });

export async function privacyRoutes(app: FastifyInstance) {
  app.get('/privacy', async (req) => svc.getPrivacy(req.actor.userId));
  app.patch('/privacy', async (req) => svc.updatePrivacy(req.actor.userId, settingsSchema.parse(req.body)));

  app.put('/privacy/pin', async (req) => svc.setPin(req.actor.userId, z.object({ pin: pin.nullable() }).parse(req.body).pin));
  app.post('/privacy/pin/verify', async (req) => {
    await svc.verifyPin(req.actor.userId, z.object({ pin }).parse(req.body).pin);
    return { ok: true };
  });

  app.post('/privacy/webauthn/register/options', async (req) => svc.registrationOptions(req.actor.userId));
  app.post('/privacy/webauthn/register/verify', async (req, reply) => {
    const body = registerSchema.parse(req.body);
    return reply.code(201).send(await svc.verifyRegistration(req.actor.userId, body.response as unknown as RegistrationResponseJSON, body.deviceName));
  });
  app.delete('/privacy/webauthn/credentials/:id', async (req) => svc.removeCredential(req.actor.userId, idParam.parse(req.params).id));
  app.post('/privacy/webauthn/auth/options', async (req) => svc.authenticationOptions(req.actor.userId));
  app.post('/privacy/webauthn/auth/verify', async (req) => {
    await svc.verifyAuthentication(req.actor.userId, authSchema.parse(req.body).response as unknown as AuthenticationResponseJSON);
    return { ok: true };
  });
}
