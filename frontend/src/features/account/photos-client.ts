import { useQuery } from '@tanstack/react-query'
import { GallerySchema, type ChangeGallery } from '../../../../shared/photos'
import { authorizedRequest } from '../../auth/authorizedRequest'
import { useSession } from '../../auth/useSession'

/** The signed-in user's gallery in the query cache. */
export const galleryKey = (userId: string | undefined) => ['photo-gallery', userId]

/**
 * The photo API. Gallery changes carry the revision they were made against and a request id;
 * a caller that retries a change sends the same id again, so it is applied once.
 */
export const photosClient = {
  gallery: (signal?: AbortSignal) => authorizedRequest('/api/photos', GallerySchema, { signal }),
  /** Adds the image last, or in the place of the photo `replaces` names. */
  add: (file: File, expectedRevision: number, requestId: string, replaces?: string) => {
    const query = new URLSearchParams({ expectedRevision: String(expectedRevision), requestId, ...(replaces ? { replaces } : {}) })
    return authorizedRequest(`/api/photos?${query}`, GallerySchema, { body: file })
  },
  change: (change: ChangeGallery) => authorizedRequest('/api/photos', GallerySchema, { method: 'PATCH', body: change }),
  /** An empty caption removes it. */
  caption: (photoId: string, expectedRevision: number, caption: string) =>
    authorizedRequest(`/api/photos/${encodeURIComponent(photoId)}/caption`, GallerySchema, {
      method: 'PUT', body: { expectedRevision, caption: caption.trim() || null },
    }),
  image: (photoId: string, signal?: AbortSignal) => authorizedRequest(`/api/photos/${encodeURIComponent(photoId)}`, 'blob', { signal }),
}

/** The signed-in user's photos in order; the first is their profile photo. */
export function useGallery(enabled = true) {
  const userId = useSession().session?.user.id
  return useQuery({
    queryKey: galleryKey(userId),
    enabled: !!userId && enabled,
    staleTime: 30_000,
    queryFn: ({ signal }) => photosClient.gallery(signal),
  })
}

/** The id of the signed-in user's profile photo, or null while they have none. */
export function useOwnPhotoId() {
  return useGallery().data?.photos[0]?.id ?? null
}

/**
 * A photo as a URL an `<img>` can show. An id always names the same bytes, so a loaded photo is
 * never fetched again while it is cached; the cache revokes the URL when it lets the photo go.
 */
export function usePhotoUrl(photoId: string | null | undefined) {
  const query = useQuery({
    queryKey: ['profile-photo', photoId],
    enabled: !!photoId,
    staleTime: Infinity,
    queryFn: async ({ signal }) => ({ url: URL.createObjectURL(await photosClient.image(photoId!, signal)) }),
  })
  return { url: query.isError ? null : query.data?.url ?? null, loading: !!photoId && query.isPending, failed: query.isError }
}
