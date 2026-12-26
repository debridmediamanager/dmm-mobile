import type { SponsorAccount } from './sponsor';

// The DMM API key opens nothing the Apple apps have. One saved by DMM web stays in the synced state untouched.
export const createSponsor = (_changed: (linked?: boolean) => void): SponsorAccount | null => null;
