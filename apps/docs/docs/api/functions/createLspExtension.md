[**AgentScript API**](../index.md)

---

# Function: createLspExtension()

> **createLspExtension**(`config`): `object`

Defined in: [monaco/src/lsp-extension.ts:67](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L67)

## Parameters

### config

[`LspExtensionConfig`](../interfaces/LspExtensionConfig.md)

## Returns

`object`

### activate

> **activate**: (`vscodeWrapper`) => `Promise`\<\{ `languageClientConfig`: \{ `clientOptions`: \{ `documentSelector`: (\{ `language`: `string`; `pattern`: `string`; `scheme`: `string`; \} \| \{ `language`: `string`; `scheme`: `string`; \})[]; `initializationOptions`: \{ `dialect`: `string`; `gates`: `Readonly`\<`Record`\<`string`, `boolean`\>\> \| `undefined`; \}; \}; `connection`: \{ `messageTransports`: \{ `reader`: `any`; `writer`: `any`; \}; `options`: \{ `$type`: `string`; `worker`: `any`; \}; \}; `languageId`: `string`; \}; \}\>

#### Parameters

##### vscodeWrapper

[`VscodeWrapper`](../interfaces/VscodeWrapper.md)

#### Returns

`Promise`\<\{ `languageClientConfig`: \{ `clientOptions`: \{ `documentSelector`: (\{ `language`: `string`; `pattern`: `string`; `scheme`: `string`; \} \| \{ `language`: `string`; `scheme`: `string`; \})[]; `initializationOptions`: \{ `dialect`: `string`; `gates`: `Readonly`\<`Record`\<`string`, `boolean`\>\> \| `undefined`; \}; \}; `connection`: \{ `messageTransports`: \{ `reader`: `any`; `writer`: `any`; \}; `options`: \{ `$type`: `string`; `worker`: `any`; \}; \}; `languageId`: `string`; \}; \}\>

### config

> **config**: [`ExtensionManifest`](../interfaces/ExtensionManifest.md) = `manifest`
