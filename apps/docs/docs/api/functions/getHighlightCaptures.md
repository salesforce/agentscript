[**AgentScript API**](../index.md)

---

# Function: getHighlightCaptures()

> **getHighlightCaptures**(`code`): `Promise`\<[`HighlightCapture`](../interfaces/HighlightCapture.md)[]\>

Defined in: [monaco/src/parser-api.ts:116](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/parser-api.ts#L116)

Get syntax highlighting captures for AgentScript code

## Parameters

### code

`string`

The AgentScript source code

## Returns

`Promise`\<[`HighlightCapture`](../interfaces/HighlightCapture.md)[]\>

Array of highlight captures, or empty array if parsing fails
