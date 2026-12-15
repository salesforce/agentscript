[**AgentScript API**](../index.md)

---

# Function: registerAgentScriptLanguage()

> **registerAgentScriptLanguage**(`options?`): `Promise`\<`void`\>

Defined in: [monaco/src/monaco-agentscript.ts:333](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/monaco-agentscript.ts#L333)

@agentscript/monaco

Monaco Editor integration for AgentScript with syntax highlighting.

Parsing runs in a Web Worker using @agentscript/parser-javascript to keep
the main thread responsive.

## Parameters

### options?

#### schema?

`Record`\<`string`, [`SchemaFieldInfo`](../interfaces/SchemaFieldInfo.md)\>

## Returns

`Promise`\<`void`\>
