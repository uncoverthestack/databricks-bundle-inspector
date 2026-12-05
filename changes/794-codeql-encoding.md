Fixed

- Fixed report escaping and the encoding/text-extraction paths flagged by CodeQL ([#794](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/794)). Job documentation uses the shared Markdown/code-span escaping and Mermaid entities. Browser tests pass values as CDP arguments, and documentation checks extract text with an HTML parser.
