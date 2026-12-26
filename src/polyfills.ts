/** What Hermes on a device lacks and a package in the bundle calls: @ctrl/video-filename-parser sorts with toSorted. */
if (typeof Array.prototype.toSorted !== 'function')
	Object.defineProperty(Array.prototype, 'toSorted', {
		configurable: true,
		writable: true,
		value<T>(this: T[], compare?: (a: T, b: T) => number): T[] {
			return this.slice().sort(compare);
		},
	});

export {};
