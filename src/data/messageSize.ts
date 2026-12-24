// How much a message about to be sent takes in the model's context, in rough tokens. The server
// decides with it whether room is made before the message goes in (server/agents.ts, roomBefore), and
// the Agents app says so on its send button before you press it (src/apps/agentsRoom.ts): one formula.
import { PDF_LIMITS } from './pdfLimits.ts'

/** Characters of text (its files' included), pictures, and page pictures of PDFs that go along to a model that can see. */
export type MessageSize = { chars: number; pictures: number; pages: number }
export const NO_MESSAGE: MessageSize = { chars: 0, pictures: 0, pages: 0 }

type File = { kind: string; text?: string; pdf?: { pictures: unknown[] } }
export const messageSize = (text: string, files: readonly File[]): MessageSize => ({
  chars: text.length + files.reduce((n, f) => n + (f.text?.length ?? 0), 0),
  pictures: files.filter((f) => f.kind === 'image').length,
  pages: Math.min(PDF_LIMITS.inline, files.reduce((n, f) => n + (f.kind === 'text' ? (f.pdf?.pictures.length ?? 0) : 0), 0)),
})

/** About 4 characters a token, a picture about 800. */
export const incomingTokens = (s: MessageSize, vision: boolean) => Math.ceil(s.chars / 4) + (s.pictures + (vision ? s.pages : 0)) * 800
