import { Hono } from 'hono'
import { RequestIdSchema } from '../../../shared/api.js'
import { SubmitReportSchema } from '../../../shared/reports.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit } from '../http/rate-limit.js'
import { body, param } from '../http/validate.js'
import { getReportReceipt, submitReport } from './service.js'

/** Mounted at `/api/reports`. */
export function reportsRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.post('/', rateLimit({ name: 'reports.submit', max: 30, windowSeconds: 60 }), async c =>
    c.json(await submitReport(c.var.deps, c.var.user.id, await body(c, SubmitReportSchema)), 201))
  app.get('/:requestId', async c => c.json(await getReportReceipt(c.var.deps.db, c.var.user.id, param(c, 'requestId', RequestIdSchema))))

  return app
}
