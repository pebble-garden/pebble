// Compatibility entry for existing screens. Keep the account query outside design.
import { Avatar } from '../design/components/Avatar'
import { usePhotoUrl } from '../features/account/photos-client'

export { Avatar }
export { ActionButton, Brand, Empty, EmptyState, ErrorMessage, Icon, Modal, ResourceState } from '@pebble/ui'

/** A person's photo by its id, or their initial while they have none the viewer may see. */
export function PersonPhoto({
  photoId,
  name,
  large = false,
}: {
  photoId: string | null;
  name: string;
  large?: boolean;
}) {
  const photo = usePhotoUrl(photoId);
  if (photo.loading) return <span className={`initial-avatar photo-pending ${large ? 'large-avatar large' : ''}`} role="img" aria-label={`${name}: photo loading`} />;
  return <Avatar name={name} url={photo.url} large={large} />;
}
