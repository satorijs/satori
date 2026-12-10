import { MessageEncoder } from '@satorijs/core'
import { Element } from '@satorijs/element'
import {} from '@cordisjs/plugin-http'
import { MatrixBot } from './bot'
import { downloadFile } from './utils'

export class MatrixMessageEncoder extends MessageEncoder<MatrixBot> {
  private buffer: string = ''
  private replyId?: string

  async sendMedia(url: string, mediaType: 'file' | 'image' | 'video' | 'audio') {
    try {
      const session = this.bot.session(this.session)
      const { data, filename, type } = await downloadFile(this.bot.ctx.http, url)
      const id = await this.bot.internal.sendMediaMessage(
        this.channelId, mediaType, Buffer.from(data), this.replyId, type, filename,
      )
      session.messageId = id
      this.results.push(session.event.message)
      this.replyId = undefined
    } catch (e) {
      this.errors.push(e)
    }
  }

  async flush() {
    if (!this.buffer) return
    try {
      const session = this.bot.session(this.session)
      const id = await this.bot.internal.sendTextMessage(
        this.channelId, this.buffer, this.replyId,
      )
      session.messageId = id
      this.results.push(session.event.message)
      this.buffer = ''
      this.replyId = undefined
    } catch (e) {
      this.errors.push(e)
    }
  }

  async visit(element: Element) {
    const { type, attrs, children } = element
    if (type === 'text') {
      this.buffer += attrs.content.replace(/[\\*_`~|]/g, '\\$&')
    } else if (type === 'b' || type === 'strong') {
      this.buffer += '**'
      await this.render(children)
      this.buffer += '**'
    } else if (type === 'i' || type === 'em') {
      this.buffer += '*'
      await this.render(children)
      this.buffer += '*'
    } else if (type === 'u' || type === 'ins') {
      this.buffer += '__'
      await this.render(children)
      this.buffer += '__'
    } else if (type === 's' || type === 'del') {
      this.buffer += '~~'
      await this.render(children)
      this.buffer += '~~'
    } else if (type === 'code') {
      this.buffer += '`'
      await this.render(children)
      this.buffer += '`'
    } else if (type === 'a') {
      this.buffer += '['
      await this.render(children)
      this.buffer += `](${attrs.href})`
    } else if (type === 'br') {
      this.buffer += '\n'
    } else if (type === 'p') {
      if (!this.buffer.endsWith('\n')) this.buffer += '\n'
      await this.render(children)
      if (!this.buffer.endsWith('\n')) this.buffer += '\n'
    } else if (type === 'at') {
      if (attrs.id) {
        this.buffer += ` @${attrs.id} `
      } else if (attrs.type === 'all') {
        this.buffer += ` @room `
      }
    } else if (type === 'sharp' && attrs.id) {
      this.buffer += ` #${attrs.id} `
    } else if ((type === 'image' || type === 'img' || type === 'video' || type === 'record' || type === 'file') && (attrs.src || attrs.url)) {
      await this.flush()
      const matrixType = type === 'record' ? 'audio' : type === 'img' ? 'image' : type
      await this.sendMedia(attrs.src || attrs.url, matrixType)
    } else if (type === 'quote') {
      this.replyId = attrs.id
    } else if (type === 'message') {
      await this.flush()
      await this.render(children, true)
    } else {
      await this.render(children)
    }
  }
}
