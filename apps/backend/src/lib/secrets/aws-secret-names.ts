// The names AWS's CLI, SDKs and STS JSON print a secret under, with or without `aws`,
// underscores or dashes. Streamed text is held back by the same names.
export const AWS_SECRET_NAMES = ['', 'aws', 'aws_', 'aws-'].flatMap((prefix) =>
  ['', '_', '-'].flatMap((joint) => [
    `${prefix}secret${joint}access${joint}key`,
    `${prefix}session${joint}token`,
  ]),
)

/** Where such a name may begin: also after `_`, as in `R2_SECRET_ACCESS_KEY`, not inside a word. */
export const AWS_SECRET_BOUNDARY = '(?<![A-Za-z0-9])'

// Any number of backslashes may precede a quote, as in JSON encoded again.
const QUOTE = String.raw`\\*["']?`

/**
 * What may stand between a name and its value: `=` or `:`, a space (`--secret-access-key …`), or
 * the `value` field of a pair, in JSON or YAML.
 */
export const AWS_SECRET_JOINT = String.raw`${QUOTE}(?:(?:[\s,]+${QUOTE}value${QUOTE})?\s*[=:]|[ \t])\s*${QUOTE}`

/** As much of it as has arrived. */
export const AWS_SECRET_JOINT_SO_FAR = String.raw`${QUOTE}(?:\s*[=:]\s*${QUOTE}|(?:[\s,]+(?:${QUOTE}v(?:a(?:l(?:u(?:e${QUOTE}\s*)?)?)?)?)?)?)`
