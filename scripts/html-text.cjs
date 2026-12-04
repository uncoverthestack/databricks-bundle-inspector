const { Parser } = require("htmlparser2");

/** Extract plain text for documentation checks. This is not an HTML-output sanitizer. */
function htmlText(html, { lineBreaks = false } = {}) {
  const chunks = [];
  let hidden = 0;
  const parser = new Parser({
    onopentag(name) {
      if (name === "script" || name === "style") hidden++;
      else if (!hidden && lineBreaks && name === "br") chunks.push("\n");
    },
    ontext(text) {
      if (!hidden) chunks.push(text);
    },
    onclosetag(name) {
      if ((name === "script" || name === "style") && hidden) hidden--;
    },
  }, { decodeEntities: true });
  parser.end(html);
  return chunks.join("").replaceAll("\u00a0", " ");
}
module.exports = { htmlText };
