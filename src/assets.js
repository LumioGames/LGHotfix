import { resourceSession } from './cache-lifecycle.js';
import { scopePath, validateManifest, verifyEnvelope } from './protocol.js';

/** 两个可信清单序号相同时比较内容。资源顺序、公钥轮换和 JSON 排版不影响发行身份。 */
function sameRelease(a, b) {
  if (a.release !== b.release || a.assets.length !== b.assets.length) return false;
  const byId = new Map(b.assets.map(asset => [asset.id, asset]));
  return a.assets.every(asset => {
    const other = byId.get(asset.id);
    return other && asset.type === other.type && asset.size === other.size && asset.sha256 === other.sha256;
  });
}

function groupAssets(assets) {
  const groups = new Map();
  for (const asset of assets) {
    const group = groups.get(asset.sha256);
    if (group) group.push(asset);
    else groups.set(asset.sha256, [asset]);
  }
  return groups.values();
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

export function createAssets({ scope, bundled, store, transport, crypto, readBundled, validateAsset }) {
  // validateManifest 返回独立的只读快照。游戏侧修改配置对象不能让本次下载跨渠道。
  scope = Object.freeze({ app: scope.app, target: scope.target, channel: scope.channel, abi: scope.abi });
  const scopeKey = scopePath(scope);
  const base = validateManifest(bundled, scope);
  const baseByHash = new Map(base.assets.map(asset => [asset.sha256, asset]));
  const maintenance = typeof store.maintenance?.acquire === 'function' && typeof store.maintenance?.sweep === 'function'
    ? store.maintenance : undefined;
  let pending;

  async function use() {
    if (!maintenance) return;
    const release = await maintenance.acquire(scopeKey, 'shared');
    if (typeof release !== 'function') throw new Error('无法取得缓存使用锁');
    return release;
  }

  async function checkedBytes(asset, value) {
    if (!ArrayBuffer.isView(value) || Object.prototype.toString.call(value) !== '[object Uint8Array]' ||
        value.byteLength !== asset.size) return null;
    // 接入方可以复用自己的 I/O 缓冲区；验签之后只能交付校验时的那一份字节。
    const bytes = new Uint8Array(value);
    return await crypto.digest(bytes) === asset.sha256 ? bytes : null;
  }

  async function localBytes(asset, canDownload = false) {
    // 即使素材改名，只要内容摘要相同，安装包中的文件也可直接服务新版。
    const builtIn = baseByHash.get(asset.sha256);
    let bundleError;
    if (builtIn) {
      let original;
      try { original = await readBundled(builtIn.id); }
      catch (error) { bundleError = error; }
      const bytes = await checkedBytes(asset, original);
      if (bytes) return bytes;
    }
    const cached = await checkedBytes(asset, await store.readBlob(scopeKey, asset.sha256));
    if (!cached && bundleError && !canDownload) {
      throw new Error('读取基础资源失败 ' + builtIn.id + '。' + errorText(bundleError));
    }
    return cached;
  }

  async function checkContent(assets, bytes) {
    if (!validateAsset) return;
    // 业务方的解析器可能原地改写输入；写缓存和交给其他资源的始终是签名清单对应的原始字节。
    for (const asset of assets) await validateAsset(asset, new Uint8Array(bytes));
  }

  function session(manifest, source, warning, release, bundleOnly = false) {
    const byId = new Map(manifest.assets.map(asset => [asset.id, asset]));
    const snapshot = { manifest, source, ...(warning === undefined ? {} : { warning }) };
    return resourceSession(snapshot, async id => {
      const asset = byId.get(id);
      if (!asset) throw new Error('本次发行缺少资源 ' + id);
      const bytes = bundleOnly ? await checkedBytes(asset, await readBundled(id)) : await localBytes(asset);
      if (!bytes) throw new Error('本地资源丢失或校验失败 ' + id);
      await checkContent([asset], bytes);
      return bytes;
    }, release);
  }

  function checkSameSequence(candidate, installed) {
    if (candidate.sequence === installed.sequence && !sameRelease(candidate, installed)) {
      throw new Error('相同发行序号包含不同的资源或版本标签 ' + candidate.sequence);
    }
  }

  async function open() {
    let release;
    try { release = await use(); }
    catch (error) { return session(base, 'bundled', '缓存不可用。' + errorText(error), undefined, true); }
    try {
      const raw = await store.readHead(scopeKey);
      if (raw === null) return session(base, 'bundled', undefined, release);
      const manifest = await verifyEnvelope(raw, scope, crypto);
      checkSameSequence(manifest, base);
      if (manifest.sequence < base.sequence) {
        return session(base, 'bundled', '安装包已升级，使用较新的基础发行 ' + base.sequence, release);
      }
      if (manifest.sequence === base.sequence) return session(base, 'bundled', undefined, release);
      // 先确认整版均可读，缺图或一份损坏的字模都不会造成新旧资源混用。
      for (const group of groupAssets(manifest.assets)) {
        const bytes = await localBytes(group[0]);
        if (!bytes) throw new Error('缓存资源丢失或校验失败 ' + group[0].id);
        await checkContent(group, bytes);
      }
      return session(manifest, 'cache', undefined, release);
    } catch (error) {
      return session(base, 'bundled', '缓存发行无法打开，使用基础发行。' + errorText(error), release);
    }
  }

  async function installedManifest(raw, signed, candidate) {
    if (raw === null) return base;
    if (raw === signed) return candidate.sequence > base.sequence ? candidate : base;
    let stored;
    try {
      stored = await verifyEnvelope(raw, scope, crypto);
    } catch {
      // 未通过签名的本机记录不能设定版本下限。新清单仍需验签、校验完整数据并通过 CAS。
      return base;
    }
    return stored.sequence > base.sequence ? stored : base;
  }

  async function download() {
    const signed = await transport.readCurrent(scope);
    const candidate = await verifyEnvelope(signed, scope, crypto);
    checkSameSequence(candidate, base);
    let previous = await store.readHead(scopeKey);
    let installed = await installedManifest(previous, signed, candidate);
    let downloadedBytes = 0;
    let downloadedFiles = 0;
    const result = (status, sequence) => ({ status, sequence, downloadedBytes, downloadedFiles });

    if (candidate.sequence < installed.sequence) return result('superseded', installed.sequence);
    checkSameSequence(candidate, installed);
    for (const group of groupAssets(candidate.assets)) {
      const asset = group[0];
      const local = await localBytes(asset, true);
      if (local) {
        await checkContent(group, local);
        continue;
      }
      const bytes = await checkedBytes(asset, await transport.readObject(scope, asset.sha256));
      if (!bytes) throw new Error('下载的资源长度或 SHA-256 不匹配 ' + asset.id);
      await checkContent(group, bytes);
      await store.writeBlob(scopeKey, asset.sha256, bytes);
      downloadedFiles++;
      downloadedBytes += bytes.byteLength;
    }

    // 各进程可提前写相同的内容寻址对象。只有比较交换成功的完整清单可以对下一局可见。
    for (;;) {
      const unchanged = candidate.sequence === installed.sequence && !downloadedFiles;
      if ((previous === signed || (previous === null && candidate.sequence === base.sequence)) && unchanged) {
        const observed = await store.readHead(scopeKey);
        if (observed === previous) return result('current', candidate.sequence);
        previous = observed;
      } else {
        if (await store.swapHead(scopeKey, previous, signed)) {
          return result(unchanged ? 'current' : 'ready', candidate.sequence);
        }
        previous = await store.readHead(scopeKey);
      }
      installed = await installedManifest(previous, signed, candidate);
      if (candidate.sequence < installed.sequence) return result('superseded', installed.sequence);
      checkSameSequence(candidate, installed);
    }
  }

  async function stageWithLease() {
    const release = await use();
    try { return await download(); }
    finally { await release?.(); }
  }

  async function compact() {
    if (!maintenance) return { status: 'unsupported', deletedFiles: 0, deletedBytes: 0 };
    let release;
    try { release = await maintenance.acquire(scopeKey, 'exclusive'); }
    catch (error) {
      if (error?.name === 'SecurityError' || error?.name === 'NotSupportedError') {
        return { status: 'unsupported', deletedFiles: 0, deletedBytes: 0 };
      }
      throw error;
    }
    if (release === null) return { status: 'busy', deletedFiles: 0, deletedBytes: 0 };
    if (typeof release !== 'function') throw new Error('存储返回了无效的缓存维护锁');
    try {
      const retained = new Set(baseByHash.keys());
      const raw = await store.readHead(scopeKey);
      if (raw !== null) {
        const manifest = await verifyEnvelope(raw, scope, crypto);
        checkSameSequence(manifest, base);
        for (const asset of manifest.assets) retained.add(asset.sha256);
      }
      const counts = await maintenance.sweep(scopeKey, retained);
      return { status: 'compacted', ...counts };
    } finally {
      await release();
    }
  }

  return {
    open, compact,
    stage() {
      if (!pending) pending = stageWithLease().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
