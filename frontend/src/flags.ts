// Public build inputs only. An absent or malformed value preserves the current UI.
export function readFlags(env: { VITE_COMPACT_LOGIN?: string }) {
  return { compactLogin: env.VITE_COMPACT_LOGIN === 'true' } as const
}

export const flags = readFlags({ VITE_COMPACT_LOGIN: import.meta.env.VITE_COMPACT_LOGIN })
