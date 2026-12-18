import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyDetailedSettings } from '../../../shared/detailed-settings'
import { useDetailedSettings } from '../../src/features/account/useDetailedSettings'
import { useDatingPreferences } from '../../src/features/matchmaking/useDatingPreferences'
import { useFriendsPreferences } from '../../src/features/matchmaking/useFriendsPreferences'
import { detailedSettingsFixture } from './detailed-settings-fixture'
import { emptyDatingProfile } from '../../../shared/dating'
import { setSession } from '../../src/auth/session-store'

vi.mock('../../src/platform/native', () => ({ apiUrl: (path: string) => path, isNative: () => false }))

/** Answers every request with `answer`, and counts the saves. */
function apiFixture(answer: unknown) {
  setSession({ user: { id: 'first', email: 'first@example.test' }, access_token: 'first' }, false)
  const methods: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, request: RequestInit) => { methods.push(request.method ?? 'GET'); return Response.json(answer) }))
  return { puts: () => methods.filter(method => method === 'PUT') }
}

const resources = [
  {
    name: 'detailed settings',
    changes: ['owner', 'token', 'busy'],
    setup() {
      const fixture = detailedSettingsFixture()
      return {
        fixture,
        useResource(owner: string, token: string, busy: boolean) {
          const resource = useDetailedSettings(owner, token, busy)
          return { canWrite: resource.canWrite, save: () => resource.save({ expectedRevision: 0, settings: { ...emptyDetailedSettings(), messages: true } }) }
        },
      }
    },
  },
  {
    name: 'Dating preferences',
    changes: ['owner', 'busy'],
    setup() {
      const fixture = apiFixture({ revision: 0, enabled: false, profile: emptyDatingProfile(), search: null })
      return {
        fixture,
        useResource(owner: string, _token: string, busy: boolean) {
          const resource = useDatingPreferences(owner, busy)
          return { canWrite: resource.canWrite, save: () => resource.save({ expectedRevision: 0, profile: { ...emptyDatingProfile(), heightInches: 60 }, search: null }) }
        },
      }
    },
  },
  {
    name: 'Friends preferences',
    changes: ['owner', 'busy'],
    setup() {
      const fixture = apiFixture({ revision: 0, preferences: null })
      return {
        fixture,
        useResource(owner: string, _token: string, busy: boolean) {
          const resource = useFriendsPreferences(owner, busy)
          return { canWrite: resource.canWrite, save: () => resource.save({ expectedRevision: 0, ageMin: 18, ageMax: 35, radiusMiles: 15, goals: [], searchLocationId: null }) }
        },
      }
    },
  },
]

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe.each(resources)('$name', ({ changes, setup }) => {
  it.each(changes)('blocks a retained save in a child layout effect during a %s change', async change => {
    const { fixture, useResource } = setup()
    let retained: (() => Promise<unknown>) | undefined
    let attempt: Promise<unknown> | undefined

    function Child({ invoke, canWrite }: { invoke: boolean; canWrite: boolean }) {
      useLayoutEffect(() => {
        if (invoke && !attempt) {
          expect(canWrite).toBe(false)
          attempt = retained!()
        }
      }, [invoke, canWrite])
      return <output>{String(canWrite)}</output>
    }
    function Parent({ owner, token, busy, invoke }: { owner: string; token: string; busy: boolean; invoke: boolean }) {
      const resource = useResource(owner, token, busy)
      useLayoutEffect(() => { if (!invoke) retained = resource.save }, [invoke, resource.save])
      return <Child invoke={invoke} canWrite={resource.canWrite} />
    }

    const view = render(<Parent owner="first" token="first-token" busy={false} invoke={false} />)
    await waitFor(() => expect(view.getByRole('status').textContent).toBe('true'))
    view.rerender(<Parent owner={change === 'owner' ? 'second' : 'first'} token={change === 'token' ? 'renewed-token' : 'first-token'} busy={change === 'busy'} invoke />)
    await act(async () => { expect(await attempt).toBeNull() })
    expect(fixture.puts()).toHaveLength(0)
  })
})
