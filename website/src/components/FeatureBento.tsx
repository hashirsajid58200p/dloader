import React from 'react';
import SpotlightCard from './reactbits/SpotlightCard';
import { AppIcon } from './AppIcon';

const CAPABILITIES = [
  {
    icon: 'ph:film-strip-duotone',
    title: 'Direct, HLS, DASH & Split A/V',
    description:
      'Parallel byte-range downloads plus full HLS (AES-128 key rotation, EXT-X-MAP, BYTERANGE), DASH manifests, and split video + audio streams under one unified journal.',
  },
  {
    icon: 'ph:cpu-duotone',
    title: 'Verified Constant-RAM Muxing',
    description:
      'Streams completed segments from OPFS into MP4, WebM, original audio, or clearly labeled converted MP3 (capped at source quality), verifying container and track integrity before completion.',
  },
  {
    icon: 'ph:arrows-clockwise-duotone',
    title: 'Automatic Expired-URL Refresh',
    description:
      'Persists cookie-free source descriptors so a 403/410 CDN link expiry mid-transfer refreshes seamlessly and finishes remaining chunks while checking ETag validators.',
  },
  {
    icon: 'ph:shield-check-duotone',
    title: 'Zero Page Clutter & 100% Local Privacy',
    description:
      'No floating overlay widgets cluttering webpages by default, zero telemetry, zero remote servers, and explicit refusal of DRM-encrypted streams.',
  },
];

export function FeatureBento({ popupSrc }: { popupSrc: string }): React.ReactElement {
  return (
    <div className="bento-split">
      <SpotlightCard
        theme="dark"
        spotlightColor="#0fa3b1"
        intensity={0.2}
        borderGlow={0.5}
        spotlightSize={280}
        className="bento-card bento-popup-card"
      >
        <div className="bento-popup-img-wrap">
          <img
            src={popupSrc}
            alt="Real Dloader toolbar popup showing SD to 4K UHD video formats, MP3 audio, subtitles, and thumbnails"
            width={384}
            height={544}
            loading="lazy"
          />
        </div>
        <div className="bento-popup-copy">
          <h3>Real qualities, one clean popup</h3>
          <p>
            See exact detected resolution, frame rate, codec, and estimated size — plus original
            audio first, converted MP3, subtitles, and thumbnails right from your toolbar.
          </p>
        </div>
      </SpotlightCard>

      <SpotlightCard
        theme="light"
        spotlightColor="#0fa3b1"
        intensity={0.14}
        borderGlow={0.45}
        spotlightSize={320}
        className="bento-card bento-rows-card"
      >
        {CAPABILITIES.map((cap) => (
          <div key={cap.title} className="cap-row">
            <span className="cap-icon" aria-hidden="true">
              <AppIcon name={cap.icon} size={22} />
            </span>
            <div>
              <h3>{cap.title}</h3>
              <p>{cap.description}</p>
            </div>
          </div>
        ))}
      </SpotlightCard>
    </div>
  );
}
