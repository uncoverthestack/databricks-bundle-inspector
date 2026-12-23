/** `${resources.<type>.<key>.<setting>}`. `$${...}` is the CLI's escape for literal text, not a reference (#423). */
export const RESOURCE_REFERENCES = /(?<!\$)\$\{resources\.([^.}]+)\.([^.}]+)\.[^}]+\}/g;
