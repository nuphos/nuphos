// The names AWS's CLI, SDKs and STS JSON print a secret under, with or without `aws`,
// underscores or dashes. Streamed text is held back by the same names.
export const AWS_SECRET_NAMES = ['', 'aws', 'aws_', 'aws-'].flatMap((prefix) =>
  ['', '_', '-'].flatMap((joint) => [
    `${prefix}secret${joint}access${joint}key`,
    `${prefix}session${joint}token`,
  ]),
)
