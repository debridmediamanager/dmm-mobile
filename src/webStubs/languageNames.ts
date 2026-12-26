import { languageName } from '../mediaInfo';

const REGIONS: Record<string, string> = { '419': 'Latin America', br: 'Brazil', pt: 'Portugal', es: 'Spain', mx: 'Mexico', us: 'United States', gb: 'United Kingdom', ca: 'Canada', fr: 'France', cn: 'China', tw: 'Taiwan', hk: 'Hong Kong', hans: 'Simplified', hant: 'Traditional' };

/** Intl.DisplayNames for languages, which Hermes on Android does not have: undefined for a code nobody named. */
export const languageNames = {
	of(tag: string): string | undefined {
		const [language, ...rest] = tag.toLowerCase().split('-');
		const name = languageName(language);
		if (name === 'Unknown language' || name === language.toUpperCase()) return undefined;
		return rest.length ? `${name} (${rest.map((part) => REGIONS[part] ?? part.toUpperCase()).join(', ')})` : name;
	},
};
