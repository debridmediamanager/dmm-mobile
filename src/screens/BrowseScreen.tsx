import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { browse, browseCard } from '../browse';
import type { ListEntry } from '../lists';
import type { RootStackParamList } from '../navigation';
import { useAppTheme } from '../theme';
import { EmptyState, ErrorBanner, Screen } from '../ui';
import { useLibraryTitles } from './hooks';
import { PosterGrid, TvHeading } from './ListsScreen';

const edges: Array<'top' | 'bottom'> = Platform.isTV ? ['top', 'bottom'] : ['bottom'];

/**
 * Movies or Shows as DMM web's /trakt/movies and /trakt/shows show them: Trakt's public lists as posters. A title
 * opens its page, which is the library's page when the library holds it, else what it is and its DMM page.
 */
export function BrowseScreen({ route }: NativeStackScreenProps<RootStackParamList, 'Browse'>) {
	const theme = useAppTheme();
	const { kind } = route.params;
	const library = useLibraryTitles();
	const [entries, setEntries] = useState<ListEntry[] | null>(null);
	const [error, setError] = useState('');
	const [loading, setLoading] = useState(false);
	const mounted = useRef(true);
	useEffect(() => () => void (mounted.current = false), []);

	const load = useCallback(() => {
		setLoading(true);
		setError('');
		void browse
			.fetch(kind)
			.then((got) => mounted.current && setEntries(got.entries))
			.catch((caught: Error) => mounted.current && setError(caught.message))
			.finally(() => mounted.current && setLoading(false));
	}, [kind]);

	// The last list shows at once; DMM is asked again when it is an hour old, or was never read.
	useEffect(() => {
		void browse.cached(kind).then((kept) => {
			if (!mounted.current) return;
			if (kept) setEntries(kept.entries);
			if (!kept || browse.stale(kept)) load();
		});
	}, [kind, load]);

	const name = kind === 'movies' ? 'Movies' : 'Shows';
	return (
		<Screen edges={edges}>
			<TvHeading title={name} />
			{error ? <ErrorBanner message={error} actionLabel="Retry" onAction={load} busy={loading} /> : null}
			{entries === null ? (
				error ? null : <ActivityIndicator style={{ marginTop: 24 }} color={theme.accent} />
			) : entries.length === 0 ? (
				<EmptyState title={`No ${kind} to browse`} detail="DMM lists none right now. A self-hosted DMM needs a Trakt client id for them." />
			) : (
				<PosterGrid items={entries} card={(item) => browseCard(item, library.has(item.imdbId))} refreshing={loading && entries !== null} onRefresh={load} />
			)}
		</Screen>
	);
}
