// Removes anything from an error message that could be what someone said or typed: messages
// sometimes echo the data that broke them. Pure, so it can be unit-tested.

/** Error text with quoted parts, email addresses and phone-like numbers removed, capped at 300 characters. */
export function scrub(message: string): string {
  return message
    .replace(/"[^"]*"|`[^`]*`|“[^”]*”|(?<![A-Za-z])'[^']*'/g, '"…"')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '<email>')
    .replace(/\+?\d[\d\s-]{7,}\d/g, '<number>')
    .slice(0, 300);
}
