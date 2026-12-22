import HTTP from '@cordisjs/plugin-http'
import Logger from '@cordisjs/plugin-logger'
import Satori, { Context, Universal } from '@satorijs/core'
import { deepStrictEqual, strictEqual } from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { SatoriAdapter } from '../src/index.ts'

test('READY replaces the logins of the previous connection', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Logger)
  await ctx.plugin(HTTP)
  await ctx.plugin(Satori)
  const adapter = new SatoriAdapter(ctx, {
    baseUrl: 'http://localhost', retryInterval: 0, retryLazy: 0, retryTimes: 0,
  })
  const login = (sn: number, id: string, status = Universal.Status.ONLINE) => ({
    sn, user: { id }, platform: 'test', adapter: 'test', status, features: [],
  })
  function connect(logins: Universal.Login[]) {
    const socket = new EventTarget() as WebSocket
    socket.send = () => {}
    adapter.accept(socket)
    t.after(() => { socket.dispatchEvent(new Event('close')) })
    const send = (op: number, body: object) => socket.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ op, body }),
    }))
    send(Universal.Opcode.READY, { logins })
    return send
  }

  const first = connect([login(1, 'a'), login(2, 'b')])
  deepStrictEqual(ctx.bots.map(bot => bot.selfId), ['a', 'b'])
  const [a] = adapter.bots
  first(Universal.Opcode.EVENT, { type: 'login-updated', login: login(1, 'a') })
  strictEqual(adapter.bots[0].adapter, adapter)
  const send = connect([login(2, 'a'), login(1, 'c', Universal.Status.OFFLINE)])
  strictEqual(adapter.getBot(login(2, 'a')), a)
  await setImmediate()
  deepStrictEqual(ctx.bots.map(bot => [bot.selfId, bot.status]), [['a', Universal.Status.ONLINE], ['c', Universal.Status.OFFLINE]])
  deepStrictEqual(adapter.bots.map(bot => bot.config.sn), [2, 1])

  send(Universal.Opcode.EVENT, { type: 'login-removed', login: login(2, 'a') })
  await setImmediate()
  deepStrictEqual(ctx.bots.map(bot => bot.selfId), ['c'])
  deepStrictEqual(adapter.bots.map(bot => bot.config.sn), [1])
})
