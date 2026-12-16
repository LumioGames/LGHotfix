/** Match fatal UTF-8 decoding (including a single leading BOM) on mini-game hosts. */
export function decodeUtf8(bytes) {
    if (typeof TextDecoder === 'function')
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const chunks = [];
    const points = [];
    let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (i < bytes.length) {
        const first = bytes[i++];
        let point = first;
        if (first >= 0x80) {
            if (first < 0xc2 || first > 0xf4)
                throw new TypeError('Invalid UTF-8 leading byte');
            const count = first < 0xe0 ? 1 : first < 0xf0 ? 2 : 3;
            if (i + count > bytes.length)
                throw new TypeError('Truncated UTF-8 sequence');
            point = first & (0x3f >> count);
            for (let j = 0; j < count; j++) {
                const next = bytes[i++];
                if ((next & 0xc0) !== 0x80)
                    throw new TypeError('Invalid UTF-8 continuation');
                point = (point << 6) | (next & 0x3f);
            }
            const minimum = count === 1 ? 0x80 : count === 2 ? 0x800 : 0x10000;
            if (point < minimum || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) {
                throw new TypeError('Invalid UTF-8 scalar');
            }
        }
        points.push(point);
        // Bound the argument list and temporary storage for multi-megabyte manifests.
        if (points.length === 4096) {
            chunks.push(String.fromCodePoint(...points));
            points.length = 0;
        }
    }
    chunks.push(String.fromCodePoint(...points));
    return chunks.join('');
}
