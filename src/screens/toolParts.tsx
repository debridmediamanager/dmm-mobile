import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Alert, KeyboardAvoidingView, Linking, Platform, ScrollView, Switch, Text, View } from 'react-native';
import { copyText } from '../clipboard';
import { maskKey } from '../connect';
import { useAppTheme } from '../theme';
import { Icon, Pressable, Screen, styles, TextField, useLayout, type IconName } from '../ui';
import { TvHeading } from './ListsScreen';
import { QrSheet } from './QrSheet';

// The Tools screens' common pieces. Only discovery's screens import this: it stays out of the Apple bundle with them.
export const toolEdges = Platform.isTV ? (['top', 'bottom'] as const) : (['bottom'] as const);
export const reasonOf = (caught: unknown): string => (caught instanceof Error ? caught.message : String(caught));

const OpenLink = createContext<(title: string, url: string) => void>(() => undefined);
/** Opens a page. A TV has no browser, so it shows a QR code: public addresses only, never one with a key in it. */
export const useOpenLink = () => useContext(OpenLink);

export function ToolPage({ title, children }: { title: string; children: ReactNode }) {
	const { wide } = useLayout();
	const [qr, setQr] = useState<{ title: string; url: string } | null>(null);
	const open = (name: string, url: string) => {
		if (Platform.isTV) setQr({ title: name, url });
		else void Linking.openURL(url).catch(() => Alert.alert('Could not open the page', name));
	};
	return (
		<Screen edges={[...toolEdges]}>
			<TvHeading title={title} />
			<OpenLink.Provider value={open}>
				<KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
					<ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { gap: 10 }, wide && styles.contentWide]}>{children}</ScrollView>
				</KeyboardAvoidingView>
			</OpenLink.Provider>
			{qr ? <QrSheet {...qr} detail="Scan to open it on your phone." onClose={() => setQr(null)} /> : null}
		</Screen>
	);
}

export function Heading({ children }: { children: string }) {
	const theme = useAppTheme();
	return <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700', marginTop: 10 }}>{children}</Text>;
}
export function Note({ children, danger = false }: { children: ReactNode; danger?: boolean }) {
	const theme = useAppTheme();
	return <Text accessibilityLiveRegion={danger ? 'polite' : undefined} style={{ color: danger ? theme.danger : theme.muted, fontSize: 13, lineHeight: 18 }}>{children}</Text>;
}
export const Wrap = ({ children }: { children: ReactNode }) => <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>{children}</View>;

export function ToolRow({ icon, title, detail, onPress, preferred = false }: { icon: IconName; title: string; detail?: string; onPress: () => void; preferred?: boolean }) {
	const theme = useAppTheme();
	return (
		<Pressable hasTVPreferredFocus={Platform.isTV && preferred} accessibilityRole="button" accessibilityLabel={detail ? `${title}, ${detail}` : title} onPress={onPress} style={({ pressed }) => [styles.row, { minHeight: 50, gap: 12, paddingHorizontal: 4, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: pressed ? theme.surface : 'transparent' }]}>
			<Icon name={icon} size={22} color={theme.accent} />
			<View style={{ flex: 1, paddingVertical: 6 }}>
				<Text style={{ color: theme.text, fontSize: 15, fontWeight: '600' }}>{title}</Text>
				{detail ? <Text style={{ color: theme.muted, fontSize: 12.5 }}>{detail}</Text> : null}
			</View>
			<Icon name="chevron-right" size={22} color={theme.muted} />
		</Pressable>
	);
}

export function ToolButton({ label, accessibilityLabel = label, onPress, icon, kind = 'outline', disabled = false }: { label: string; accessibilityLabel?: string; onPress: () => void; icon?: IconName; kind?: 'primary' | 'outline' | 'danger'; disabled?: boolean }) {
	const theme = useAppTheme();
	const color = kind === 'primary' ? theme.onAccent : kind === 'danger' ? theme.danger : theme.accent;
	return (
		<Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={[styles.outlineButton, { flexDirection: 'row', alignItems: 'center', gap: 5, borderColor: kind === 'primary' ? theme.accent : color, backgroundColor: kind === 'primary' ? theme.accent : 'transparent', opacity: disabled ? 0.55 : 1 }]}>
			{icon ? <Icon name={icon} size={16} color={color} /> : null}
			<Text style={[styles.outlineButtonText, { color }]}>{label}</Text>
		</Pressable>
	);
}

