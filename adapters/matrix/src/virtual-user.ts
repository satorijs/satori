import { createHash } from 'node:crypto'
import type { MatrixBot } from './bot'
import { Internal } from './types'
import { downloadFile } from './utils'

export interface VirtualAuthor {
  platform: string
  selfId: string
  userId: string
  name?: string
  avatar?: string
}

export const virtualUser = Symbol('matrix.virtualUser')

interface UserState {
  internal?: Internal
  rooms: Set<string>
  name?: string
  avatarUrl?: string
  avatarDigest?: string
  refreshAvatarAt?: number
  pending?: Promise<Internal>
}

function errorCode(error: unknown) {
  const failure = error as { response?: { data?: { errcode?: string } }; data?: { errcode?: string } } | undefined
  return failure?.response?.data?.errcode ?? failure?.data?.errcode
}

const avatarInterval = 24 * 60 * 60 * 1000
const avatarRetry = 5 * 60 * 1000
const maxCachedUsers = 1024

export class VirtualUsers {
  private users = new Map<string, UserState>()

  constructor(private bot: MatrixBot) {}

  private get prefix() {
    const prefix = this.bot.config.virtualUserPrefix
    if (prefix && /^[a-z0-9_-]+$/.test(prefix)) return prefix
  }

  owns(userId: string) {
    if (!this.prefix || !userId || userId === this.bot.userId) return false
    const end = ':' + this.bot.config.host
    const start = '@' + this.prefix
    return userId.startsWith(start) && userId.endsWith(end)
      && /^[a-f0-9]{32}$/.test(userId.slice(start.length, -end.length))
  }

  async prepare(roomId: string, author: VirtualAuthor) {
    if (!this.prefix || !author.platform || !author.selfId || !author.userId) return
    const key = JSON.stringify([author.platform, author.selfId, author.userId])
    const localpart = this.prefix + createHash('sha256').update(key).digest('hex').slice(0, 32)
    const userId = `@${localpart}:${this.bot.config.host}`
    if (userId === this.bot.userId) return
    const state: UserState = this.users.get(userId) ?? { rooms: new Set() }
    this.users.delete(userId)
    this.users.set(userId, state)

    const task = (state.pending ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (!state.internal) {
        try {
          await this.bot.internal.register(localpart, this.bot.config.asToken, true)
        } catch (error) {
          if (errorCode(error) !== 'M_USER_IN_USE') throw error
        }
        const http = this.bot.ctx.http.extend({
          ...this.bot.config,
          baseUrl: this.bot.endpoint,
          headers: { Authorization: `Bearer ${this.bot.config.asToken}` },
        })
        const internal = new Internal(this.bot, { id: userId, http })
        state.name = (await internal.getProfile(userId)).displayname
        state.rooms = new Set(await internal.getJoinedRooms())
        state.internal = internal
      }
      const internal = state.internal
      if (author.name && state.name !== author.name) {
        await internal.setDisplayName(userId, author.name)
        state.name = author.name
      }
      await this.updateAvatar(userId, state, author.avatar)
      if (!state.rooms.has(roomId)) {
        try {
          await internal.joinRoom(roomId)
        } catch (error) {
          if (errorCode(error) !== 'M_FORBIDDEN') throw error
          await this.bot.internal.invite(roomId, userId)
          await internal.joinRoom(roomId)
        }
        state.rooms.add(roomId)
      }
      return internal
    })
    state.pending = task
    try {
      return await task
    } finally {
      if (state.pending === task) state.pending = undefined
      if (this.users.size > maxCachedUsers) {
        const oldest = Array.from(this.users).find(([, user]) => !user.pending)
        if (oldest) this.users.delete(oldest[0])
      }
    }
  }

  forgetRoom(internal: Internal, roomId: string) {
    for (const user of this.users.values()) {
      if (user.internal === internal) user.rooms.delete(roomId)
    }
  }

  private async updateAvatar(userId: string, state: UserState, url?: string) {
    if (!url || !/^https?:\/\//i.test(url)) return
    if (state.avatarUrl === url && state.refreshAvatarAt > Date.now()) return
    state.avatarUrl = url
    try {
      const { data, type } = await downloadFile(this.bot.ctx.http, url)
      if (!type.startsWith('image/') || data.byteLength > 5 * 1024 * 1024) throw new Error('Invalid virtual Matrix avatar')
      const buffer = Buffer.from(data)
      const digest = createHash('sha256').update(buffer).digest('hex')
      if (state.avatarDigest !== digest) {
        await state.internal.setAvatar(userId, buffer, type)
        state.avatarDigest = digest
      }
      state.refreshAvatarAt = Date.now() + avatarInterval
    } catch {
      state.refreshAvatarAt = Date.now() + avatarRetry
      this.bot.ctx.logger.warn('Could not update the Matrix virtual user avatar')
    }
  }
}
