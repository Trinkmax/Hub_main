// @vitest-environment node
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  hostOrder,
  networkError,
  parseHostInput,
  pauseAfter,
  probe,
  transmit,
} from '@/desktop/hub-impresoras/src/engine/network'

/**
 * La red del bar, con una impresora de mentira de verdad (un puerto en esta compu que guarda lo que llega).
 */

const servers: net.Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

function fakePrinter(): Promise<{ port: number; received: Buffer[] }> {
  const received: Buffer[] = []
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      const chunks: Buffer[] = []
      socket.on('data', (chunk) => chunks.push(chunk))
      socket.on('end', () => {
        received.push(Buffer.concat(chunks))
        socket.end()
      })
    })
    servers.push(server)
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: (server.address() as net.AddressInfo).port, received })
    })
  })
}

describe('mandarle un tique a la impresora', () => {
  it('le llegan los bytes enteros, en una conexión', async () => {
    const printer = await fakePrinter()
    const bytes = Uint8Array.from({ length: 5000 }, (_, index) => index % 251)
    await transmit('127.0.0.1', printer.port, bytes)
    await expect.poll(() => printer.received.length).toBe(1)
    expect(Buffer.compare(printer.received[0] as Buffer, Buffer.from(bytes))).toBe(0)
  })

  it('si no hay nadie, avisa (y no se queda esperando)', async () => {
    const printer = await fakePrinter()
    const port = printer.port
    for (const server of servers.splice(0)) server.close()
    await expect(transmit('127.0.0.1', port, Uint8Array.of(1, 2, 3))).rejects.toThrow()
    expect(await probe('127.0.0.1', port, 500)).toBe(false)
  })

  it('pregunta si contesta', async () => {
    const printer = await fakePrinter()
    expect(await probe('127.0.0.1', printer.port, 1000)).toBe(true)
  })
})

describe('detalles', () => {
  it('la pausa entre tiques crece con el tamaño y tiene tope', () => {
    expect(pauseAfter(undefined, 1024)).toBe(2700)
    expect(pauseAfter(undefined, 4000)).toBe(4800)
    expect(pauseAfter(undefined, 400_000)).toBe(8000)
    expect(pauseAfter(1500, 400_000)).toBe(1500)
  })

  it('la dirección escrita a mano', () => {
    expect(parseHostInput(' 192.168.0.50 ')).toEqual({ host: '192.168.0.50', port: 9100 })
    expect(parseHostInput('10.0.0.7:9101')).toEqual({ host: '10.0.0.7', port: 9101 })
    expect(parseHostInput('192.168.0.256')).toBeNull()
    expect(parseHostInput('impresora')).toBeNull()
    expect(parseHostInput('10.0.0.7:0')).toBeNull()
  })

  it('el orden de las direcciones es el de los números', () => {
    expect(['192.168.0.10', '192.168.0.9', '10.0.0.200'].sort(hostOrder)).toEqual([
      '10.0.0.200',
      '192.168.0.9',
      '192.168.0.10',
    ])
  })

  it('los errores de red, en castellano', () => {
    expect(networkError({ code: 'ECONNREFUSED' })).toBe('rechazó la conexión')
    expect(networkError({ code: 'EHOSTUNREACH' })).toBe('no se la encuentra en la red')
    expect(networkError(new Error('no contesta'))).toBe('no contesta')
  })
})
