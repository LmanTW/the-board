/** A label that ends in the part worth reading, as a path does: it loses its start when it does not fit. */
export const fitStart = (text: string, max: number) => (text.length > max ? `…${text.slice(text.length - (max - 1))}` : text)
