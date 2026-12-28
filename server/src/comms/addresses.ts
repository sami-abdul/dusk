/** Whether a text is one address and nothing else. */
export const isAddress = (value: string) => value.length <= 320 && /^[^\s<>@,;"]+@[^\s<>@.,;"][^\s<>@,;"]*\.[^\s<>@,;"]+$/.test(value);

/**
 * The addresses of a field such as "Reply-To", in small letters. Each stands in the last brackets of its part, or is
 * the whole part. What a name or a quote says is never an address, or a sender could send private words elsewhere.
 */
export const addressesIn = (field: string): string[] =>
  field.replace(/"(?:\\.?|[^"\\])*(?:"|$)/gs, '"').split(',')
    .map((part) => (/<([^<>]*)>[^<>]*$/.exec(part)?.[1] ?? part).trim().toLowerCase()).filter(isAddress);
