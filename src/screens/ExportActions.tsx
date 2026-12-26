import { useState } from 'react';
import { Alert, Linking, Text } from 'react-native';
import { useApp } from '../AppContext';
import { makesStrm, rdPlayLinks, strmFiles, type ExportLink } from '../exports';
import { PROVIDER_META, type LibraryItem } from '../model';
import { canSaveFiles, pickFolder, saveText } from '../saveFiles';
import { useAppTheme } from '../theme';
import { ActionSheet, Icon, Pressable, styles } from '../ui';
import { http, whileSame } from '../dmmCall';
import { errorText } from '../offline';

const DOWNLOAD_PAGE: Partial<Record<LibraryItem['provider'], (links: string[]) => string>> = {
	rd: (links) => `https://real-debrid.com/downloader?links=${encodeURIComponent(links.slice(0, 553).join('\n'))}`,
	ad: (links) => `https://alldebrid.com/service/?url=${links.map(encodeURIComponent).join('%0D%0A')}`,
};

/** DMM web's Export links, Generate STRM and Download all for a library item. A TV has no folder to save to and no browser. */
export function ExportActions({ item }: { item: LibraryItem }) {
	const theme = useAppTheme();
	const { heldLinks, loginForDmm, loginScope, openFile } = useApp();
	const [busy, setBusy] = useState('');
	const [open, setOpen] = useState(false);
	// A put.io link carries the account's own lasting token: not for a file that may be passed on.
	if (!canSaveFiles || item.files.length === 0 || item.provider === 'pt') return null;

	const links = async (): Promise<{ links: ExportLink[]; failed: number }> => {
		if (item.provider === 'rd') {
			const still = loginScope('rd');
			return { links: await rdPlayLinks(await loginForDmm('rd'), await heldLinks(item), whileSame(still, http)), failed: 0 };
		}
		if (item.provider === 'ad') return { links: await heldLinks(item), failed: 0 };
		const found: ExportLink[] = [];
		// One request per file: TorBox limits how fast it hands out links.
		for (const [index, file] of item.files.entries()) {
			setBusy(`Links ${index + 1}/${item.files.length}…`);
			await openFile(item.provider, item, file.id).then((url) => found.push({ name: file.name, url }), () => undefined);
		}
		return { links: found, failed: item.files.length - found.length };
	};
	const run = (what: string, work: () => Promise<string | null>) => {
		setBusy(what);
		work()
			.then((done) => done && Alert.alert(done))
			.catch((error) => Alert.alert('Could not export', errorText(error)))
			.finally(() => setBusy(''));
	};
	const exportLinks = () => run('Links…', async () => {
		const folder = await pickFolder();
		if (!folder) return null;
		const { links: found, failed } = await links();
		if (!found.length) throw new Error('No links to export.');
		await saveText(folder, `${item.filename}.txt`, found.map((link) => link.url).join('\n'));
		return `Saved ${found.length} link${found.length === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''}`;
	});
	const saveStrm = () => run('STRM…', async () => {
		const folder = await pickFolder();
		if (!folder) return null;
		const files = strmFiles((await links()).links);
		if (!files.length) throw new Error('No files to make STRM files of.');
		for (const [index, file] of files.entries()) {
			setBusy(`STRM ${index + 1}/${files.length}…`);
			await saveText(folder, file.name, file.text);
		}
		return `Saved ${files.length} STRM file${files.length === 1 ? '' : 's'}`;
	});
	const page = DOWNLOAD_PAGE[item.provider];
	const downloadAll = () => run('Opening…', async () => {
		const found = await heldLinks(item);
		if (!found.length) throw new Error('No links to download.');
		await Linking.openURL(page!(found.map((link) => link.url)));
		return null;
	});

	return (
		<>
			<Pressable accessibilityRole="button" accessibilityLabel="Export" onPress={() => setOpen(true)} disabled={Boolean(busy)} style={[styles.outlineButton, { flexDirection: 'row', alignItems: 'center', gap: 5, borderColor: theme.accent, opacity: busy ? 0.55 : 1 }]}>
				<Icon name="file-export-outline" size={16} color={theme.accent} />
				<Text style={[styles.outlineButtonText, { color: theme.accent }]}>{busy || 'Export'}</Text>
			</Pressable>
			{open ? <ActionSheet
				title="Export"
				detail={item.title}
				actions={[
					{ label: 'Links as a text file', onPress: exportLinks },
					...(makesStrm(item) ? [{ label: 'STRM files', onPress: saveStrm }] : []),
					...(page ? [{ label: `Download all on ${PROVIDER_META[item.provider].label}`, onPress: downloadAll }] : []),
				]}
				onClose={() => setOpen(false)}
			/> : null}
		</>
	);
}
