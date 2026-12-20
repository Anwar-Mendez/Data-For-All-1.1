// lib/storage-durability.ts
//
// Primitivas para no confirmar datos personales ni folios antes de que el
// filesystem haya aplicado los permisos y sincronizado archivo y directorio.

import { open, type FileHandle } from "node:fs/promises";

type PrivateFileHandle = Pick<FileHandle, "chmod" | "stat">;
type SyncHandle = Pick<FileHandle, "sync" | "close">;
type PrivateSyncHandle = PrivateFileHandle & SyncHandle;
type OpenSyncHandle = (path: string) => Promise<SyncHandle>;
type OpenPrivateSyncHandle = (path: string) => Promise<PrivateSyncHandle>;

/** Exige modo 0600 y comprobación posterior; cualquier fallo se propaga. */
export async function enforcePrivateFile(handle: PrivateFileHandle): Promise<void> {
  await handle.chmod(0o600);
  // Node solo emula parte de los bits POSIX en Windows.
  if (process.platform === "win32") return;

  const { mode } = await handle.stat();
  if ((mode & 0o777) !== 0o600) {
    const actual = (mode & 0o777).toString(8).padStart(3, "0");
    throw new Error(`Permisos inseguros: se exigen 0600 y se obtuvo 0${actual}.`);
  }
}

const openDirectory: OpenSyncHandle = (directory) =>
  open(/*turbopackIgnore: true*/ directory, "r");

/** Sincroniza las entradas del directorio y siempre cierra el descriptor. */
export async function syncDirectory(
  directory: string,
  opener: OpenSyncHandle = openDirectory,
): Promise<void> {
  const handle = await opener(directory);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

const openPrivateFile: OpenPrivateSyncHandle = (file) =>
  open(/*turbopackIgnore: true*/ file, "r+");

/** Revalida permisos y sincroniza un archivo existente sin crearlo ni truncarlo. */
export async function syncPrivateFile(
  file: string,
  opener: OpenPrivateSyncHandle = openPrivateFile,
): Promise<void> {
  const handle = await opener(file);
  try {
    await enforcePrivateFile(handle);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
