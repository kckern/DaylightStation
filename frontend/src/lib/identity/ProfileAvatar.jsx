import { useState } from 'react';
import './identity.scss';

/**
 * Round avatar — user image, falling back to initials on a colour from the id.
 * Requests a server-resized variant (`?w=`, static router) — avatars render at
 * ~2.5rem, so shipping the full-resolution portrait wastes bandwidth and
 * aliases on the downscale. `size` is the requested pixel width (2× the
 * largest on-screen use).
 */
export default function ProfileAvatar({ id, name, size = 96, showInitialsWhileLoading = false }) {
  const [failed, setFailed] = useState(false);
  const [loadedSrc, setLoadedSrc] = useState(null);
  const initials = (name || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  if (failed || !id) {
    return <span className="piano-avatar piano-avatar--fallback" data-initials={initials}>{initials}</span>;
  }
  const src = `/api/v1/static/img/users/${id}?w=${size}`;
  if (showInitialsWhileLoading) {
    return (
      <span className="piano-avatar piano-avatar--fallback piano-avatar--loading">
        <span aria-hidden="true">{initials}</span>
        <img src={src} alt={name} data-loaded={loadedSrc === src}
          onLoad={() => setLoadedSrc(src)} onError={() => setFailed(true)} />
      </span>
    );
  }
  return <img className="piano-avatar" src={src} alt={name} onError={() => setFailed(true)} />;
}
