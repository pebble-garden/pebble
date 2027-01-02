import { useState } from 'react'
import { MediaImage } from './loading/MediaImage'

export function Avatar({
  name,
  url,
  large = false,
}: {
  name: string;
  url?: string | null;
  large?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const safe =
    url &&
    (/^\/samples\/[\w-]+\.(jpg|png|webp)$/.test(url) || /^https:\/\//i.test(url) || url.startsWith("blob:")) &&
    failed !== url;
  return safe ? (
    <MediaImage
      className={`portrait ${large ? "large-avatar" : ""}`}
      src={url}
      alt={name}
      referrerPolicy="no-referrer"
      onError={() => setFailed(url)}
    />
  ) : (
    <span
      className={`initial-avatar ${large ? "large-avatar" : ""}`}
      role="img"
      aria-label={name}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
