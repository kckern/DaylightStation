/**
 * ShareAcknowledgement — below the provenance scene's logo, quietly, what is
 * loading: the video's thumbnail, its title, the channel and who shared it.
 * Confirmation, not the show: smaller and dimmer than the logo and the lines, it
 * fades in as each piece is known (the title may arrive late) and never holds the
 * scene back. Never an id or a URL.
 *
 * Reference: __docs/reference/media/provenance.md
 */
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { getChildLogger } from '../../../../../frontend/src/lib/logging/singleton.js';
import './ShareAcknowledgement.scss';

let _logger;
const logger = () => (_logger ||= getChildLogger({ component: 'share-acknowledgement' }));

/** "Shared from Sam's phone", or "Shared from a phone" when the sharer's name is not known. */
export function sharedFromLabel(name) {
  const n = typeof name === 'string' ? name.trim() : '';
  return n ? `Shared from ${n}'s phone` : 'Shared from a phone';
}

/** The backend's own relay of the job's thumbnail (same origin, no third-party image on the screen). */
export const shareThumbnailUrl = (jobId) => `/api/v1/share/jobs/${jobId}/thumbnail`;

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function ShareAcknowledgement({ jobId, job, phase, framed = false }) {
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => { setImageFailed(false); }, [jobId]);

  const title = clean(job?.title);
  const channel = clean(job?.channel);
  const hasThumbnail = Boolean(job?.thumbnail) && !imageFailed;
  const known = Boolean(job);

  useEffect(() => {
    if (title) logger().debug('share-acknowledgement.title', { jobId });
  }, [jobId, title]);

  if (!known || !jobId) return null;
  const leaving = phase === 'docked' || phase === 'leaving';
  return (
    <div
      className={`share-ack${leaving ? ' share-ack--leaving' : ''}${framed ? ' share-ack--framed' : ''}`}
      data-testid="share-ack"
      aria-hidden="true"
    >
      {hasThumbnail && (
        <img
          className="share-ack__thumb"
          src={shareThumbnailUrl(jobId)}
          alt=""
          onError={() => { setImageFailed(true); logger().debug('share-acknowledgement.thumbnail-failed', { jobId }); }}
        />
      )}
      <div className="share-ack__text">
        {title && <div className="share-ack__title">{title}</div>}
        {channel && <div className="share-ack__channel">{channel}</div>}
        <div className="share-ack__from">{sharedFromLabel(job?.sharedBy)}</div>
        {job?.quickstart === true && <div className="share-ack__starting">Starting…</div>}
      </div>
    </div>
  );
}

ShareAcknowledgement.propTypes = {
  jobId: PropTypes.string,
  job: PropTypes.shape({
    title: PropTypes.string, channel: PropTypes.string, thumbnail: PropTypes.string, sharedBy: PropTypes.string, quickstart: PropTypes.bool,
  }),
  phase: PropTypes.string,
  /** The picture is inset (provisional frame): the card sits in the top margin, the HD mark has the bottom one. */
  framed: PropTypes.bool,
};

export default ShareAcknowledgement;
