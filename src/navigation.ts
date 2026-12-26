import type { NavigatorScreenParams } from '@react-navigation/native';
import type { ShelfSource } from './explore';
import type { LibraryItem } from './model';
import type { PickedFile } from './providerApi';
import type { Tracker } from './watched';
import type { MusicRoute } from './web/components/music/routes';

export type MusicPage = MusicRoute | { name: 'playing' };

export type RootStackParamList = {
	SignIn: undefined;
	Main: NavigatorScreenParams<MainTabParamList> | undefined;
	Detail: { itemId: string };
	/** A film or show by IMDb id: the library's page of it, or what it is and where to find it on DMM (from a list). */
	Title: { imdbId: string; kind?: 'movie' | 'tv'; title?: string; year?: number };
	/** The connected trackers' lists. */
	Lists: undefined;
	/** One of them as posters. */
	List: { tracker: Tracker; id: string };
	/** DMM web's Movies or Shows page: Trakt's public lists as posters. */
	Browse: { kind: 'movies' | 'shows' };
	/** DMM web's browse hub: genres, topics, recently updated, anime. */
	Explore: undefined;
	/** One of its pages, search results, a person's credits or related titles, as poster shelves. */
	Shelves: { source: ShelfSource; title: string };
	/** Recently updated anime entries. */
	Anime: undefined;
	/** DMM web's published hash lists: one at random, or a shared list's link. */
	Hashlists: undefined;
	/** One list: a shared link's `fragment`, or a published `page`'s file name. */
	Hashlist: { fragment?: string; page?: string };
	/** DMM web's ebooks and audiobooks. */
	Books: undefined;
	/** DMM web's music: its home, or one of its pages. */
	Music: MusicPage | undefined;
	/** DMM web's Settings for search, results and casting, and the DMM API key. */
	Prefs: undefined;
	/** Your shows' episodes: the last 7 days and the next 30. */
	Calendar: undefined;
	/** The built-in player: a resolved link to one file of `item`, whose files are listed. `at` (ms) starts there without asking (another version of what played); `sleep` is a running sleep timer's time. */
	Player: { url: string; item: LibraryItem; fileId: string; resume?: boolean; at?: number; sleep?: number };
};

export type MainTabParamList = {
	Home: undefined;
	/** `incoming`: a magnet or .torrent another app opened the app with, for Add. */
	Library: { incoming?: { text: string; file?: PickedFile } } | undefined;
	Search: undefined;
	Accounts: undefined;
	Settings: undefined;
};
