import React from 'react';

export function StudioLogoEmblem({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 36 36" fill="none" className={className} aria-hidden="true">
      <circle cx="18" cy="18" r="15.5" stroke="white" strokeWidth="2.4" />
      <path
        d="M18 8.5C14.4 8.5 11.5 11.4 11.5 15C11.5 17.5 12.9 19.6 14.9 20.7L13.5 27.5H22.5L21.1 20.7C23.1 19.6 24.5 17.5 24.5 15C24.5 11.4 21.6 8.5 18 8.5Z"
        fill="white"
      />
      <circle cx="18" cy="14.8" r="3" fill="#637488" />
    </svg>
  );
}

export function BlueGlassFolderIcon({ className = 'w-14 h-12' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 52" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="gs-folder-back" x1="8" y1="8" x2="54" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#9ed0ff" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#5697e8" stopOpacity="0.88" />
        </linearGradient>
        <linearGradient id="gs-folder-front" x1="12" y1="16" x2="58" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#89c4ff" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#4685d9" stopOpacity="0.92" />
        </linearGradient>
      </defs>
      {/* Back glass sheet */}
      <path
        d="M14 14C14 11.2 16.2 9 19 9H28.5L32.5 13H47C49.8 13 52 15.2 52 18V39C52 41.8 49.8 44 47 44H19C16.2 44 14 41.8 14 39V14Z"
        fill="url(#gs-folder-back)"
      />
      {/* Stream frame card peeking inside */}
      <g transform="rotate(-12 24 22)">
        <rect x="11" y="13" width="21" height="26" rx="4" fill="rgba(235,244,255,0.88)" />
        <line x1="15" y1="20" x2="28" y2="20" stroke="#7aa4d6" strokeWidth="1.8" strokeLinecap="round" />
        <line x1="15" y1="25" x2="26" y2="25" stroke="#7aa4d6" strokeWidth="1.8" strokeLinecap="round" />
        <line x1="15" y1="30" x2="22" y2="30" stroke="#7aa4d6" strokeWidth="1.8" strokeLinecap="round" />
      </g>
      {/* Front translucent glass folder */}
      <path
        d="M21 20C21 17.8 22.8 16 25 16H51C53.2 16 55 17.8 55 20V39C55 41.8 52.8 44 50 44H24C22.3 44 21 42.7 21 41V20Z"
        fill="url(#gs-folder-front)"
        stroke="rgba(255,255,255,0.42)"
        strokeWidth="1"
      />
    </svg>
  );
}

export function SixDotGrip({ className = 'w-4 h-2.5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 18 10" fill="currentColor" className={className} aria-hidden="true">
      <circle cx="3" cy="2.5" r="1.25" />
      <circle cx="9" cy="2.5" r="1.25" />
      <circle cx="15" cy="2.5" r="1.25" />
      <circle cx="3" cy="7.5" r="1.25" />
      <circle cx="9" cy="7.5" r="1.25" />
      <circle cx="15" cy="7.5" r="1.25" />
    </svg>
  );
}

export function IsometricNodeIcon({
  kind,
  className = 'w-8 h-8',
  withGrid = false,
}: {
  kind: string;
  className?: string;
  withGrid?: boolean;
}) {
  const gridOverlay = withGrid ? (
    <g stroke="rgba(255,255,255,0.13)" strokeWidth="0.7">
      <line x1="6" y1="10" x2="34" y2="10" />
      <line x1="6" y1="20" x2="34" y2="20" />
      <line x1="6" y1="30" x2="34" y2="30" />
      <line x1="12" y1="6" x2="12" y2="34" />
      <line x1="20" y1="6" x2="20" y2="34" />
      <line x1="28" y1="6" x2="28" y2="34" />
      <line x1="7" y1="27" x2="29" y2="9" />
    </g>
  ) : null;

  switch (kind) {
    case 'rtsp-source':
    case 'file-source':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          <path
            d="M11 16L20 11L29 16V25L20 30L11 25V16Z"
            stroke="white"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path d="M11 16L20 21L29 16" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M20 21V30" stroke="white" strokeWidth="1.2" />
          <circle cx="20" cy="16" r="2.2" stroke="white" strokeWidth="1.1" />
        </svg>
      );
    case 'webrtc-source':
    case 'test-source':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          <ellipse cx="20" cy="19" rx="10" ry="7.5" transform="rotate(-18 20 19)" stroke="white" strokeWidth="1.2" />
          <ellipse cx="20" cy="19" rx="5.2" ry="4" transform="rotate(-18 20 19)" stroke="white" strokeWidth="1.1" />
          <path d="M20 19L25 14" stroke="white" strokeWidth="1.25" strokeLinecap="round" />
          <path d="M10 24L13 28L28 24" stroke="white" strokeWidth="1.1" strokeLinecap="round" opacity="0.7" />
        </svg>
      );
    case 'decodebin':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          <circle cx="17" cy="18" r="6" stroke="white" strokeWidth="1.2" />
          <circle cx="17" cy="18" r="2.4" stroke="white" strokeWidth="1.1" />
          <path d="M21.5 22.5L28 29" stroke="white" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M23 11H30V20" stroke="white" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="25" y1="15" x2="28" y2="15" stroke="white" strokeWidth="1.1" />
        </svg>
      );
    case 'yolo-inference':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          {/* Isometric bounding cube + target nodes */}
          <path d="M12 15L20 10L28 15L20 20L12 15Z" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M12 15V25L20 30V20" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M28 15V25L20 30" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <rect x="16.5" y="13.5" width="7" height="5" stroke="white" strokeWidth="1" strokeDasharray="2 1.5" />
        </svg>
      );
    case 'opencv-filter':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          {/* Isometric signal bars / vision histogram */}
          <path d="M11 26V20L15 18V28L11 26Z" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M18 28V14L22 12V30L18 28Z" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M25 27V17L29 15V29L25 27Z" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      );
    case 'tee-splitter':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          <path d="M10 15L19 10L28 15V24L19 29L10 24V15Z" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M14 17.5L23 12.5" stroke="white" strokeWidth="1.1" />
          <path d="M14 21L24 21" stroke="white" strokeWidth="1.1" />
          <circle cx="28" cy="24" r="3" fill="rgba(255,255,255,0.22)" stroke="white" strokeWidth="1.1" />
        </svg>
      );
    case 'caps-scale':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          <path d="M11 24L17 18L22 22L29 14" stroke="white" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M24 14H29V19" stroke="white" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="10" y="11" width="20" height="18" rx="3" stroke="white" strokeWidth="1.1" strokeOpacity="0.6" />
        </svg>
      );
    case 'rtsp-sink':
    case 'hls-sink':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          {/* Isometric envelope / packet stream out */}
          <path d="M10 16L21 11L30 16V26L19 31L10 26V16Z" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M10 16L20 22L30 16" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M23 23L27 25" stroke="white" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      );
    case 'mp4-sink':
    case 'webhook-sink':
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          <circle cx="14" cy="18" r="3" stroke="white" strokeWidth="1.2" />
          <circle cx="26" cy="14" r="3" stroke="white" strokeWidth="1.2" />
          <circle cx="26" cy="26" r="3" stroke="white" strokeWidth="1.2" />
          <path d="M17 17L23 14.5M17 19.5L23 24.5" stroke="white" strokeWidth="1.2" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
          {gridOverlay}
          <rect x="11" y="11" width="18" height="18" rx="3.5" stroke="white" strokeWidth="1.2" />
          <circle cx="20" cy="20" r="3.5" stroke="white" strokeWidth="1.2" />
        </svg>
      );
  }
}
