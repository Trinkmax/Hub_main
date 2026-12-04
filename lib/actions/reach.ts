/**
 * Sin señal, una Server Action no contesta que falló: tira. Adentro de una transición eso voltea la pantalla entera («No pudimos cargar
 * esta sección») y se pierde lo que estaba escrito. Con esto contesta como cualquier otro error, y quien la llama no tiene que hacer
 * nada distinto.
 *
 *     const result = await reach(saveMetaPixel(slug, values))
 *
 * Lo propio de Next (un `redirect()` de la action) viaja como un error con `digest`: ese sigue su camino.
 */
export const NO_SIGNAL = 'No se guardó. Revisá la conexión y probá de nuevo.'

export async function reach<T>(
  action: Promise<T>,
  message: string = NO_SIGNAL,
): Promise<T | { ok: false; message: string; field?: undefined }> {
  try {
    return await action
  } catch (error) {
    const digest = (error as { digest?: unknown } | null)?.digest
    if (typeof digest === 'string' && digest.startsWith('NEXT_')) throw error
    return { ok: false, message }
  }
}
