import type { EasynewsAccount } from './easynews';

// Easynews searches feed the release tables, which the Apple apps do not have. A login saved by DMM web stays in the synced state untouched.
export const createEasynews = (_changed: () => void): EasynewsAccount | null => null;
