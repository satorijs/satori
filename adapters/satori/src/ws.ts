import { camelize, Context, remove, Service, Time, Universal, WsClientBase, WsClientConfig } from '@satorijs/core'
import type { HTTP } from '@cordisjs/plugin-http'
import {} from '@cordisjs/plugin-logger'
import { SatoriBot } from './bot'
import z from 'schemastery'

export class SatoriAdapter<B extends SatoriBot = SatoriBot> extends WsClientBase<B> {
  static schema = true as any
  static inject = ['http', 'logger', 'satori']

  public http: HTTP
  public bots: B[] = []

  private _status = Universal.Status.OFFLINE
  private sequence?: number
  private timeout?: NodeJS.Timeout

  private _metaDispose?: () => void

  constructor(public ctx: Context, public config: SatoriAdapter.Config) {
    super(ctx, null as any, config)
    this.http = ctx.http.extend({
      baseUrl: config.baseUrl,
      headers: {
        'Authorization': `Bearer ${config.token}`,
      },
    })
  }

  getActive() {
    return this._status !== Universal.Status.OFFLINE && this._status !== Universal.Status.DISCONNECT
  }

  setStatus(status: Universal.Status, error?: Error): void {
    this._status = status
    if (status === Universal.Status.ONLINE) return
    for (const bot of this.bots) {
      bot.status = status
      bot.error = error
    }
  }

  async prepare() {
    return this.http.ws('/v1/events')
  }

  private async removeBot(bot: B) {
    remove(this.bots, bot)
    await bot.dispose()
    await bot.ctx.fiber.dispose()
  }

  getBot(login: Universal.Login, action?: 'created' | 'updated' | 'removed') {
    // FIXME Do not dispatch event from outside adapters.
    const bot = this.bots.find(bot => bot.config.sn === login.sn)
    if (action === 'removed') {
      if (bot) this.removeBot(bot)
      return
    }
    if (bot) {
      if (action === 'created') {
        this.ctx.logger.warn('bot already exists when login created, sn = %s, adapter = %s', login.sn, login.adapter)
      } else if (action === 'updated') {
        bot.update(login)
      }
      return bot
    } else if (!action) {
      this.ctx.logger.warn('bot not found when non-login event received, sn = %s, adapter = %s', action, login.sn, login.adapter)
      return
    }

    // Register synchronously: the next frame may already refer to this login.
    const fiber = this.ctx.inject(['satori', 'logger'], ctx => () => {
      if (remove(this.bots, created) && ctx.get('satori')) return created.dispose()
    })
    const created = new SatoriBot(fiber.ctx, login) as B
    created.adapter = this
    this.bots.push(created)
  }

  accept(socket: WebSocket) {
    socket.send(JSON.stringify({
      op: Universal.Opcode.IDENTIFY,
      body: {
        token: this.config.token,
        sn: this.sequence,
      },
    }))

    clearInterval(this.timeout)
    this.timeout = setInterval(() => {
      if (socket !== this.socket) return
      socket.send(JSON.stringify({
        op: Universal.Opcode.PING,
        body: {},
      }))
    }, Time.second * 10)

    socket.addEventListener('message', async ({ data }) => {
      let parsed: Universal.ServerPayload
      data = data.toString()
      try {
        parsed = Universal.transformKey(JSON.parse(data), camelize)
      } catch (error) {
        return this.ctx.logger.warn('cannot parse message', data)
      }

      if (parsed.op === Universal.Opcode.READY) {
        this.ctx.logger.debug('ready')
        // Login serial numbers are only meaningful within one connection.
        const logins = parsed.body.logins.slice()
        for (const bot of this.bots.slice()) {
          const index = logins.findIndex(login => login.user && login.platform === bot.platform && login.user.id === bot.selfId)
          if (index < 0) {
            this.removeBot(bot)
          } else {
            const [login] = logins.splice(index, 1)
            bot.config = login
            bot.update(login)
          }
        }
        for (const login of logins) {
          this.getBot(login, 'created')
        }
        this.setStatus(Universal.Status.ONLINE)
        this._metaDispose?.()
        this._metaDispose = this.ctx.satori.proxyUrls.add(...parsed.body.proxyUrls ?? [])
      }

      if (parsed.op === Universal.Opcode.META) {
        this._metaDispose?.()
        this._metaDispose = this.ctx.satori.proxyUrls.add(...parsed.body.proxyUrls ?? [])
      }

      if (parsed.op === Universal.Opcode.EVENT) {
        // Satori protocol ensures that login.user and login.platform are always present ?
        const { sn, type, login } = parsed.body
        this.sequence = sn
        // `login-*` events will be dispatched by the bot,
        // so there is no need to create sessions manually.
        const bot = this.getBot(login, type.startsWith('login-') ? type.slice(6) as any : undefined)
        if (!bot) return
        const session = bot.session(parsed.body)
        if (typeof parsed.body.message?.content === 'string') {
          session.content = parsed.body.message.content
        }
        if (parsed.body._type && parsed.body.type !== 'internal') {
          session.setInternal(parsed.body._type, parsed.body._data)
        }
        bot.dispatch(session)
        // temporary solution for `send` event
        if (type === 'message-created' && session.userId === login.user?.id) {
          session.app.emit(session, 'send', session)
        }
      }
    })

    socket.addEventListener('close', () => {
      clearInterval(this.timeout)
      this._metaDispose?.()
    })
  }

  async* [Service.init]() {
    yield async () => {
      this.setStatus(Universal.Status.DISCONNECT)
      await super.stop()
    }

    this.setStatus(Universal.Status.CONNECT)
    await super.start()
  }
}

export namespace SatoriAdapter {
  export interface Config extends WsClientConfig {
    baseUrl: string
    token?: string
  }

  export const Config: z<Config> = z.intersect([
    z.object({
      baseUrl: z.string().description('API 终结点。').required(),
      token: z.string().description('API 访问令牌。'),
    }),
    WsClientConfig,
  ] as const)
}
