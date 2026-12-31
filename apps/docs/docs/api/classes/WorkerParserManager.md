[**AgentScript API**](../index.md)

---

# Class: WorkerParserManager

Defined in: [monaco/src/worker-parser.ts:59](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L59)

## Constructors

### Constructor

> **new WorkerParserManager**(): `WorkerParserManager`

#### Returns

`WorkerParserManager`

## Methods

### clearCrashCache()

> **clearCrashCache**(): `void`

Defined in: [monaco/src/worker-parser.ts:317](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L317)

Clear the crash cooldown (e.g., to force retry)

#### Returns

`void`

---

### getErrors()

> **getErrors**(`code`): `Promise`\<[`ErrorResult`](../interfaces/ErrorResult.md)\>

Defined in: [monaco/src/worker-parser.ts:484](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L484)

Get parse errors

#### Parameters

##### code

`string`

#### Returns

`Promise`\<[`ErrorResult`](../interfaces/ErrorResult.md)\>

---

### highlight()

> **highlight**(`code`): `Promise`\<[`HighlightResult`](../interfaces/HighlightResult.md)\>

Defined in: [monaco/src/worker-parser.ts:415](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L415)

Get syntax highlighting captures

#### Parameters

##### code

`string`

#### Returns

`Promise`\<[`HighlightResult`](../interfaces/HighlightResult.md)\>

---

### initialize()

> **initialize**(): `Promise`\<`void`\>

Defined in: [monaco/src/worker-parser.ts:90](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L90)

Initialize the worker

#### Returns

`Promise`\<`void`\>

---

### isReady()

> **isReady**(): `boolean`

Defined in: [monaco/src/worker-parser.ts:79](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L79)

Check if the worker is initialized

#### Returns

`boolean`

---

### parse()

> **parse**(`code`): `Promise`\<[`ParseResult`](../interfaces/ParseResult.md)\>

Defined in: [monaco/src/worker-parser.ts:339](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L339)

Parse AgentScript code
Uses versioning to skip stale requests - no blocking queue

#### Parameters

##### code

`string`

#### Returns

`Promise`\<[`ParseResult`](../interfaces/ParseResult.md)\>

---

### restart()

> **restart**(): `Promise`\<`boolean`\>

Defined in: [monaco/src/worker-parser.ts:233](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L233)

Restart the worker after a crash

#### Returns

`Promise`\<`boolean`\>

---

### terminate()

> **terminate**(): `void`

Defined in: [monaco/src/worker-parser.ts:553](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/worker-parser.ts#L553)

Terminate the worker

#### Returns

`void`
