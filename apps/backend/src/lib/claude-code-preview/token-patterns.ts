// The shapes of the tokens this backend signs, for finding them in runtime output.
import { atTokenStart } from '@/lib/secrets/token-start'

const SIGNED_TOKEN = String.raw`eyJ[\w-]*\.[\w-]+\.[\w-]+`
// `<subject>.<expiry>.<signature>`, where the signature has a fixed length.
const SKILLS_CLAIMS = String.raw`[\w-]+\.\d+\.[\w-]{43}`
// `first` finds a token in the text, `next` one right after another with nothing between them.
const tokenPatterns = (rest: string) => {
  const source = String.raw`nuphos-runtime-skills-v1\.(?:${SKILLS_CLAIMS}|${rest})|${SIGNED_TOKEN}`

  return { first: atTokenStart(new RegExp(source, 'gu')), next: new RegExp(source, 'uy') }
}

export const TOKENS = tokenPatterns(String.raw`[\w.-]+`)
// While text is still arriving, a shorter one at its end may be a token that goes on. A real
// one is about 150 characters, so a much longer run is not waited for.
export const ENDED_TOKENS = tokenPatterns(String.raw`[\w.-]{512,}|[\w.-]+(?=[^\w.-])`)
