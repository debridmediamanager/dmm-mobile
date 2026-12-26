import type { ProviderId } from './model';

export class ProviderApiError extends Error {
	readonly provider: ProviderId;
	readonly code: string;
	readonly status?: number;
	/** The provider's own code for it, where its answer had one. */
	readonly reason?: string;

	constructor(provider: ProviderId, message: string, code = 'provider_error', status?: number, reason?: string) {
		super(message);
		this.name = 'ProviderApiError';
		this.provider = provider;
		this.code = code;
		this.status = status;
		this.reason = reason;
	}
}
