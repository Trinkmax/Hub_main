import { Check, Play } from 'lucide-react'
import { thumbnailUrl } from '@/lib/tutorials/youtube'
import { cn } from '@/lib/utils'

/**
 * La miniatura de un tutorial con su marca: el triángulo si falta verlo, el tilde si ya se vio (o «Viendo», si es el que está
 * abierto). Es una imagen: lo que se lee va en texto al lado.
 */
export function TutorialThumb({
  videoId,
  state,
  size = 'md',
  className,
}: {
  videoId: string
  /** `plain`: sin marca (donde se administran, la marca de visto no dice nada). */
  state: 'pending' | 'seen' | 'playing' | 'plain'
  size?: 'sm' | 'md' | 'lg'
  className?: string
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'relative block aspect-video shrink-0 overflow-hidden rounded-lg border border-border/60 bg-muted',
        className,
      )}
    >
      {/* biome-ignore lint/performance/noImgElement: miniatura de YouTube (i.ytimg.com), fuera del cargador de Supabase */}
      <img
        src={thumbnailUrl(videoId)}
        alt=""
        loading="lazy"
        decoding="async"
        // La de 480 × 360 trae el cuadro con dos franjas negras: recortada al centro queda el 16:9 justo.
        className={cn(
          'absolute inset-0 size-full object-cover transition-opacity duration-(--duration-base)',
          state === 'seen' && 'opacity-55',
        )}
      />
      {state === 'pending' ? (
        <span className="absolute inset-0 grid place-items-center">
          <span
            className={cn(
              'grid place-items-center rounded-full bg-black/60 text-white transition-transform duration-(--duration-base) ease-(--ease-out) group-hover:scale-110 motion-reduce:transition-none',
              size === 'lg' ? 'size-14' : size === 'md' ? 'size-10' : 'size-7',
            )}
          >
            <Play
              className={cn(
                'ml-0.5 fill-current',
                size === 'lg' ? 'size-6' : size === 'md' ? 'size-4' : 'size-3',
              )}
            />
          </span>
        </span>
      ) : null}
      {state === 'seen' ? (
        <span
          className={cn(
            'absolute right-1.5 bottom-1.5 grid place-items-center rounded-full bg-success text-success-foreground shadow-sm',
            size === 'sm' ? 'size-5' : 'size-6',
          )}
        >
          <Check className={size === 'sm' ? 'size-3' : 'size-3.5'} strokeWidth={3} />
        </span>
      ) : null}
      {state === 'playing' ? (
        <span className="absolute inset-x-0 bottom-0 bg-primary py-0.5 text-center text-[10px] font-semibold text-primary-foreground">
          Viendo
        </span>
      ) : null}
    </span>
  )
}
