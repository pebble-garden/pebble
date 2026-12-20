import { Hono } from 'hono'
import { UuidSchema } from '../../../shared/api.js'
import { CreateSearchLocationSchema, GeocodeRequestSchema, ReverseGeocodeRequestSchema } from '../../../shared/search-locations.js'
import { requireUser } from '../auth/middleware.js'
import type { AppEnv } from '../context.js'
import { rateLimit, type Limit } from '../http/rate-limit.js'
import { body, param } from '../http/validate.js'
import { createLocation, findPlaces, getLocation, nameArea } from './service.js'

// The two lookups share one allowance, because both call the geocoder. They are POSTs so that
// what a user types and where they put the pin travel in the body, not in a URL.
const lookups: Limit = { name: 'locations.geocode', max: 60, windowSeconds: 60 }

/** Mounted at `/api/locations`. */
export function locationsRoutes() {
  const app = new Hono<AppEnv>()
  app.use(requireUser)

  app.post('/geocode', rateLimit(lookups), async c => {
    const { query } = await body(c, GeocodeRequestSchema)
    return c.json({ places: await findPlaces(c.var.deps.geocoder, query) })
  })
  app.post('/reverse-geocode', rateLimit(lookups), async c => {
    const { center } = await body(c, ReverseGeocodeRequestSchema)
    return c.json({ areaLabel: await nameArea(c.var.deps.geocoder, center) })
  })
  app.post('/', rateLimit({ name: 'locations.create', max: 30, windowSeconds: 60 }), async c =>
    c.json(await createLocation(c.var.deps, c.var.user.id, await body(c, CreateSearchLocationSchema)), 201))
  app.get('/:locationId', async c =>
    c.json(await getLocation(c.var.deps.db, c.var.user.id, param(c, 'locationId', UuidSchema))))

  return app
}
