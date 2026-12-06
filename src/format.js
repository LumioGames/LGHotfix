const programFile = /\.(?:js|mjs|cjs|jsx|ts|tsx|wasm|lua|luau|html?|xhtml|svgz?|css|swf|apk|ipa|jar|class|dex|so|dll|dylib|exe)$/i;

export function safeName(value) {
  return typeof value === 'string' && /^[a-z0-9]/i.test(value) && !/[^a-z0-9._-]/i.test(value) &&
    !value.endsWith('.') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

export function isProgramFile(path) {
  return programFile.test(path);
}
