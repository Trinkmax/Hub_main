import type { TutorialSection } from './sections'

/**
 * Los tutoriales (docs/features/tutoriales.md): los videos de cómo se usa el sistema, cada uno los de su rol. Tablas
 * `tutorials` y `tutorial_views`, migración `tutoriales`.
 */

export type Tutorial = {
  id: string
  title: string
  description: string | null
  /** El id en YouTube. */
  videoId: string
  /** Un Short: se muestra parado. */
  vertical: boolean
  section: TutorialSection
  /** Para todo el equipo. Si no, para los roles de `roleIds`; sin ninguno, es de los dueños. */
  forEveryone: boolean
  /** `tenant_roles` que existen. Uno que se borró no cuenta. */
  roleIds: string[]
  position: number
  /** Apagado lo ven solo los dueños. */
  published: boolean
  createdAt: string
}

/** Lo que alguien hizo con un video. */
export type TutorialSeen = {
  /** Cuándo lo abrió la última vez. */
  openedAt: string
  /** Cuándo llegó al final o tocó «Ya lo vi». `null`: lo abrió y no lo terminó. */
  finishedAt: string | null
}

export type TutorialView = TutorialSeen & { tutorialId: string; userId: string }

/** Un rol del bar, para decir para quiénes es un video. */
export type TutorialRole = { id: string; name: string; color: string }

/** Alguien del equipo, para ver quién lo vio y quién falta. */
export type TutorialPerson = {
  userId: string
  name: string
  owner: boolean
  roleIds: string[]
}

/** Lo que solo usa un dueño: a quién se le puede dar cada video, y quién los vio. */
export type TutorialsManage = {
  roles: TutorialRole[]
  people: TutorialPerson[]
  views: TutorialView[]
  /** `false`: el equipo o sus vistas no se pudieron leer. No se dice «nadie lo vio» si no se sabe. */
  viewsOk: boolean
}

export type TutorialsData = {
  /** Los que ve quien mira, en el orden de la pantalla. Un dueño ve todos. */
  tutorials: Tutorial[]
  /** Lo suyo: qué abrió y qué terminó, por id del tutorial. */
  seen: Record<string, TutorialSeen>
  /** Quien mira es dueño: los suyos son los de todos y los de dueños, aunque vea también los demás. */
  owner: boolean
  /** Solo para un dueño, en el panel. */
  manage: TutorialsManage | null
}
