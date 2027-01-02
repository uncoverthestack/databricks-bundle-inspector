import os, http.server
assert os.environ.get("WH"), "WH is not set"
http.server.ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("DATABRICKS_APP_PORT", "8000"))), http.server.SimpleHTTPRequestHandler).serve_forever()
