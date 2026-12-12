import { MatrixBot } from './bot'
import * as Matrix from './types'

declare module '@satorijs/core' {
  interface Session {
      matrix: Matrix.Internal & Matrix.ClientEvent
  }
}

export * from './bot'
export * from './message'
export * from './types'
export * from './utils'
export type { VirtualAuthor } from './virtual-user'

export default MatrixBot
