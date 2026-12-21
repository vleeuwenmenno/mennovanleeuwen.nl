// The caps on a PDF attached in Agents (README → Agents → "PDF attachments"), shared by the
// browser that reads it (data/pdfRead.ts) and the server that checks and stores it
// (server/agentPdf.ts). In the server image (Dockerfile).

export const PDF_LIMITS = {
  /** Pages whose text is read */
  maxPages: 300,
  /** Pages pictured, at most */
  maxPictures: 30,
  /** All of a PDF's page pictures together, in base64 characters (about 4.5 MB of JPEG) */
  pictureBudget: 6_000_000,
  /** One page picture, in bytes */
  maxPicture: 900 * 1024,
  /** The picture's longer side, in pixels */
  longSide: 1400,
  quality: 0.8,
  /** An image smaller than this share of the page (a logo, a bullet, a rule) does not count */
  minImageShare: 0.04,
  /** Fewer letters than this on a page is no text to speak of (a page number, a stray mark) */
  minText: 20,
  /** A page with this many vector paths is a drawing (a chart, a diagram) even with text */
  drawingPaths: 400,
  /** Without text, a page with fewer paths than this and no image is blank */
  blankPaths: 8,
  /** Page pictures of one message that go to a vision model with it, on every turn; the rest on demand (view_attachment) */
  inline: 4,
  /** Page pictures transcribed at once for a model that cannot see */
  transcribeAtOnce: 3,
}
