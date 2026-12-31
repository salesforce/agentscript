[**AgentScript API**](../index.md)

---

# Function: parseAgentScript()

> **parseAgentScript**(`code`): `Promise`\<[`SerializedNode`](../interfaces/SerializedNode.md) \| `null`\>

Defined in: [monaco/src/parser-api.ts:91](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/parser-api.ts#L91)

Parse AgentScript source code

## Parameters

### code

`string`

The AgentScript source code to parse

## Returns

`Promise`\<[`SerializedNode`](../interfaces/SerializedNode.md) \| `null`\>

The serialized parse tree root node, or null if parsing fails
