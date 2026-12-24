/** A line from `whatsapp-words.ts`. Two stars around a word mark what to press or look for. */
export function Words({ children }: { children: string }) {
  return children.split('**').map((part, at) => (at % 2 ? <strong key={at}>{part}</strong> : part));
}
