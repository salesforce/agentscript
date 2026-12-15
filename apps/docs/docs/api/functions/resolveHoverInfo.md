[**AgentScript API**](../index.md)

---

# Function: resolveHoverInfo()

> **resolveHoverInfo**(`root`, `line`, `character`, `schema`): `HoverResult` \| `null`

Defined in: [monaco/src/schema-resolver.ts:63](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/schema-resolver.ts#L63)

Resolve hover info for a position in the CST.

## Parameters

### root

[`SerializedNode`](../interfaces/SerializedNode.md)

The serialized CST root node

### line

`number`

0-based line number

### character

`number`

0-based character offset

### schema

`Record`\<`string`, [`SchemaFieldInfo`](../interfaces/SchemaFieldInfo.md)\>

The root schema object

## Returns

`HoverResult` \| `null`

Hover info with metadata and range, or null
