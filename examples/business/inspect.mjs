// 宿主集中读取本帧所需的内容，VM 只看可复制的配置和输入快照。
export async function readAsset(session, id) {
  const handle = await session.resolve(id);
  try { return await handle.readBytes(); }
  finally { await handle.release(); }
}

export async function firstFrame({ session, configs, vm }, crypto, render) {
  const { result, commands } = vm.frame({ orders: 3 });
  const picture = await readAsset(session, 'image/customer');
  const audio = await readAsset(session, 'audio/greeting');
  const file = await readAsset(session, 'level/custom');
  await render?.(commands, picture);
  return {
    sequence: session.manifest.sequence,
    result, commands: Array.from(commands),
    tuning: configs['config/tuning'],
    picture: await crypto.digest(picture),
    audio: await crypto.digest(audio),
    file: Array.from(file),
  };
}
