import { useId } from 'react';

/** A speech bubble with someone typing in it. The same drawing as the app icon in public/. */
export function Logo({ size = 48 }: { size?: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" role="img" aria-label="Logo">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2bd06f" />
          <stop offset="1" stopColor="#12935a" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#${id})`} />
      <path d="M190 112h132a78 78 0 0 1 78 78v52a78 78 0 0 1-78 78h-6l-70 62v-62h-56a78 78 0 0 1-78-78v-52a78 78 0 0 1 78-78Z" fill="#fff" />
      <circle cx="194" cy="216" r="20" fill="#12935a" />
      <circle cx="256" cy="216" r="20" fill="#1fb466" />
      <circle cx="318" cy="216" r="20" fill="#2bd06f" />
    </svg>
  );
}
