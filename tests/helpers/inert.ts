/** Answers every property, call and construction with itself, so real registration code runs without the parts a test does not care about. */
export function inert(): unknown {
    const fn = function () { return proxy; };
    const proxy: unknown = new Proxy(fn, {
        get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : key === 'then' ? undefined : key === Symbol.iterator ? () => [][Symbol.iterator]() : proxy),
        apply: () => proxy,
        construct: () => proxy as object,
    });
    return proxy;
}
