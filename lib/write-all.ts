// lib/write-all.ts
//
// Un write puede terminar sin excepción y aun así escribir menos bytes de los
// solicitados. Toda escritura de evidencia debe comprobar el resultado.

export interface ByteWriter {
  write(buffer: Uint8Array): Promise<{ bytesWritten: number }>;
}

/** Escribe un buffer o falla si el filesystem informa una escritura corta. */
export async function writeAll(
  writer: ByteWriter,
  buffer: Uint8Array,
  description: string,
): Promise<void> {
  const { bytesWritten } = await writer.write(buffer);
  if (bytesWritten !== buffer.byteLength) {
    throw new Error(
      `${description} incompleta: ${bytesWritten} de ${buffer.byteLength} bytes`,
    );
  }
}
