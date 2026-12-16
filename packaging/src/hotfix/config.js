function kind(value) {
    return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
}
function field(value, key) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property?.enumerable || !Object.hasOwn(property, 'value')) {
        throw new TypeError('Expected a JSON config data field ' + key);
    }
    return property.value;
}
/** Snapshot both inputs. A missing field inherits its installed value, even in a nested record. */
export function mergeConfig(base, patch) {
    const parents = new Set();
    function copy(value, previous) {
        if (previous !== undefined && kind(previous) !== kind(value))
            throw new TypeError('Config type mismatch');
        if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value))
            return value;
        if (typeof value !== 'object')
            throw new TypeError('Expected a finite JSON config value');
        if (parents.has(value))
            throw new TypeError('Cyclic config');
        parents.add(value);
        const keys = Reflect.ownKeys(value);
        if (Array.isArray(value)) {
            if (keys.length !== value.length + 1)
                throw new TypeError('Expected a dense config array');
            const result = [];
            for (let i = 0; i < value.length; i++)
                result.push(copy(field(value, String(i))));
            parents.delete(value);
            return Object.freeze(result);
        }
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null)
            throw new TypeError('Expected a plain config object');
        const result = { ...previous };
        for (const key of keys) {
            if (typeof key !== 'string' || key === '__proto__' || key === 'prototype' || key === 'constructor') {
                throw new TypeError('Unsafe config key ' + String(key));
            }
            result[key] = copy(field(value, key), Object.hasOwn(result, key) ? result[key] : undefined);
        }
        parents.delete(value);
        return Object.freeze(result);
    }
    return copy(patch, copy(base));
}
