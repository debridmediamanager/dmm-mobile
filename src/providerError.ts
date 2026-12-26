import type { ProviderId } from './model';

export class ProviderApiError extends Error {
	readonly provider: ProviderId;
	readonly code: string;
	readonly status?: number;

	constructor(provider: ProviderId, message: string, code = 'provider_error', status?: number) {
		super(message);
		this.name = 'ProviderApiError';
		this.provider = provider;
		this.code = code;
		this.status = status;
	}
}
