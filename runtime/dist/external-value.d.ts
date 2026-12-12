/** `get()` is tracked, so an `observe` over it runs again when `set()` changes it (and set settles).
 *  render=gpu's page-side stand-in for an app that runs in a worker is made of these. */
export declare function externalValue<T>(initial: T): {
    get(): T;
    set(v: T): void;
};
