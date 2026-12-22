/**
 * Settings on a TV: Privacy policy and Help and support each get a button that shows a QR code of the page (a TV has
 * no browser). One code is open at a time; pressing the open one's button hides it.
 */
export function pageCodeButton(shown: string | null, path: string, title: string) {
	const open = shown === path;
	return {
		label: open ? 'Hide code' : 'Show code',
		accessibilityLabel: `${open ? 'Hide' : 'Show'} ${title} QR code`,
		active: open,
		next: open ? null : path,
	};
}

/**
 * Scrolls once each time a code opens. The code's onLayout also fires when rows above it change height (a tracker
 * card expanding while it is open), and scrolling again then would pull the page away from where the remote went.
 */
export function scrollOncePerOpening(scroll: () => void) {
	let done = true;
	return {
		opened() {
			done = false;
		},
		laidOut() {
			if (done) return;
			done = true;
			scroll();
		},
	};
}
