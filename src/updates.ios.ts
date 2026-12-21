/**
 * iPhone, iPad and Apple TV take no fixes over the air: every change there is a build App Review has seen
 * (guidelines 2.5.19 and 5.6). The expo-updates module is not even linked into those builds
 * (package.json expo.autolinking.ios.exclude, plugins/withoutAppleUpdates.js), so nothing here may import it.
 * Same exports as updates.ts, which Android and the web use.
 */
export const fixesOnByDefault = (_os: string, _installer: string | null): boolean => false;
export const fixesAvailable = (): boolean => false;
export const autoFixesOn = async (): Promise<boolean> => false;
export const setAutoFixes = async (_on: boolean): Promise<void> => undefined;
export const fetchFixesOnStart = async (): Promise<void> => undefined;
