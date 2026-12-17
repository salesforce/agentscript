[**AgentScript API**](../index.md)

---

# Interface: ParseError

Defined in: [monaco/src/parser-worker.ts:52](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/parser-worker.ts#L52)

## Properties

### data?

> `optional` **data?**: `object`

Defined in: [monaco/src/parser-worker.ts:60](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/parser-worker.ts#L60)

Additional diagnostic data for tooling

#### context?

> `optional` **context?**: `string`

What construct was being parsed (parent node type)

#### found?

> `optional` **found?**: `string`

What was found instead

---

### message

> **message**: `string`

Defined in: [monaco/src/parser-worker.ts:57](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/parser-worker.ts#L57)

---

### range

> **range**: `object`

Defined in: [monaco/src/parser-worker.ts:53](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/parser-worker.ts#L53)

#### end

> **end**: `object`

##### end.character

> **character**: `number`

##### end.line

> **line**: `number`

#### start

> **start**: `object`

##### start.character

> **character**: `number`

##### start.line

> **line**: `number`

---

### source

> **source**: `string`

Defined in: [monaco/src/parser-worker.ts:58](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/parser-worker.ts#L58)
