import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { businessEdition, withLocalReleases } from '../../examples/business/releases.mjs';
import { device } from '../support/business-device.js';

// A cold installation does not have audio from the old on-demand group.
export function withRecoveryCases(run) {
  return withLocalReleases('market', async ({ root, pack }) => {
    for (const n of [1, 3, 4]) {
      const path = await businessEdition(root, n);
      const config = JSON.parse(await readFile(path, 'utf8'));
      const file = 'extra.bin';
      config.groups.extra = { policy: 'on-demand', bundled: false };
      config.assets.push({ id: 'extra', file, type: 'application/octet-stream', ext: 'bin', group: 'extra', deps: [] });
      await writeFile(join(dirname(path), file), Buffer.from([n, 128]));
      await writeFile(path, JSON.stringify(config));
      await pack(n, path);
    }
  }, run);
}

export async function exerciseRecovery({ demo, clients, open, cleanup }) {
  const targets = ['ios-app-store', 'google-play'];
  const failures = [];
  async function check(target, scenario, run) {
    try { await run(); }
    catch (cause) { failures.push(new Error(target + ' ' + scenario + ' ' + cause.message, { cause })); }
  }
  async function cold(target, databaseName, loseCatalog = false) {
    const { phone, options } = clients.get(target);
    const { frame, page } = await open(target);
    const attempts = [];
    let recovery;
    try {
      for (let hop = 0; hop < 4; hop++) {
        const game = await frame.evaluate(args => window.enter(args),
          { ...options, databaseName, dropCatalog: loseCatalog && hop === 1 });
        attempts.push(...game.attempts);
        recovery ??= game.recovery;
        if (game.status === 'reloading') {
          phone.state.loaded = phone.state.requests.at(-1);
          await page.reload();
          continue;
        }
        assert.equal(game.status, 'ready');
        await frame.evaluate(() => window.closeSession());
        return { attempts, recovery, sequence: game.frame.sequence };
      }
      assert.fail('Recovery navigation loop');
    } finally { await page.close(); }
  }

  await demo.publish(3);
  for (const target of targets) {
    await check(target, 'lost catalog', async () => {
      const lost = await cold(target, 'lost-catalog', true);
      assert.equal(lost.sequence, 1);
      assert.ok(lost.recovery);
      assert.deepEqual(lost.attempts, [1]);
    });
    await check(target, 'damaged directory', async () => {
      const { phone } = clients.get(target);
      assert.equal((await cold(target, 'corrupt-root')).sequence, 3);
      const root = phone.state.loaded;
      assert.notEqual(root, phone.installed);
      await writeFile(join(root, 'index.html'), 'damaged image');
      for (let i = 0; i < 2; i++) {
        const fallback = await cold(target, 'corrupt-root');
        assert.equal(fallback.sequence, 1);
        assert.ok(fallback.recovery);
        assert.notEqual(phone.state.loaded, root);
      }
    });
  }

  await demo.publish(4);
  for (const target of targets) await check(target, 'first update failed', async () => {
    const client = clients.get(target);
    client.phone = await device({ after: fn => cleanup.push(fn) }, client.options.platform);
    demo.requests.length = 0;
    const failed = await cold(target, 'first-fault');
    assert.equal(failed.sequence, 1);
    assert.deepEqual(failed.attempts, [4, 1]);
    assert.ok(failed.recovery);
    const extra = (await demo.manifest(target, 1)).assets.find(a => a.id === 'extra');
    assert.ok(!demo.downloads().includes(extra.sha256), 'restoring should not fetch an uncached optional asset');
    const restart = await cold(target, 'first-fault');
    assert.equal(restart.sequence, 1);
    assert.deepEqual(restart.attempts, [1]);
    assert.ok(restart.recovery);
  });
  if (failures.length) throw new AggregateError(failures, 'Mobile recovery failed');
}
