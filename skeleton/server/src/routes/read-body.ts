import type { Context } from 'hono';
import type { Result } from '@marrow/core';
import type { HttpError } from '../http-errors';

/** Parses a JSON request body. A missing or unparseable body is an INVALID_REQUEST. */
export async function readJsonBody(c: Context): Promise<Result<unknown, HttpError>> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return {
      ok: false,
      error: { code: 'INVALID_REQUEST', message: 'the request body is missing or is not valid JSON' },
    };
  }
}
