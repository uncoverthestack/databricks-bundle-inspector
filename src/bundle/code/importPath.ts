/** Code that changes where Python looks for modules, or adds one by hand. */
const CHANGES_IMPORT_PATH = /\bsys\s*\.\s*(?:path|modules|meta_path|path_hooks)\b|\bfrom\s+sys\s+import\b|\badd(?:PyFile|Artifacts?|sitedir)\b|\bPYTHONPATH\b|\bchdir\b|%cd\b/;

/** Whether a file's modules may come from another place than the ones Python looks in by default. */
export function changesImportPath(text: string): boolean {
  return CHANGES_IMPORT_PATH.test(text);
}
