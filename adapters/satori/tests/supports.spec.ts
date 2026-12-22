import Satori, { Context, Universal } from '@satorijs/core'
import { strictEqual } from 'node:assert/strict'
import { test } from 'node:test'
import { SatoriBot } from '../src/index.ts'

test('supports follows the features advertised by the remote login', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(Satori)
  const login = { sn: 1, adapter: 'test', platform: 'test', user: { id: 'a' }, status: Universal.Status.ONLINE }
  const bot = new SatoriBot(ctx, { ...login, features: ['message.get'] })
  strictEqual(await bot.supports('message.get'), true)
  strictEqual(await bot.supports('message.list'), false)

  bot.update({ ...login, features: [] })
  strictEqual(await bot.supports('message.get'), false)

  const legacy = new SatoriBot(ctx, { ...login, sn: 2, user: { id: 'b' } } as Universal.Login)
  strictEqual(await legacy.supports('message.get'), true)
  strictEqual(await legacy.supports('unknown'), false)
})
