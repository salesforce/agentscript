[**AgentScript API**](../index.md)

---

# Interface: LspExtensionConfig

Defined in: [monaco/src/lsp-extension.ts:31](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L31)

## Properties

### dialectConfig?

> `optional` **dialectConfig?**: () => `string`

Defined in: [monaco/src/lsp-extension.ts:41](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L41)

Function to read dialect configuration

#### Returns

`string`

---

### documentPatterns?

> `optional` **documentPatterns?**: `string`[]

Defined in: [monaco/src/lsp-extension.ts:39](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L39)

Document glob patterns to match (e.g., ['**/*.agent'])

---

### gates?

> `optional` **gates?**: `Readonly`\<`Record`\<`string`, `boolean`\>\>

Defined in: [monaco/src/lsp-extension.ts:46](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L46)

Resolved feature gates (gate id → open), forwarded to the LSP server via
`initializationOptions.gates`. Gates absent from the map are closed.

---

### languageId?

> `optional` **languageId?**: `string`

Defined in: [monaco/src/lsp-extension.ts:35](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L35)

Language ID (default: 'agentscript')

---

### serverUrl

> **serverUrl**: `string`

Defined in: [monaco/src/lsp-extension.ts:33](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L33)

URL to the LSP server worker bundle

---

### version?

> `optional` **version?**: `string`

Defined in: [monaco/src/lsp-extension.ts:37](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L37)

Extension version
