/** What an empty Home says to do. A TV has no file picker (LibraryScreen), so it is not told to add .torrent files. */
export const emptyLibraryHint = (tv: boolean, web: boolean): string =>
	`Add magnets${tv ? '' : ' or .torrent files'} in Library${web ? ', or on DMM web' : ''}. Films and shows show up here as posters, and whatever you start watching waits here to continue.`;

/** Apple TV has no browser: a button that opens a web page would do nothing there. */
export const opensWebPages = (os: string, tv: boolean): boolean => !(os === 'ios' && tv);

/**
 * Whether Settings shows a tracker's row. A linked one always has it: whatever way it was linked, what syncs can be seen
 * and disconnected. An unlinked one is offered only beside a real login, not to the demo.
 */
export const showsTracker = (available: boolean, linked: boolean): boolean => available || linked;
