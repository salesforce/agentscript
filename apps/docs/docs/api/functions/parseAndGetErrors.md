[**AgentScript API**](../index.md)

---

# Function: parseAndGetErrors()

> **parseAndGetErrors**(`code`): `Promise`\<[`ParseError`](../interfaces/ParseError.md)[]\>

Defined in: [monaco/src/parser-api.ts:141](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/parser-api.ts#L141)

Parse AgentScript and extract syntax errors

## Parameters

### code

`string`

The AgentScript source code to parse

## Returns

`Promise`\<[`ParseError`](../interfaces/ParseError.md)[]\>

Array of syntax errors
