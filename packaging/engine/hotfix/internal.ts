// Private token shared only among internal @lumiogames/update-kit modules (not listed in package exports).
// Lets client.ts skip redundant host-side SHA-256 re-verification when client.ts itself is about to verify
// the bytes at the consumer boundary or just verified the object in the same session.
export const CLIENT_VERIFY_TOKEN: unique symbol = Symbol('update-kit.client-verify');
