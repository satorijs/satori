import HTTP from '@cordisjs/plugin-http'
import Logger from '@cordisjs/plugin-logger'
import Satori, { Context, Universal } from '@satorijs/core'
import { deepStrictEqual } from 'node:assert/strict'
import { test } from 'node:test'
import { SatoriAdapter } from '../src/index.ts'

test('dispatches login-updated once for both status and profile changes', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Logger)
  await ctx.plugin(HTTP)
  await ctx.plugin(Satori)
  const adapter = new SatoriAdapter(ctx, {
    baseUrl: 'http://localhost', retryInterval: 0, retryLazy: 0, retryTimes: 0,
  })
  const socket = new EventTarget() as WebSocket
  socket.send = () => {}
  adapter.accept(socket)
  t.after(() => { socket.dispatchEvent(new Event('close')) })

  const login = {
    sn: 1, adapter: 'test', platform: 'test', user: { id: 'a' }, status: Universal.Status.ONLINE, features: [],
  }
  adapter.getBot(login, 'created')
  const updates: [number, string?][] = []
  ctx.on('login-updated', ({ bot }) => { updates.push([bot.status, bot.user?.name]) })
  for (const patch of [{ status: Universal.Status.OFFLINE }, {}, { user: { id: 'a', name: 'Alice' } }]) {
    const body = { type: 'login-updated', login: { ...login, ...patch } }
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ op: Universal.Opcode.EVENT, body }) }))
  }
  deepStrictEqual(updates, [
    [Universal.Status.OFFLINE, undefined],
    [Universal.Status.ONLINE, undefined],
    [Universal.Status.ONLINE, 'Alice'],
  ])
})
