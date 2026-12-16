import type { BusinessOptions } from './business-contract.js';
import type { ProbeV2 } from './contract.js';
import { verifyProbe } from './protocol.js';

export interface Release {
  envelope: string;
  probe: ProbeV2;
}

export interface Pending {
  phase: 'mounting' | 'running';
  release: Release;
}

export interface Block {
  release: Release;
  reason: 'interrupted' | 'failed' | 'timeout' | 'unavailable';
}

export function recoveryMessage(block: Block) {
  const reason = block.reason === 'unavailable' ? 'failed because local data was unavailable' : block.reason;
  return 'Business release ' + block.release.probe.sequence + ' startup ' + reason;
}

/** Called under acquireBoot. The journal can point at signed releases, never grant trust to one. */
export async function openJournal({ host, scope, crypto, bundled }: BusinessOptions, key: string) {
  const known = new Map<number, Release>();
  function remember(envelope: string, probe: ProbeV2): Release {
    const seen = known.get(probe.sequence);
    // verifyProbe constructs the same normalized fields in a fixed order.
    if (seen && JSON.stringify(seen.probe) !== JSON.stringify(probe)) {
      throw new Error('Conflicting release for sequence ' + probe.sequence);
    }
    if (seen) return seen;
    const release = { envelope, probe };
    known.set(probe.sequence, release);
    return release;
  }
  const verify = async (envelope: string) => remember(envelope, await verifyProbe(envelope, scope, crypto));
  const installed = await verify(bundled.envelope);
  let expected = await host.readHead(key);
  let damaged = false;
  let good = installed;
  let blocked: Block | undefined;
  let pending: Pending | undefined;

  async function local(envelope: string) {
    let probe;
    try { probe = await verifyProbe(envelope, scope, crypto); }
    catch { damaged = true; return; }
    return remember(envelope, probe);
  }
  if (expected !== null) {
    let data;
    try { data = JSON.parse(expected); }
    catch { damaged = true; }
    if (data?.format !== 1) damaged = true;
    else {
      const saved = await local(data.good);
      if (saved && saved.probe.sequence > good.probe.sequence) good = saved;
      if (data.blocked) {
        const release = await local(data.blocked);
        if (release && release.probe.sequence > good.probe.sequence) {
          const reason = data.reason === 'interrupted' || data.reason === 'timeout' || data.reason === 'unavailable'
            ? data.reason : 'failed';
          blocked = { release, reason };
        }
      }
      if (data.pending) {
        const release = await local(data.pending);
        const phase = data.phase;
        if (phase !== 'mounting' && phase !== 'running') damaged = true;
        else if (release && ((phase === 'mounting' && (release === good || release === installed)) ||
            release.probe.sequence > (blocked?.release ?? good).probe.sequence)) pending = { phase, release };
      }
    }
  }

  async function save(healthy: Release, block?: Block, next?: Pending) {
    // Store only signed identity and finite state, never exception text, player data or paths.
    const text = JSON.stringify({ format: 1, good: healthy.envelope, blocked: block?.release.envelope,
      reason: block?.reason, pending: next?.release.envelope, phase: next?.phase });
    if (expected === text) return;
    if (!await host.swapHead(key, expected, text)) throw new Error('Business boot record changed during CAS');
    expected = text;
  }

  return { installed, verify, good, blocked, pending, damaged, save };
}
