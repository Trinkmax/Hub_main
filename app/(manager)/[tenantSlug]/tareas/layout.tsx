import type { ReactNode } from 'react'

/** Tareas es una entrada propia del menú: va de borde a borde, sin las pestañas de Marketing. */
export default function TareasLayout({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 flex-col">{children}</div>
}
