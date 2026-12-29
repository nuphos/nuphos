#!/usr/bin/env node
// A signed-out `codex` whose device sign-in prints a nine-character code, as OpenAI's can be, and
// waits for an approval that never comes.
const args = process.argv.slice(2)

if (args.includes('--version')) console.log('codex-cli 0.167.0')
else if (args.includes('--device-auth')) {
  console.log('Open https://auth.openai.com/codex/device in your browser')
  console.log('Enter this one-time code (expires in 15 minutes)\n   WXYZ-MW8QG\n')
  setInterval(() => {}, 60_000)
} else {
  console.log('Not logged in')
  process.exit(1)
}
