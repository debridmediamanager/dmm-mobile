import type { NavigatorScreenParams } from '@react-navigation/native';
import type { ShelfSource } from './explore';
import type { LibraryItem } from './model';
import type { PickedFile } from './providerApi';
import type { Tracker } from './watched';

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
	/** Trakt's collection, Simkl's custom lists, or one of those: read when opened. */
	OtherList: { source: 'collection' } | { source: 'custom'; id?: number; name?: string };
	/** DMM web's Movies or Shows page: Trakt's public lists as posters. */
	Browse: { kind: 'movies' | 'shows' };
	/** DMM web's browse hub: genres, topics, recently updated, anime. */
	Explore: undefined;
	/** One of its pages, search results, a person's credits or related titles, as poster shelves. */
	Shelves: { source: ShelfSource; title: string };
	/** Recently updated anime entries. */
	Anime: undefined;
	/** DMM web's movie, season and anime pages: a title's releases, from DMM and the addons, to add or play. */
	Releases: { kind: 'movie' | 'tv'; imdbId: string; title: string; season?: number; episode?: number } | { kind: 'anime'; slug: string; title: string };
	/** DMM web's Settings for search, results and casting, and the DMM API key. */
	Prefs: undefined;
	/** DMM web's Transfers: what is on its way into Real-Debrid. */
	Transfers: undefined;
	/** Its board of releases people ask for. */
	Requests: undefined;
	/** A sponsor's wanted list, the lists it follows, and what zurg did for one title. */
	Wanted: undefined;
	WantedLists: undefined;
	WantedHistory: { id: string; title: string };
	/** Your shows' episodes: the last 7 days and the next 30. */
	Calendar: undefined;
	/** Every show's episodes, DMM web's /calendar: the last 7 days and the next 7. */
	Schedule: undefined;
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
