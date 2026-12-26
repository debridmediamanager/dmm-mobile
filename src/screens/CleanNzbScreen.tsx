import { useEffect, useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { saveFiles } from '../deviceFiles';
import { useAppTheme } from '../theme';
import { Icon, Pressable, styles } from '../ui';
import { safeNzbName } from '../web/utils/nzbName';
import { sanitizeNzb, sanitizeNzbAsync, type SanitizedNzb } from '../web/utils/nzbSanitize';
import { Note, reasonOf, ToolButton, ToolPage, ToolSwitch, Wrap } from './toolParts';

interface Loaded {
	id: number;
	name: string;
	source: string;
}
type Outcome = { result: SanitizedNzb } | { error: string };
const count = (number: number, noun: string) => `${number.toLocaleString('en-US')} ${noun}${number === 1 ? '' : 's'}`;
// In slices, so a big NZB does not freeze the screen; a browser has no setImmediate to slice with.
const clean = async (source: string, keepPassword: boolean): Promise<Outcome> => {
	try {
		return { result: typeof setImmediate === 'function' ? await sanitizeNzbAsync(source, { keepPassword }) : sanitizeNzb(source, { keepPassword }) };
	} catch (caught) {
		return { error: reasonOf(caught) };
	}
};
const warnings = (result: SanitizedNzb): string[] => [
	...(result.plantedSuspects.length ? [`${count(result.plantedSuspects.length, 'file')} under 4 KB kept. Small par2, nfo and sfv files are normal, but a “downloaded by” file looks the same: ${result.plantedSuspects.slice(0, 3).join(', ')}`] : []),
	...(result.suspectBytes ? [`${count(result.suspectBytes, 'segment')} with a size SABnzbd refuses, as in the original.`] : []),
	...(result.droppedFiles || result.droppedSegments ? [`Left out ${count(result.droppedFiles, 'empty file')} and ${count(result.droppedSegments, 'segment')} that could not be downloaded.`] : []),
];

/** DMM web's /anonymize-nzb: everything happens on this device. */
export function CleanNzbScreen() {
	const theme = useAppTheme();
	const [loaded, setLoaded] = useState<Loaded[]>([]);
	const [keepPassword, setKeepPassword] = useState(true);
	const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
	const [busy, setBusy] = useState(false);
	const nextId = useRef(1);
	const key = ({ id }: Loaded) => `${id} ${keepPassword}`;

	useEffect(() => {
		let active = true;
		void (async () => {
			for (const nzb of loaded) {
				if (outcomes[key(nzb)]) continue;
				const outcome = await clean(nzb.source, keepPassword);
				if (!active) return;
				setOutcomes((current) => ({ ...current, [key(nzb)]: outcome }));
			}
		})();
		return () => { active = false; };
		// Outcomes are kept per file and switch: adding one re-cleans nothing.
	}, [loaded, keepPassword]);

	const pick = async () => {
		try {
			const picked = await (await import('expo-document-picker')).getDocumentAsync({ type: ['application/x-nzb', 'application/octet-stream', '*/*'], multiple: true, copyToCacheDirectory: true });
			if (picked.canceled) return;
			const read = await Promise.all(picked.assets.map(async ({ name, uri }) => ({ id: nextId.current++, name, source: await (await fetch(uri)).text() })));
			setLoaded((current) => [...current, ...read]);
		} catch (caught) {
			Alert.alert('Could not read the file', reasonOf(caught));
		}
	};
	const ready = loaded.flatMap((nzb) => {
		const outcome = outcomes[key(nzb)];
		return outcome && 'result' in outcome ? [{ id: nzb.id, name: safeNzbName(nzb.name), xml: outcome.result.xml }] : [];
	});
	const save = async (files: typeof ready) => {
		setBusy(true);
		try {
			const saved = await saveFiles(files.map(({ name, xml }) => ({ name, mimeType: 'application/x-nzb', content: xml })));
			if (saved) Alert.alert('Saved', count(saved, 'clean NZB'));
		} catch (caught) {
			Alert.alert('Could not save', reasonOf(caught));
		} finally {
			setBusy(false);
		}
	};

	return (
		<ToolPage title="Clean an NZB">
			<Note>Indexers mark NZBs with your account. This makes a copy without the marks, on this device; nothing is uploaded.</Note>
			<ToolSwitch title="Keep the archive password" value={keepPassword} onChange={setKeepPassword} />
			<Wrap>
				<ToolButton kind={loaded.length ? 'outline' : 'primary'} icon="file-plus-outline" label="Choose NZB files" onPress={() => void pick()} />
				{ready.length > 1 ? <ToolButton kind="primary" icon="download" label={`Save all ${ready.length}`} disabled={busy} onPress={() => void save(ready)} /> : null}
			</Wrap>
			{loaded.map((nzb) => {
				const outcome = outcomes[key(nzb)];
				const mine = ready.find(({ id }) => id === nzb.id);
				return (
					<View key={nzb.id} style={[styles.accountCard, { marginHorizontal: 0, marginVertical: 0, padding: 12, gap: 6, backgroundColor: theme.surface, borderColor: theme.border }]}>
						<View style={styles.rowBetween}>
							<Text numberOfLines={2} style={{ color: theme.text, fontSize: 14.5, fontWeight: '600', flex: 1 }}>{nzb.name}</Text>
							{mine ? <ToolButton label="Save" accessibilityLabel={`Save ${nzb.name}`} disabled={busy} onPress={() => void save([mine])} /> : null}
							<Pressable accessibilityRole="button" accessibilityLabel={`Remove ${nzb.name}`} onPress={() => setLoaded((current) => current.filter(({ id }) => id !== nzb.id))} hitSlop={8}><Icon name="close" size={22} color={theme.muted} /></Pressable>
						</View>
						{!outcome ? <Note>Cleaning…</Note> : 'error' in outcome ? <Note danger>{outcome.error}</Note> : (
							<>
								<Note>{`${count(outcome.result.files, 'file')}, ${count(outcome.result.segments, 'segment')}`}</Note>
								<Text style={{ color: theme.text, fontSize: 13.5, lineHeight: 19 }}>{outcome.result.removed.length ? `Removed: ${outcome.result.removed.join(', ')}` : 'Nothing on it named you.'}</Text>
								{warnings(outcome.result).map((text) => <Note key={text}>{text}</Note>)}
							</>
						)}
					</View>
				);
			})}
		</ToolPage>
	);
}
