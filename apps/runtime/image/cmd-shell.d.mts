export function cmdShell(
  file: string,
  args?: readonly string[],
): { file: string; args: string[]; shell: boolean }
