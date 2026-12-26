import type { ProviderId } from './model';
import { unionStates } from './savedAccounts';
import { secureText } from './storage';
import { mergeState, type BrowserState, type SyncedLogin } from './sync';

type Service = ProviderId | 'dmm';
interface Missed {
	/** The logins and changes that went to the others only. */
	removed: SyncedLogin[];
	sent: BrowserState;
	/** Whether what it holds is in no save yet. */
	unread: boolean;
}

const secureStore = secureText('dmm.library.missed');

/**
 * The logins DMM could not save to when it saved to the others (it refused one, or its provider was down), with what
 * each missed. What DMM holds behind them is older than behind the others: it must not win once they are back.
 */
export class MissedSaves {
	private logins: Partial<Record<Service, Missed>> = {};
	private loaded: Promise<void> | null = null;

	constructor(private readonly store = secureStore) {}

	load(): Promise<void> {
		this.loaded ??= this.store
			.read()
			.then((raw) => {
				if (raw) this.logins = JSON.parse(raw) as typeof this.logins;
			})
			.catch(() => undefined);
		return this.loaded;
	}

	get services(): Service[] {
		return Object.keys(this.logins) as Service[];
	}
	has = (service: Service): boolean => service in this.logins;
	unread = (service: Service): boolean => Boolean(this.logins[service]?.unread);

	/** What DMM holds behind a login, with what that login missed. */
	catchUp(service: Service, found: BrowserState): BrowserState {
		const missed = this.logins[service];
		if (!missed) return found;
		const kept = mergeState(found, {}, missed.removed);
		// The accounts parked behind a login never read are nowhere else.
		return missed.unread ? unionStates(kept, missed.sent) : { ...kept, ...missed.sent };
	}

	/** After a save: `services` missed it, the `others` have everything. */
	async saved(others: Service[], services: Service[], { removed, sent }: Pick<Missed, 'removed' | 'sent'>, unread: (service: Service) => boolean): Promise<void> {
		if (services.length === 0 && !others.some(this.has)) return;
		const next = { ...this.logins };
		for (const service of others) delete next[service];
		for (const service of services) {
			const before = next[service];
			next[service] = { removed: [...new Set([...(before?.removed ?? []), ...removed])], sent: { ...before?.sent, ...sent }, unread: unread(service) };
		}
		await this.keep(next);
	}

	/** Signed out of it, or in as someone else. */
	async forget(service?: Service): Promise<void> {
		await this.load();
		if (service ? !this.has(service) : this.services.length === 0) return;
		const { [service ?? 'dmm']: _gone, ...others } = this.logins;
		await this.keep(service ? others : {});
	}

	private async keep(logins: typeof this.logins): Promise<void> {
		this.logins = logins;
		await this.store.write(JSON.stringify(logins));
	}
}
