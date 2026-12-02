/** Show content in an island's element: a module (a `.js` or `.mjs` URL) whose export — named
 *  after `#`, `default` when none — is called with the element and the island's handle, as a
 *  page mounts a tenant; or a page, in a frame filling the element. Answers what takes it down. */
export declare function mountSource(el: HTMLElement, url: string, handle: unknown): () => void;
