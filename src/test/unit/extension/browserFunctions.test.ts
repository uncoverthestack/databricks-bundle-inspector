import { describe, expect, jest, test } from "@jest/globals";
import { Browser } from "../../e2e/suite/browser.js";

const browser = () => new Browser({ addEventListener() {} } as unknown as WebSocket);

describe("browser function arguments (#794)", () => {
  test("quotes, backslashes and code-like text travel as data, not function source", async () => {
    const client = browser();
    const value = `"'); globalThis.injected = true; // \\ \u2028 </script>`;
    const call = jest.spyOn(client, "call").mockResolvedValue({ result: { value } });
    const fn = "function(value) { return value; }";
    expect(await client.callFunction(fn, [value], "session", 42)).toBe(value);
    expect(call).toHaveBeenCalledWith("Runtime.callFunctionOn", {
      functionDeclaration: fn,
      arguments: [{ value }],
      executionContextId: 42,
      returnByValue: true,
      awaitPromise: true,
    }, "session");
  });

  test("exceptions are failures rather than missing values", async () => {
    const client = browser();
    jest.spyOn(client, "call").mockResolvedValue({ exceptionDetails: { text: "SyntaxError" } });
    await expect(client.callFunction("function() {", [], "session", 42)).rejects.toThrow("SyntaxError");
  });
});
