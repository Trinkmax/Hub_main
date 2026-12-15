import { SheetSkeleton } from '../gastos-fijos/_components/sheet-skeleton'

/** Horas extra mientras carga: los meses, el totalizador y la planilla con su forma. */
export default function HorasExtraLoading() {
  return <SheetSkeleton label="Cargando las horas extra…" rows={5} />
}
