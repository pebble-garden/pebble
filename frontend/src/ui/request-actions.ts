import type { ConnectionRequest } from '../../../shared/connections'
import { connections } from '../features/connections/client'

export async function respondToConnectionRequest(person: Pick<ConnectionRequest, 'id' | 'mode'>, accept: boolean) {
  const result = accept ? await connections.accept(person.id) : await connections.remove(person.id)
  if (accept ? result.status !== 'connected' : result.status !== 'none') throw new Error('The request response could not be confirmed.')
  return result
}
