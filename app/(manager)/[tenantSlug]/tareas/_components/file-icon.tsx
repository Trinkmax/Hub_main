import {
  Code,
  File,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Link2,
  type LucideIcon,
  Presentation,
} from 'lucide-react'
import type { TaskFileKind } from '@/lib/marketing/files'

const ICONS: Record<TaskFileKind, LucideIcon> = {
  image: ImageIcon,
  video: Film,
  pdf: FileText,
  word: FileText,
  html: Code,
  sheet: FileSpreadsheet,
  slides: Presentation,
  zip: FileArchive,
  other: File,
  link: Link2,
}

export function FileIcon({ kind }: { kind: TaskFileKind }) {
  const Icon = ICONS[kind]
  return <Icon aria-hidden />
}
