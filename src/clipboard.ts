import { Platform, TurboModuleRegistry, type TurboModule } from 'react-native';

interface NativeClipboard extends TurboModule {
	setString(text: string): void;
}

/** Copies text, or answers false where nothing can (a TV has nowhere to paste it). */
export async function copyText(text: string): Promise<boolean> {
	if (Platform.isTV) return false;
	if (Platform.OS === 'web') return navigator.clipboard.writeText(text).then(() => true, () => false);
	// React Native still carries this module; only its JavaScript wrapper is deprecated.
	const native = TurboModuleRegistry.get<NativeClipboard>('Clipboard');
	native?.setString(text);
	return Boolean(native);
}
