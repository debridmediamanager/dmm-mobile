import { useRef, useState } from 'react';
import { errorText } from '../offline';
import { canSend, EMPTY_NOTICE, MAX_LENGTH, receiptText, sendNotice, type Notice, type NoticeReceipt } from '../takedown';
import { CopyRow, Heading, Note, ToolButton, ToolField, ToolPage, ToolSwitch } from './toolParts';

/** DMM web's /copyright: asks for listings that point to someone's work to be removed. */
export function CopyrightScreen() {
	const [notice, setNotice] = useState<Notice>(EMPTY_NOTICE);
	const [receipt, setReceipt] = useState<NoticeReceipt | null>(null);
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	// Two quick presses are one notice.
	const sending = useRef(false);
	const text = (key: 'claimantName' | 'claimantEmail' | 'representing' | 'work' | 'locations' | 'releaseNames' | 'reason') => ({ value: notice[key], maxLength: MAX_LENGTH[key], onChange: (value: string) => setNotice((now) => ({ ...now, [key]: value })) });
	const flag = (key: 'goodFaith' | 'accurate') => ({ value: notice[key], onChange: (value: boolean) => setNotice((now) => ({ ...now, [key]: value })) });
	const send = async () => {
		if (sending.current) return;
		sending.current = true;
		setBusy(true);
		setError('');
		try {
			setReceipt(await sendNotice(notice));
		} catch (caught) {
			setError(errorText(caught));
		} finally {
			sending.current = false;
			setBusy(false);
		}
	};
	if (receipt) {
		return (
			<ToolPage title="Copyright notice">
				<Heading>Notice received</Heading>
				<Note>Keep this reference for your records.</Note>
				<CopyRow label="Reference" value={receipt.id} />
				<Note>{receiptText(receipt)}</Note>
			</ToolPage>
		);
	}
	return (
		<ToolPage title="Copyright notice">
			<Note>DMM stores no files. It lists torrent hashes and Usenet release names. If one points to your work without your permission, ask us to remove it here. We review every notice.</Note>
			<Heading>About you</Heading>
			<ToolField label="Full name" {...text('claimantName')} />
			<ToolField label="Email address" keyboard="email-address" {...text('claimantEmail')} />
			<ToolField label="Rights holder you act for" placeholder="Empty if you own the rights" {...text('representing')} />
			<Heading>What to remove</Heading>
			<ToolField multiline label="The copyrighted work" placeholder="Title, year, edition" {...text('work')} />
			<ToolField multiline label="Torrent hashes and links" placeholder="Hashes, magnet links or DMM share pages" {...text('locations')} />
			<ToolField multiline label="Usenet release names (optional)" placeholder="One per line" {...text('releaseNames')} />
			<ToolField multiline label="Why this infringes your rights" {...text('reason')} />
			<Heading>Statements</Heading>
			<ToolSwitch title="I believe in good faith that this use is not authorised by the rights holder, its agent or the law." {...flag('goodFaith')} />
			<ToolSwitch title="The information in this notice is accurate, and I own the rights or am authorised to act for the owner." {...flag('accurate')} />
			{error ? <Note danger>{error}</Note> : null}
			<ToolButton kind="primary" label={busy ? 'Sending…' : 'Send notice'} disabled={busy || !canSend(notice)} onPress={() => void send()} />
		</ToolPage>
	);
}
