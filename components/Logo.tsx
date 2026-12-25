export default function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="logo-mark">
      <path
        d="M32 6l20 8v14c0 13.4-8.4 22-20 27C20.4 50 12 41.4 12 28V14l20-8z"
        fill="rgba(94,230,168,0.10)"
        stroke="#5ee6a8"
        strokeWidth="3.5"
        strokeLinejoin="round"
      />
      <path
        d="M32 42s-10-6-10-12.4C22 26.2 24.6 23.6 27.8 23.6c1.9 0 3.4 1 4.2 2.5.8-1.5 2.3-2.5 4.2-2.5 3.2 0 5.8 2.6 5.8 6C42 36 32 42 32 42z"
        fill="#5ee6a8"
      />
    </svg>
  );
}
