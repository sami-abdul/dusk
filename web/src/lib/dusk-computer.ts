/** Whether this page is open on the computer Dusk runs on. */
export function onDuskComputer(hostname: string | undefined = globalThis.window?.location?.hostname): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname ?? '');
}
