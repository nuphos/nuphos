import { MAX_PEM_CHARS } from './arriving-pem.ts'

/**
 * A whole private key block; PGP's label ends in `BLOCK`. The body stops at the next BEGIN line and
 * has a limit, so many unclosed BEGIN lines stay cheap.
 */
export const PEM_BLOCK = new RegExp(
  String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:[^-]|-(?!----BEGIN )){0,${MAX_PEM_CHARS}}?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----`,
  'dg',
)
