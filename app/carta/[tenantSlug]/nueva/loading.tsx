import '../carta.css'

/**
 * Lo primero que se ve mientras llega la carta: el papel crema con la forma del inicio (la marca, el
 * saludo, el buscador y el mosaico de rubros). Sin esto se veía el «Cargando…» genérico de la plataforma,
 * y con el teléfono en modo oscuro, sobre negro: un parpadeo antes de la carta.
 */
export default function CartaLoading() {
  return (
    <div className="force-light">
      <div className="carta" aria-busy="true">
        <p className="sr-only" role="status">
          Cargando la carta…
        </p>
        <div aria-hidden className="mx-auto w-full max-w-6xl animate-pulse px-4 sm:px-6">
          <div className="flex items-center justify-between pt-[max(env(safe-area-inset-top),1rem)]">
            <div className="h-11 w-28 rounded-xl bg-(--carta-paper-2)" />
            <div className="h-11 w-28 rounded-full bg-(--carta-paper-2)" />
          </div>
          <div className="pt-8 lg:pt-14">
            <div className="h-9 w-3/5 max-w-sm rounded-xl bg-(--carta-paper-2) sm:h-12" />
            <div className="mt-2 h-9 w-4/5 max-w-md rounded-xl bg-(--carta-paper-2) sm:h-12" />
            <div className="mt-5 h-[3.25rem] w-full max-w-xl rounded-full bg-(--carta-paper-2)" />
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4 lg:mt-10">
            <div className="col-span-2 h-[11rem] rounded-[1.75rem] bg-(--carta-paper-2) md:h-[15rem]" />
            <div className="h-[12rem] rounded-[1.75rem] bg-(--carta-paper-2) md:h-[15rem]" />
            <div className="h-[12rem] rounded-[1.75rem] bg-(--carta-paper-2) md:h-[15rem]" />
            <div className="col-span-2 h-[11rem] rounded-[1.75rem] bg-(--carta-paper-2) md:h-[15rem]" />
          </div>
        </div>
      </div>
    </div>
  )
}
