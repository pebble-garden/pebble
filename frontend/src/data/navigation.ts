import type { QueryClient } from '@tanstack/react-query'
import { eventsPageKey, loadEventsPage } from '../features/events/client'
import { messaging } from '../features/messaging/client'

/** These reads only warm list data; they never activate discovery,
 * mark messages read, or preflight a mutation. */
export function prefetchNavigation(client: QueryClient, path: string) {
  if (path === '/events') void client.prefetchQuery({ queryKey: eventsPageKey('', 1), staleTime: 30_000,
    queryFn: ({ signal }) => loadEventsPage(client, '', 1, signal) })
  if (path === '/messages') {
    void client.prefetchQuery({ queryKey: ['inbox', null], staleTime: 5000, queryFn: ({ signal }) => messaging.inbox(null, signal) })
    void client.prefetchQuery({ queryKey: ['activity'], staleTime: 2000, queryFn: ({ signal }) => messaging.activity(signal) })
  }
}
