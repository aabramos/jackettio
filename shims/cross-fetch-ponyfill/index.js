// Same exports as cross-fetch-ponyfill, from the fetch built into Node.js (18+).
// parse-torrent only uses fetch to download a torrent from a URL, which Jackettio does not do.
export const fetch = globalThis.fetch;
export default fetch;

export const Blob = globalThis.Blob;
export const File = globalThis.File;
export const FormData = globalThis.FormData;
export const Headers = globalThis.Headers;
export const Request = globalThis.Request;
export const Response = globalThis.Response;
export const AbortController = globalThis.AbortController;
export const AbortSignal = globalThis.AbortSignal;
