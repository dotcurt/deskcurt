/**
 * Electron wraps a rejected invoke as
 * `Error invoking remote method '<channel>': Error: <message>`. Only the
 * message is meant for the user; this drops the wrapper.
 */
export function ipcErrorMessage(channel: string, message: string): string {
  return message.replace(new RegExp(`^Error invoking remote method '${channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}': (?:[A-Za-z]*Error: )?`), '')
}
