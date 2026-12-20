import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createSessionQueryClient } from './query-client'
import { createMessageDrafts, MessageDraftContext } from './message-drafts'

export function SessionQueryProvider({ children, scope }: { children: ReactNode; scope: string }) {
  const [client] = useState(createSessionQueryClient)
  const drafts = useMemo(() => createMessageDrafts(scope), [scope])
  useEffect(() => () => drafts.clear(), [drafts])
  useEffect(() => {
    const activity = () => { void client.invalidateQueries({ predicate: query => ['inbox', 'activity', 'connections'].includes(String(query.queryKey[0])) }) }
    const matching = () => {
      client.removeQueries({ queryKey: ['discovery-deck'] })
      void client.invalidateQueries({ predicate: query => !['events', 'event', 'discovery-deck'].includes(String(query.queryKey[0])) })
    }
    window.addEventListener('pebble:activity-changed', activity)
    window.addEventListener('pebble:matching-changed', matching)
    return () => {
      window.removeEventListener('pebble:activity-changed', activity)
      window.removeEventListener('pebble:matching-changed', matching)
      client.clear()
    }
  // Clear between identities without remounting the in-progress sign-in form.
  // Private's account loader separately gates and remounts on each account ID.
  }, [client, scope])
  return <QueryClientProvider client={client}><MessageDraftContext value={drafts}>{children}</MessageDraftContext></QueryClientProvider>
}
