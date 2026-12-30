'use client'

import { Camera, Check, Copy } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { WITH_PHOTO } from '@/lib/mcp/examples'

/** Preguntas para arrancar, como globos del chat: un toque las copia y se pegan en Claude. */
export function ExampleQuestions({ questions }: { questions: readonly string[] }) {
  const [copied, setCopied] = useState<string | null>(null)

  const copy = async (question: string) => {
    try {
      await navigator.clipboard.writeText(question)
      setCopied(question)
      toast('Copiada: pegala en Claude.')
    } catch {
      toast.error('No se pudo copiar. Escribila en Claude tal cual.')
    }
  }

  return (
    <ul className="flex flex-col items-start gap-2">
      {questions.map((question) => {
        const Icon = copied === question ? Check : question === WITH_PHOTO ? Camera : Copy
        return (
          <li key={question}>
            <button
              type="button"
              onClick={() => copy(question)}
              className="group flex min-h-11 items-center gap-3 rounded-[1.25rem] rounded-bl-md border border-border/70 bg-card px-4 py-2 text-left text-sm leading-snug outline-none transition-[background-color,scale] duration-150 hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.98]"
            >
              <span className="text-pretty">
                {question}
                {question === WITH_PHOTO ? (
                  <span className="text-muted-foreground"> (con la foto)</span>
                ) : null}
              </span>
              <Icon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground"
              />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
