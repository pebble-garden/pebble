import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ProfileCustomizationSchema, defaultProfileCustomization, type ProfileCustomization, type ProfileCustomizationValue } from '../../../../shared/profile-customization'
import { ProfileDetailsSchema, type ProfileDetails, type SaveProfileDetails } from '../../../../shared/profile-details'
import { ProfileViewSchema, type ProfileMode } from '../../../../shared/profile'
import { ApiRequestError, authorizedRequest } from '../../auth/authorizedRequest'
import { useSession } from '../../auth/useSession'

const detailsKey = (userId: string | undefined) => ['profile-details', userId]
const customizationKey = (userId: string | undefined) => ['profile-customization', userId]

/**
 * The signed-in user's education, occupation and languages, with a save made against the
 * revision that was read. After a save that was refused because the details changed, or whose
 * outcome is unknown, `canWrite` stays false until `reload` has read them again.
 */
export function useProfileDetails() {
  const userId = useSession().session?.user.id
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: detailsKey(userId),
    enabled: !!userId,
    staleTime: 30_000,
    queryFn: ({ signal }) => authorizedRequest('/api/profile/details', ProfileDetailsSchema, { signal }),
  })
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState('')

  async function save(draft: SaveProfileDetails) {
    if (busy || stale || !query.data) return false
    setBusy(true)
    setError('')
    try {
      cache.setQueryData(detailsKey(userId), await authorizedRequest('/api/profile/details', ProfileDetailsSchema, { method: 'PUT', body: draft }))
      return true
    } catch (failure) {
      const conflict = failure instanceof ApiRequestError && failure.code === 'revision_conflict'
      const refused = failure instanceof ApiRequestError && failure.status >= 400 && failure.status < 500 && !conflict
      setStale(!refused)
      setError(conflict ? 'Saved details changed. Reload saved details to replace this draft before saving.'
        : refused ? failure.message
        : 'Profile details could not be confirmed. Your draft is kept. Reload saved details before saving again.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function reload(): Promise<ProfileDetails | null> {
    const result = await query.refetch()
    if (!result.isSuccess) return null
    setStale(false)
    setError('')
    return result.data
  }

  return {
    details: query.data ?? null,
    loading: query.isPending,
    busy,
    error: error || (query.isError ? 'Optional profile details are unavailable. Reload saved details before editing.' : ''),
    canWrite: !!query.data && !stale && !busy,
    save,
    reload,
  }
}

/** How the signed-in user presents their profile, with a save made against the revision that was read. */
export function useProfileCustomization() {
  const userId = useSession().session?.user.id
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: customizationKey(userId),
    enabled: !!userId,
    staleTime: 30_000,
    queryFn: ({ signal }) => authorizedRequest('/api/profile/customization', ProfileCustomizationSchema, { signal }),
  })
  async function save(customization: ProfileCustomizationValue): Promise<ProfileCustomization> {
    if (!query.data) throw new Error('Reload your profile before saving.')
    const saved = await authorizedRequest('/api/profile/customization', ProfileCustomizationSchema, {
      method: 'PUT', body: { expectedRevision: query.data.revision, customization },
    })
    cache.setQueryData(customizationKey(userId), saved)
    void cache.invalidateQueries({ queryKey: ['profile-view', userId] })
    return saved
  }
  return { query, value: query.data?.customization ?? defaultProfileCustomization, save }
}

/**
 * What the signed-in user may see of someone's profile in one mode: interests in the owner's
 * order, details, prompts, the Garden item on show and the photos. It is not there (`not_found`)
 * for someone the viewer may not see.
 */
export function useProfileView(userId: string | undefined, mode: ProfileMode, enabled = true) {
  return useQuery({
    queryKey: ['profile-view', userId, mode],
    enabled: !!userId && enabled,
    staleTime: 60_000,
    queryFn: ({ signal }) => authorizedRequest(`/api/profiles/${encodeURIComponent(userId!)}?mode=${mode}`, ProfileViewSchema, { signal }),
  })
}
