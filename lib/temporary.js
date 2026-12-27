// Disk-backed storage for direct files, so large videos stay out of memory.
// Files are named after their download job and removed when its tab closes.
export async function removeTemporary(id) {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(id);
}

// Returns null where origin storage is unavailable, such as private windows.
export async function openTemporary(id) {
  try {
    const root = await navigator.storage.getDirectory();
    // Hold a lock for this tab's lifetime, then clear files left by dead tabs.
    await new Promise((resolve, reject) => {
      navigator.locks.request(id, { ifAvailable: true }, () => {
        resolve();
        return new Promise(() => {});
      }).catch(reject);
    });
    const held = new Set((await navigator.locks.query()).held.map(lock => lock.name));
    for await (const name of root.keys()) {
      if (name.startsWith('downloader-') && !held.has(name)) await root.removeEntry(name).catch(() => {});
    }
    const handle = await root.getFileHandle(id, { create: true });
    return { handle, writer: await handle.createWritable() };
  } catch { return null; }
}
