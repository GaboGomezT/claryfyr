/**
 * Messages can carry model output and another process's stderr. Show control
 * characters (C0, DEL, C1) as text so they can't drive the terminal; keep
 * newlines and tabs.
 */
export const escapeControls = (text) =>
  String(text).replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

export const log = (message) => process.stderr.write(`claryfyr: ${escapeControls(message)}\n`);
