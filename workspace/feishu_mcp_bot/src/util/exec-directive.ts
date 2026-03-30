export function parseCodexExecDirective(
  text: string
): { mode: 'cmd' | 'powershell'; command: string; note: string } | null {
  const noteMarkerPattern = /^(NOTE|bridge_note|\u8BF4\u660E|\u89E3\u91CA)\s*[:\uFF1A]\s*/i;
  const normalized = text.replace(/\r/g, '');
  const lines = normalized.split('\n');
  if (lines.length === 0) return null;

  const first = lines[0].trim();
  let mode: 'cmd' | 'powershell' | null = null;
  let firstCommandLine = '';

  if (first.toUpperCase().startsWith('EXECUTE_POWERSHELL:')) {
    mode = 'powershell';
    firstCommandLine = first.slice('EXECUTE_POWERSHELL:'.length).trim();
  } else if (first.toUpperCase().startsWith('EXECUTE_CMD:')) {
    mode = 'cmd';
    firstCommandLine = first.slice('EXECUTE_CMD:'.length).trim();
  }

  if (!mode) return null;

  const rest = lines.slice(1);
  const commandLines: string[] = [];
  let noteLines: string[] = [];

  if (firstCommandLine) {
    commandLines.push(firstCommandLine);
  }

  if (rest[0]?.trim().startsWith('```')) {
    let closed = false;
    for (let i = 1; i < rest.length; i++) {
      const line = rest[i];
      if (line.trim().startsWith('```')) {
        noteLines = rest.slice(i + 1);
        closed = true;
        break;
      }
      commandLines.push(line);
    }
    if (!closed) {
      noteLines = [];
    }
  } else {
    for (const rawLine of rest) {
      const trimmed = rawLine.trim();
      const isNoteMarker = noteMarkerPattern.test(trimmed);
      if (isNoteMarker) {
        noteLines.push(rawLine.replace(noteMarkerPattern, ''));
        continue;
      }
      if (noteLines.length > 0) {
        noteLines.push(rawLine);
      } else if (trimmed !== '' || commandLines.length > 0) {
        commandLines.push(rawLine);
      }
    }
  }

  const command = commandLines.join('\n').trim();
  if (!command) return null;
  const note = noteLines
    .join('\n')
    .trim()
    .replace(noteMarkerPattern, '');

  return {
    mode,
    command,
    note,
  };
}
