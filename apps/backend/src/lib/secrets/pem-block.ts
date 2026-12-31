/**
 * A whole private key block; PGP's label ends in `BLOCK`. The body stops at the next BEGIN line and
 * is capped well above an 8192-bit RSA key, so many unclosed BEGIN lines stay cheap.
 */
export const PEM_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:[^-]|-(?!----BEGIN )){0,16384}?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/dg
