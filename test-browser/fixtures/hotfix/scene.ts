import type { HotfixSession } from '@lumiogames/update-kit/hotfix';

export async function readText(session: HotfixSession, id: string): Promise<string> {
  const handle = await session.resolve(id);
  try {
    return new TextDecoder().decode(await handle.readBytes());
  } finally {
    await handle.release();
  }
}
