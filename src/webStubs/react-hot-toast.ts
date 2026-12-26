/** The shared modules only name it in code the app does not call: the pages show their own progress. */
export const toast = { promise: <T,>(work: Promise<T>, _shown: { success?: (answer: T) => string; [key: string]: unknown }, _options?: unknown): Promise<T> => work };
