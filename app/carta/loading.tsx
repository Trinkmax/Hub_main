import './[tenantSlug]/carta.css'

/**
 * Lo primero que se ve al escanear el QR, mientras llega la carta: el papel crema con la marca y el saludo
 * en su lugar (los mismos en el selector de sucursal y en el inicio). Sin esto se veía el «Cargando…»
 * genérico de la plataforma y, con el teléfono en modo oscuro, sobre negro.
 *
 * Va acá y no en `[tenantSlug]/`: así, al elegir la sucursal, el selector se queda a la vista con su
 * «Abriendo la carta…» en lugar de apagarse y volver a empezar.
 */
export default function CartaLoading() {
  return (
    <div className="force-light">
      <div className="carta" aria-busy="true">
        <p className="sr-only" role="status">
          Cargando la carta…
        </p>
        <div
          aria-hidden
          className="mx-auto w-full max-w-lg animate-pulse px-4 pt-[max(env(safe-area-inset-top),1rem)] sm:px-6 lg:max-w-6xl"
        >
          <div className="h-11 w-28 rounded-xl bg-(--carta-paper-2)" />
          <div className="mt-9 h-9 w-3/5 max-w-sm rounded-xl bg-(--carta-paper-2) sm:h-12" />
          <div className="mt-2 h-9 w-4/5 max-w-md rounded-xl bg-(--carta-paper-2) sm:h-12" />
        </div>
      </div>
    </div>
  )
}
