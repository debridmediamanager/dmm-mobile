import { LoginRefused, MusicAccount, trackUrl, type MusicLogin } from './music';
import { MusicPlayer } from './musicPlayer';
import { documentStore } from './playback';
import { trackRef } from './web/components/music/utils';

/** The one account and player every music screen shows; MusicHost hands them the Real-Debrid login. */
export const musicLogin: { current: () => Promise<MusicLogin> } = { current: async () => Promise.reject(new LoginRefused('Music plays through Real-Debrid. Log in to it first.')) };
export const musicAccount = new MusicAccount(() => musicLogin.current());
export const musicPlayer = new MusicPlayer({
	resolve: async ({ track }) => trackUrl(track, (await musicLogin.current()).token),
	played: ({ track, album }) => void musicAccount.played(trackRef(track, album)).catch(() => undefined),
	store: documentStore('music-player-v1.json'),
	remote: { get: musicAccount.playerState, put: musicAccount.savePlayerState },
});
/** Loads the account's library and the last queue: only once Music is opened. */
export const openMusic = (): void => {
	void musicAccount.open();
	void musicPlayer.restore();
};
export const resetMusic = (): void => {
	musicAccount.reset();
	musicPlayer.reset();
};
