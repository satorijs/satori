import { MessageEncoder, Universal } from '@satorijs/core'
import { Element, escape, text } from '@satorijs/element'
import {} from '@cordisjs/plugin-http'
import { MatrixBot } from './bot'
import { downloadFile } from './utils'

const formattingTags = new Map([
  ['b', 'strong'], ['strong', 'strong'],
  ['i', 'em'], ['em', 'em'],
  ['u', 'u'], ['ins', 'u'],
  ['s', 'del'], ['del', 'del'],
  ['code', 'code'],
])

export class MatrixMessageEncoder extends MessageEncoder<MatrixBot> {
  private buffer: string = ''
  private html = ''
  private hasFormatting = false
  private openTags: { open: string; close: string }[] = []
  private reply: Universal.Message = null

  private appendText(text: string) {
    if (!text) return
    if (!this.html && this.openTags.length) {
      this.html = this.openTags.map(tag => tag.open).join('')
      this.hasFormatting = true
    }
    this.buffer += text
    this.html += escape(text).replace(/\r?\n/g, '<br>')
  }

  private async renderFormatted(children: Element[], open: string, close: string) {
    if (this.html) {
      this.html += open
      this.hasFormatting = true
    }
    this.openTags.push({ open, close })
    await this.render(children)
    this.openTags.pop()
    if (this.html) this.html += close
  }

  async sendMedia(url: string, mediaType: 'file' | 'image' | 'video' | 'audio') {
    try {
      const session = this.bot.session(this.session)
      const { data, filename, type } = await downloadFile(this.bot.ctx.http, url)
      const id = await this.bot.internal.sendMediaMessage(
        this.channelId, mediaType, Buffer.from(data), this.reply?.id, type, filename,
      )
      session.messageId = id
      this.results.push(session.event.message)
      this.reply = null
    } catch (e) {
      this.errors.push(e)
    }
  }

  async flush() {
    if (!this.buffer) return
    try {
      const session = this.bot.session(this.session)
      const body = this.reply
        ? `> <${this.reply.user.id}> ${this.reply.content}\n\n${this.buffer}`
        : this.buffer
      // Media can flush a text chunk while its enclosing tags are still open.
      const formatted = this.hasFormatting
        ? this.html + this.openTags.map(tag => tag.close).reverse().join('')
        : undefined
      const id = await this.bot.internal.sendTextMessage(
        this.channelId, body, this.reply?.id, formatted,
      )
      session.messageId = id
      this.results.push(session.event.message)
      this.buffer = ''
      this.html = ''
      this.hasFormatting = false
      this.reply = null
    } catch (e) {
      this.errors.push(e)
    }
  }

  async visit(element: Element) {
    const { type, attrs, children } = element
    const tag = formattingTags.get(type)
    if (type === 'text') {
      this.appendText(attrs.content)
    } else if (tag) {
      await this.renderFormatted(children, `<${tag}>`, `</${tag}>`)
    } else if (type === 'a') {
      const { href } = attrs
      if (typeof href === 'string' && /^(https?|ftp|mailto|magnet|matrix):/i.test(href)) {
        const label = children.map(child => child.toString(true)).join('')
        await this.renderFormatted(children.length ? children : [text(href)], `<a href="${escape(href, true)}">`, '</a>')
        if (label && label !== href) this.buffer += ` (${href})`
      } else {
        await this.render(children)
      }
    } else if (type === 'br') {
      this.appendText('\n')
    } else if (type === 'p') {
      if (!this.buffer.endsWith('\n')) this.appendText('\n')
      await this.render(children)
      if (!this.buffer.endsWith('\n')) this.appendText('\n')
    } else if (type === 'at') {
      if (attrs.id) {
        this.appendText(` @${attrs.id} `)
      } else if (attrs.type === 'all') {
        this.appendText(' @room ')
      }
    } else if (type === 'sharp' && attrs.id) {
      this.appendText(` #${attrs.id} `)
    } else if ((type === 'image' || type === 'img' || type === 'video' || type === 'record' || type === 'file') && (attrs.src || attrs.url)) {
      await this.flush()
      const matrixType = type === 'record' ? 'audio' : type === 'img' ? 'image' : type
      await this.sendMedia(attrs.src || attrs.url, matrixType)
    } else if (type === 'quote') {
      this.reply = await this.bot.getMessage(this.channelId, attrs.id)
    } else if (type === 'message') {
      await this.flush()
      await this.render(children, true)
    } else {
      await this.render(children)
    }
  }
}
