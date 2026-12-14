import { z } from 'zod'

export const PasswordSchema = z.string().min(8, 'Use at least 8 characters.').max(128, 'Use at most 128 characters.')
export const EmailSchema = z.string().trim().max(254).pipe(z.email('Enter a valid email address.'))
const Token = z.string().min(16).max(200)

export const SignUpRequest = z.object({ email: EmailSchema, password: PasswordSchema }).strict()
export const SignInRequest = z.object({ email: EmailSchema, password: z.string().min(1).max(128) }).strict()
export const EmailOnlyRequest = z.object({ email: EmailSchema }).strict()
export const TokenRequest = z.object({ token: Token }).strict()
export const RefreshRequest = z.object({ refreshToken: Token }).strict()
export const ResetPasswordRequest = z.object({ token: Token, password: PasswordSchema }).strict()
export const ChangePasswordRequest = z.object({ password: PasswordSchema, code: z.string().regex(/^\d{6}$/).optional() }).strict()
export const ExchangeRequest = z.object({ code: Token }).strict()

export const AuthUser = z.object({
  id: z.uuid(),
  email: z.string(),
  emailConfirmed: z.boolean(),
  hasPassword: z.boolean(),
  providers: z.array(z.enum(['email', 'google'])),
  createdAt: z.string(),
})
export type AuthUser = z.infer<typeof AuthUser>

export const Session = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().int().positive(),
  user: AuthUser,
})
export type Session = z.infer<typeof Session>

export const EmailChangeResult = z.object({ status: z.enum(['pending', 'changed']), email: z.string() })

/** Error codes the auth API may return that the app branches on. */
export type AuthErrorCode =
  | 'invalid_credentials' | 'email_not_confirmed' | 'user_banned' | 'link_expired'
  | 'invalid_refresh_token' | 'reauthentication_needed' | 'reauthentication_not_valid'
  | 'same_password' | 'same_email' | 'email_exists' | 'rate_limited' | 'google_unavailable'