export function ToolSwitch({ title, value, onChange, detail }: { title: string; value: boolean; onChange: (next: boolean) => void; detail?: string }) {
	const theme = useAppTheme();
	return (
		<View>
			<View style={[styles.rowBetween, { minHeight: 40, gap: 12 }]}>
				<Text style={{ color: theme.text, fontSize: 15, flex: 1 }}>{title}</Text>
				<Switch accessibilityLabel={title} value={value} onValueChange={onChange} trackColor={{ true: theme.accent, false: theme.border }} thumbColor={Platform.OS === 'android' ? theme.surface : undefined} />
			</View>
			{detail ? <Note>{detail}</Note> : null}
		</View>
	);
}

export function ToolField({ label, value, onChange, placeholder, secret = false, numeric = false, multiline = false, keyboard, maxLength, onSubmit }: { label: string; value: string; onChange: (text: string) => void; placeholder?: string; secret?: boolean; numeric?: boolean; multiline?: boolean; keyboard?: 'email-address'; maxLength?: number; onSubmit?: () => void }) {
	const theme = useAppTheme();
	return (
		<View style={{ gap: 4 }}>
			<Text style={{ color: theme.muted, fontSize: 13 }}>{label}</Text>
			<TextField accessibilityLabel={label} value={value} onChangeText={onChange} onSubmitEditing={onSubmit} placeholder={placeholder} placeholderTextColor={theme.muted} autoCapitalize="none" autoCorrect={false} secureTextEntry={secret} keyboardType={keyboard ?? (numeric ? 'number-pad' : 'default')} multiline={multiline} maxLength={maxLength} returnKeyType={multiline ? undefined : 'done'} style={[styles.input, multiline && { minHeight: 84, textAlignVertical: 'top' }, { color: theme.text, borderColor: theme.border, backgroundColor: theme.input, fontSize: 15, paddingVertical: 8 }]} />
		</View>
	);
}

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });
/** A value to put into another app. `secret` is the part of it that stays masked until it is shown; copying takes it whole. */
export function CopyRow({ label, value, secret, block = false }: { label: string; value: string; secret?: string; block?: boolean }) {
	const theme = useAppTheme();
	const [shown, setShown] = useState(false);
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return undefined;
		const timer = setTimeout(() => setCopied(false), 2000);
		return () => clearTimeout(timer);
	}, [copied]);
	const copy = () => void copyText(value).then((done) => (done ? setCopied(true) : Alert.alert('Could not copy', 'Select the text and copy it instead.')));
	const text = secret && !shown ? value.split(secret).join(maskKey(secret)) : value;
	return (
		<View style={{ borderWidth: 1, borderColor: theme.border, borderRadius: 10, backgroundColor: theme.surface, paddingVertical: 6, paddingLeft: 12, paddingRight: 6, flexDirection: 'row', alignItems: block ? 'flex-start' : 'center', gap: 4 }}>
			<View style={{ flex: 1 }}>
				<Text style={{ color: theme.muted, fontSize: 12 }}>{label}</Text>
				<Text selectable={!Platform.isTV && !(secret && !shown)} style={{ color: theme.text, fontSize: 13.5, fontFamily: mono }}>{text}</Text>
			</View>
			{secret ? <Mini icon={shown ? 'eye-off-outline' : 'eye-outline'} label={`${shown ? 'Hide' : 'Show'} ${label}`} onPress={() => setShown(!shown)} /> : null}
			{Platform.isTV ? null : <Mini icon={copied ? 'check' : 'content-copy'} label={copied ? `${label} copied` : `Copy ${label}`} onPress={copy} />}
		</View>
	);
}
function Mini({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
	const theme = useAppTheme();
	return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}><Icon name={icon} size={19} color={theme.accent} /></Pressable>;
}
export const Mono = ({ children }: { children: string }) => {
	const theme = useAppTheme();
	return <Text selectable={!Platform.isTV} style={{ color: theme.text, fontSize: 12, fontFamily: mono }}>{children}</Text>;
};
