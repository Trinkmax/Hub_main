/**
 * Agregar comanderas: busca en la red todo lo que atiende en el puerto de las térmicas, imprime un número
 * en cada una para saber cuál es cuál, y se elige qué imprime cada una. Como el programa de antes, pero
 * mirando y tocando.
 */
import { Hash, Plus, RefreshCw, Search } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FoundPrinter, ScanProgress, UiState } from '../../shared/api'
import { addressOf, hub, plural, stationsLabel } from '../hub'
import { Button, Field, Segmented, Sheet, StationChip, Switch, useToast } from './kit'

type Draft = {
  stations: string[]
  name: string
  nameTouched: boolean
  split: boolean
  paper: 80 | 58
}

const blank: Draft = { stations: [], name: '', nameTouched: false, split: true, paper: 80 }

function keyOf(item: { host: string; port: number }) {
  return `${item.host}:${item.port}`
}

function parseAddress(value: string): { host: string; port: number } | null {
  const match = /^\s*(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?\s*$/.exec(value)
  if (!match?.[1]) return null
  if (match[1].split('.').some((part) => Number(part) > 255)) return null
  const port = match[2] ? Number(match[2]) : 9100
  return port >= 1 && port <= 65535 ? { host: match[1], port } : null
}

export function AddSheet({
  open,
  state,
  onClose,
  onTested,
}: {
  open: boolean
  state: UiState
  onClose: () => void
  onTested: () => void
}) {
  const toast = useToast()
  const [phase, setPhase] = useState<'scanning' | 'done'>('scanning')
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [networks, setNetworks] = useState<string[]>([])
  const [found, setFound] = useState<FoundPrinter[]>([])
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [identifying, setIdentifying] = useState<string | null>(null)
  const [manual, setManual] = useState('')
  const [manualError, setManualError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const run = useRef(0)

  const scan = useCallback(async () => {
    const id = ++run.current
    setPhase('scanning')
    setProgress(null)
    const result = await hub.scan()
    if (id !== run.current) return
    setPhase('done')
    if (!result.ok) {
      toast.bad(result.message)
      return
    }
    setNetworks(result.data.networks)
    setFound((before) => {
      const manualOnes = before.filter(
        (item) => !result.data.found.some((fresh) => keyOf(fresh) === keyOf(item)),
      )
      return [...result.data.found, ...manualOnes]
    })
  }, [toast])

  useEffect(() => {
    if (!open) return
    setDrafts({})
    setFound([])
    setManual('')
    setManualError(null)
    void scan()
    const stop = hub.onScanProgress((next) => setProgress(next))
    return () => {
      run.current++
      stop()
    }
  }, [open, scan])

  const fresh = useMemo(() => found.filter((item) => !item.knownId), [found])
  const known = useMemo(() => found.filter((item) => item.knownId), [found])
  const chosen = Object.entries(drafts).filter(([, draft]) => draft.stations.length > 0)

  const draftOf = (key: string) => drafts[key] ?? blank
  const change = (key: string, patch: Partial<Draft>) =>
    setDrafts((current) => {
      const next = { ...(current[key] ?? blank), ...patch }
      if (patch.stations && !next.nameTouched)
        next.name = stationsLabel(state.stations, next.stations)
      return { ...current, [key]: next }
    })
  const toggleStation = (key: string, id: string) => {
    const draft = draftOf(key)
    const stations = draft.stations.includes(id)
      ? draft.stations.filter((value) => value !== id)
      : [...draft.stations, id]
    change(key, { stations })
  }

  const identify = async (item: FoundPrinter, number: number) => {
    setIdentifying(keyOf(item))
    const result = await hub.identify({ host: item.host, port: item.port, number })
    setIdentifying(null)
    if (result.ok) toast.ok(`Salió «Impresora ${number}» en ${addressOf(item.host, item.port)}.`)
    else toast.bad(result.message)
  }

  const addManual = async (event: FormEvent) => {
    event.preventDefault()
    const address = parseAddress(manual)
    if (!address) {
      setManualError('Escribila como 192.168.0.50')
      return
    }
    if (found.some((item) => keyOf(item) === keyOf(address))) {
      setManualError('Esa ya está en la lista.')
      return
    }
    setChecking(true)
    const result = await hub.checkHost(address)
    setChecking(false)
    if (!result.ok) {
      setManualError(result.message)
      return
    }
    setManualError(null)
    setManual('')
    const knownId =
      state.printers.find(
        (printer) => printer.host === address.host && printer.port === address.port,
      )?.id ?? null
    setFound((list) => [...list, { ...address, knownId }])
  }

  const save = async () => {
    setSaving(true)
    const ids: string[] = []
    for (const [key, draft] of chosen) {
      const item = found.find((entry) => keyOf(entry) === key)
      if (!item) continue
      const result = await hub.savePrinter({
        name: draft.name.trim(),
        host: item.host,
        port: item.port,
        stations: draft.stations,
        split: draft.split,
        copies: 1,
        paper: draft.paper,
      })
      if (result.ok) ids.push(result.data.id)
      else toast.bad(`${addressOf(item.host, item.port)}: ${result.message}`)
    }
    setSaving(false)
    if (ids.length === 0) return
    onClose()
    toast.ok(
      `${ids.length === 1 ? 'Agregué la comandera' : `Agregué ${ids.length} comanderas`}. Va una prueba en ${ids.length === 1 ? 'ella' : 'cada una'}.`,
    )
    const results = await Promise.all(ids.map((id) => hub.testPrinter({ id })))
    const failed = results.filter((result) => !result.ok)
    if (failed.length > 0)
      toast.bad(failed[0]?.ok === false ? failed[0].message : 'No salió la prueba.')
    else onTested()
  }

  const percent = progress ? Math.round((progress.done / Math.max(1, progress.total)) * 100) : 0
  const numbered = found

  return (
    <Sheet
      open={open}
      onClose={onClose}
      width={580}
      title="Agregar comanderas"
      subtitle="Busco en la red de esta compu todo lo que imprime por WiFi o por cable."
      footer={
        <>
          <Button
            variant="ghost"
            icon={<RefreshCw aria-hidden />}
            onClick={() => void scan()}
            disabled={phase === 'scanning'}
          >
            Volver a buscar
          </Button>
          <span className="sheet-foot-fill" />
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="primary"
            disabled={chosen.length === 0}
            busy={saving}
            onClick={() => void save()}
          >
            {chosen.length > 1 ? `Guardar ${chosen.length} comanderas` : 'Guardar'}
          </Button>
        </>
      }
    >
      {phase === 'scanning' ? (
        <div className="scan">
          <div className="radar" aria-hidden>
            <span />
            <span />
            <span />
            <Search />
          </div>
          <p className="scan-title">Buscando comanderas…</p>
          <div
            className="progress"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: `${percent}%` }} />
          </div>
          <p className="muted">
            {progress && progress.found.length > 0
              ? `Ya encontré ${plural(progress.found.length, 'impresora', 'impresoras')}.`
              : 'Tarda unos segundos.'}
          </p>
        </div>
      ) : (
        <>
          <p className="scan-summary">
            {fresh.length > 0
              ? `Encontré ${plural(fresh.length, 'impresora nueva', 'impresoras nuevas')}${networks.length ? ` en ${networks.join(', ')}` : ''}. Tocá «Imprimir su número» para saber cuál es cuál y elegí qué imprime cada una.`
              : found.length > 0
                ? 'No hay impresoras nuevas: las que encontré ya están agregadas.'
                : 'No encontré ninguna impresora en la red de esta compu.'}
          </p>
          {fresh.length === 0 && found.length === 0 ? (
            <ul className="tips">
              <li>
                Que esté prendida y conectada al mismo WiFi (o al mismo router) que esta compu.
              </li>
              <li>
                Su dirección sale en la hoja de autoprueba: con la impresora apagada, mantené
                apretado FEED y prendela. Escribila abajo.
              </li>
            </ul>
          ) : null}
          <div className="found-list">
            {fresh.map((item) => {
              const key = keyOf(item)
              const number = numbered.indexOf(item) + 1
              const draft = draftOf(key)
              const on = draft.stations.length > 0
              return (
                <div key={key} className={['found', on ? 'is-on' : ''].join(' ')}>
                  <div className="found-head">
                    <span className="found-n" title={`Impresora ${number}`}>
                      {number}
                    </span>
                    <span className="found-address mono">{addressOf(item.host, item.port)}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Hash aria-hidden />}
                      busy={identifying === key}
                      onClick={() => void identify(item, number)}
                    >
                      Imprimir su número
                    </Button>
                  </div>
                  <p className="found-q">¿Qué imprime?</p>
                  <div className="chips">
                    {state.stations.map((station) => (
                      <StationChip
                        key={station.id}
                        station={station}
                        on={draft.stations.includes(station.id)}
                        onToggle={() => toggleStation(key, station.id)}
                      />
                    ))}
                  </div>
                  {on ? (
                    <div className="found-opts">
                      <Field label="Nombre">
                        {(id) => (
                          <input
                            id={id}
                            className="input"
                            value={draft.name}
                            maxLength={60}
                            onChange={(event) =>
                              change(key, { name: event.target.value, nameTouched: true })
                            }
                          />
                        )}
                      </Field>
                      {draft.stations.length > 1 ? (
                        <Switch
                          checked={draft.split}
                          onChange={(split) => change(key, { split })}
                          label="Un tique por estación"
                          hint="Para cortarlo y darle a cada sector el suyo."
                        />
                      ) : null}
                      <div className="opt-row">
                        <span className="opt-label">Rollo</span>
                        <Segmented
                          label="Ancho del rollo"
                          value={draft.paper}
                          onChange={(paper) => change(key, { paper })}
                          options={[
                            { value: 80, label: '80 mm' },
                            { value: 58, label: '58 mm' },
                          ]}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              )
            })}
            {known.map((item) => {
              const printer = state.printers.find((entry) => entry.id === item.knownId)
              return (
                <div key={keyOf(item)} className="found is-known">
                  <div className="found-head">
                    <span className="found-n is-known">{numbered.indexOf(item) + 1}</span>
                    <span className="found-address mono">{addressOf(item.host, item.port)}</span>
                    <span className="found-known">Ya está: {printer?.name ?? 'agregada'}</span>
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}
      <form className="manual" onSubmit={(event) => void addManual(event)}>
        <Field
          label="¿No aparece? Escribí su dirección"
          error={manualError}
          hint="Sale en la hoja de autoprueba de la impresora (por ejemplo, 192.168.0.50)."
        >
          {(id) => (
            <div className="manual-row">
              <input
                id={id}
                className="input mono"
                inputMode="decimal"
                placeholder="192.168.0.50"
                value={manual}
                onChange={(event) => {
                  setManual(event.target.value)
                  setManualError(null)
                }}
              />
              <Button type="submit" busy={checking} icon={<Plus aria-hidden />}>
                Agregar
              </Button>
            </div>
          )}
        </Field>
      </form>
    </Sheet>
  )
}
