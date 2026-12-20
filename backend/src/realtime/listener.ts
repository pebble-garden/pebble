import pg from 'pg'

const RETRY_FIRST_MS = 250
const RETRY_MAX_MS = 15_000
const PROBE_INTERVAL_MS = 20_000
const PROBE_TIMEOUT_MS = 10_000

/** How the listener's connection names itself in `pg_stat_activity`. */
export const LISTENER_APPLICATION_NAME = 'pebble-realtime'

export interface ListenerTimings {
  /** The wait before the first attempt to subscribe again. It doubles with each failure, up to `retryMaxMs`. */
  retryFirstMs?: number
  retryMaxMs?: number
  /** How often the connection is asked whether it still answers. */
  probeIntervalMs?: number
  /** How long connecting, subscribing or answering may take before the connection counts as lost. */
  probeTimeoutMs?: number
}

export interface Listener {
  close(): Promise<void>
}

/**
 * The end of a log line about a lost connection. Losing it is expected and mends itself, so the
 * line says why and carries no stack. A refused connection can come without a message.
 */
function cause(error: unknown) {
  if (!(error instanceof Error)) return ''
  return `: ${error.message || ('code' in error ? String(error.code) : error.name)}`
}

/**
 * Subscribes to a NOTIFY channel on a connection of its own and keeps the subscription for as
 * long as the process runs. NOTIFY reaches only the connections that listen at that moment, so
 * when the connection is lost (the database restarts or fails over, the network drops it, it
 * stops answering) a new one is opened and subscribed, with growing waits between attempts until
 * the database is back. `onResubscribed` is then called: whatever was notified in between never
 * arrived.
 *
 * Rejects when the first subscription fails, so that a process which cannot reach its database
 * does not start.
 */
export async function listen(options: {
  databaseUrl: string
  channel: string
  onNotification: (payload: string) => void
  onResubscribed: () => void
  timings?: ListenerTimings
}): Promise<Listener> {
  const { databaseUrl, channel, onNotification, onResubscribed } = options
  const retryFirstMs = options.timings?.retryFirstMs ?? RETRY_FIRST_MS
  const retryMaxMs = options.timings?.retryMaxMs ?? RETRY_MAX_MS
  const probeIntervalMs = options.timings?.probeIntervalMs ?? PROBE_INTERVAL_MS
  const probeTimeoutMs = options.timings?.probeTimeoutMs ?? PROBE_TIMEOUT_MS

  let subscribed: pg.Client | null = null
  let closed = false
  let failures = 0
  let retry: NodeJS.Timeout | undefined

  async function subscribe() {
    const client = new pg.Client({
      connectionString: databaseUrl,
      application_name: LISTENER_APPLICATION_NAME,
      connectionTimeoutMillis: probeTimeoutMs,
      query_timeout: probeTimeoutMs,
      keepAlive: true,
    })
    let lost = false
    const drop = (reason?: unknown) => {
      if (lost) return
      lost = true
      client.end().catch(() => {})
      if (subscribed !== client) return
      subscribed = null
      if (closed) return
      console.error(`[realtime] the listener lost its connection${cause(reason)}`)
      resubscribeLater()
    }
    // A connection that breaks emits `error`, which ends the process when nothing handles it,
    // and then `end`. One that the server closes in good order emits only `end`.
    client.on('error', drop)
    client.on('end', () => drop())
    client.on('notification', message => {
      if (message.channel === channel && message.payload !== undefined) onNotification(message.payload)
    })
    try {
      await client.connect()
      await client.query(`listen ${channel}`)
    } catch (error) {
      drop()
      throw error
    }
    if (closed || lost) {
      drop()
      throw new Error('The listener stopped while it was subscribing.')
    }
    subscribed = client
    // A connection can die without a word (a failover, a route that went away). Asking it
    // something at intervals is what notices; an answer that does not come in time rejects.
    let asking = false
    const probe = setInterval(() => {
      if (lost) return clearInterval(probe)
      if (asking) return
      asking = true
      client.query('select 1').then(() => { asking = false }, drop)
    }, probeIntervalMs)
    probe.unref()
  }

  function resubscribeLater() {
    const wait = Math.min(retryMaxMs, retryFirstMs * 2 ** failures)
    failures += 1
    retry = setTimeout(() => {
      retry = undefined
      subscribe().then(() => {
        failures = 0
        console.log('[realtime] the listener is subscribed again')
        onResubscribed()
      }, (error: unknown) => {
        if (closed) return
        console.error(`[realtime] the listener could not subscribe and will try again${cause(error)}`)
        resubscribeLater()
      })
    }, wait)
  }

  await subscribe()
  return {
    async close() {
      closed = true
      clearTimeout(retry)
      const client = subscribed
      subscribed = null
      await client?.end()
    },
  }
}
