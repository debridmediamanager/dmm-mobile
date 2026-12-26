import { useEffect, useMemo, useRef, useState } from 'react';
import { askProbes, type FileProbe } from '../mediaInfo';
import { releaseSections } from '../releaseExtras';
import type { SyncIdentity } from '../sync';
import type { SearchResult } from '../web/services/mediasearch';
import { DetailSheet } from './CopyDetails';

/** Kept while the app runs: DMM takes ten of these questions a minute. */
const asked = new Map<string, FileProbe[]>();

/** What a release holds, read before adding it. */
export function ReleaseInfo({ row, size, notes, identity, onClose }: { row: SearchResult; size: string; notes: string; identity?: SyncIdentity; onClose: () => void }) {
	const hash = row.hash.toLowerCase();
	const [probes, setProbes] = useState<FileProbe[] | null | undefined>(() => asked.get(hash) ?? (identity ? null : undefined));
	// A new object on every render of the page behind: asked once with the one it opened with.
	const login = useRef(identity).current;
	useEffect(() => {
		if (!login || asked.has(hash)) return;
		let gone = false;
		void askProbes([hash], login, (answers) => asked.set(hash, answers.get(hash) ?? []))
			.catch(() => undefined)
			.then(() => !gone && setProbes(asked.get(hash)));
		return () => void (gone = true);
	}, [hash, login]);
	const sections = useMemo(() => releaseSections(row, size, notes, probes), [notes, probes, row, size]);
	return <DetailSheet title={row.title} sections={sections} onClose={onClose} />;
}
