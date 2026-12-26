import { searchToken } from '../../searchToken';

/** DMM web's name for its search token; the app's comes from a verified provider login (src/searchToken.ts). */
export const generateTokenAndHash = (): Promise<[string, string]> => searchToken.get();
