import { safeName } from './format.js';
import { CLIENT_VERIFY_TOKEN } from './hotfix/internal.js';
import { bundledObjectPath } from './hotfix/protocol.js';
import { asBytes, createMiniBusinessStore, errorText, readMiniFile, transportFailure } from './mini.js';
import { checkResponse, createBusinessFileHost, readFileBundle } from './business-files.js';

function headers(header = {}) {
  const values = new Map(Object.entries(header).map(([name, value]) => [name.toLowerCase(), value]));
  return name => values.get(name);
}

function requestBytes(api, url, options) {
  const { signal, limit } = options;
  return new Promise((resolve, reject) => {
    let task, done = false;
    function finish(error, value) {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', abort);
      if (value === undefined) reject(error);
      else resolve(value);
    }
    function stop(error) {
      if (done) return;
      finish(error);
      task?.abort?.();
    }
    const abort = () => stop(signal.reason ?? new Error('Request aborted'));
    function success(response) {
      if (done) return;
      try {
        const { profile, statusCode, header, data } = response;
        if (profile?.redirectStart > 0 || profile?.redirectEnd > 0 || (response.url && response.url !== url)) {
          throw new Error('Hotfix redirect rejected');
        }
        const length = checkResponse(statusCode, headers(header), options);
        const bytes = asBytes(data);
        if (bytes.length > limit) throw new Error('Hotfix size limit exceeded');
        finish(null, { bytes: new Uint8Array(bytes), length });
      } catch (error) { finish(error); }
    }
    signal?.addEventListener('abort', abort, { once: true });
    try {
      task = api.request({
        url, method: 'GET', dataType: 'text', responseType: 'arraybuffer', enableCache: false, redirect: 'manual',
        success, fail: error => finish(transportFailure('微信资源请求失败 ', error)),
      });
      if (!done) task?.onHeadersReceived?.(({ header, statusCode }) => {
        try { checkResponse(statusCode ?? 200, headers(header), options); }
        catch (error) { stop(error); }
      });
    } catch (error) { finish(transportFailure('微信资源请求失败 ', error)); }
  });
}

export function createWeChatHotfixHost({ api, baseUrl, crypto }) {
  if (typeof api?.request !== 'function') throw new Error('微信缺少原生 request 接口');
  const store = createMiniBusinessStore(api);
  const host = createBusinessFileHost({
    baseUrl, crypto, store, request: (url, options) => requestBytes(api, url, options),
  });
  return {
    ...host,
    async objectUri(scope, asset, token) {
      if (asset.kind !== 'data') throw new Error('Code URI unavailable');
      const path = bundledObjectPath(asset);
      const uri = store.blobPath(scope, path);
      if (!uri) throw new Error('Verified object URI unavailable');
      if (token !== CLIENT_VERIFY_TOKEN) {
        if (!await host.verifyObject(scope, asset) || store.blobPath(scope, path) !== uri) {
          throw new Error('Verified object URI unavailable');
        }
      }
      return uri;
    },
  };
}

export async function readWeChatBundle(api, directory = 'client-bundle') {
  if (typeof directory !== 'string' || !directory.split('/').every(safeName)) {
    throw new Error('微信首包需要安全的包内相对目录');
  }
  const fs = api?.getFileSystemManager?.();
  if (typeof fs?.readFile !== 'function') throw new Error('微信缺少原生 readFile 接口');
  const bundle = await readFileBundle(async (path, limit) => {
    try {
      const bytes = await readMiniFile(fs, directory + '/' + path);
      return bytes.length <= limit ? new Uint8Array(bytes) : null;
    } catch (error) { throw new Error('读取微信首包失败 ' + errorText(error)); }
  });
  return {
    ...bundle,
    uri(asset) { return asset.kind === 'data' ? directory + '/' + bundledObjectPath(asset) : undefined; },
  };
}
