const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function validHost(host) {
  if (host.startsWith('[')) {
    const address = host.slice(1, -1);
    const halves = address.split('::');
    const groups = halves.flatMap((half) => half ? half.split(':') : []);
    return halves.length <= 2 && (halves.length === 2 ? groups.length < 8 : groups.length === 8) &&
      groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group));
  }
  return host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
}

/** 基址由发行渠道预置。部分小游戏没有浏览器 URL 全局，所以在这里校验 HTTP(S) 层级地址。 */
export function assetBaseUrl(value) {
  const invalid = () => new TypeError('资源基址需要 HTTPS 域名和无歧义的目录，开发可用回环 HTTP');
  if (typeof value !== 'string' || /[\\?#\x00-\x20\x7f]/.test(value)) throw invalid();
  const match = /^(https?):\/\/(\[[a-f\d:]+\]|[a-z\d.-]+)(?::(\d{1,5}))?(\/.*)?$/i.exec(value);
  if (!match) throw invalid();
  const [, scheme, hostname, port, path = ''] = match;
  if (!validHost(hostname) || (port && (Number(port) < 1 || Number(port) > 65535))) throw invalid();
  if (scheme.toLowerCase() === 'http' && !loopback.has(hostname.toLowerCase())) throw invalid();
  for (const encoded of path.split('/')) {
    const part = decodeURIComponent(encoded);
    if (part === '.' || part === '..' || /[\\/%?#\x00-\x1f\x7f]/.test(part)) throw invalid();
  }
  return value.endsWith('/') ? value : value + '/';
}
