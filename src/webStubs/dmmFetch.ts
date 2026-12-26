import { DMM_ORIGIN } from '../tvLink';

/** `fetch('/api/…')` as DMM's pages call it, sent to the DMM server this device uses. */
export const dmmFetch = (path: string, init?: RequestInit): Promise<Response> => fetch(`${DMM_ORIGIN}${path}`, init);
