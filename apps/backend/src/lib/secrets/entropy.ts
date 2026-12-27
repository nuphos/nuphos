/** Shannon entropy in bits per character. */
export function shannonEntropy(text: string): number {
  if (text.length === 0) return 0
  const freq = new Map<string, number>()

  for (const ch of text) freq.set(ch, (freq.get(ch) ?? 0) + 1)
  let entropy = 0

  for (const count of freq.values()) {
    const p = count / text.length

    entropy -= p * Math.log2(p)
  }

  return entropy
}
