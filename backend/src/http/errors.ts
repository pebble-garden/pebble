import type { ContentfulStatusCode } from 'hono/utils/http-status'

/**
 * Every error response has the shape `{ error: { code, message, details? } }`.
 * `code` is stable snake_case the frontend may branch on; `message` is safe to show users.
 */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message)
  }
}

export const badRequest = (code: string, message: string, details?: unknown) => new ApiError(400, code, message, details)
export const unauthorized = (code = 'unauthenticated', message = 'Sign in to continue.') => new ApiError(401, code, message)
export const forbidden = (code: string, message: string) => new ApiError(403, code, message)
export const notFound = (code = 'not_found', message = 'Not found.') => new ApiError(404, code, message)
export const conflict = (code: string, message: string, details?: unknown) => new ApiError(409, code, message, details)
export const unavailable = (code: string, message: string) => new ApiError(503, code, message)
export const tooManyRequests = (retryAfterSeconds: number, message = 'Too many attempts. Please wait and try again.') =>
  new ApiError(429, 'rate_limited', message, { retryAfterSeconds }, { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) })

export function errorBody(error: ApiError) {
  return { error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } }
}
