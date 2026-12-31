[**AgentScript API**](../index.md)

---

# Interface: VscodeWrapper

Defined in: [monaco/src/lsp-extension.ts:17](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L17)

## Properties

### vscode?

> `optional` **vscode?**: `object`

Defined in: [monaco/src/lsp-extension.ts:24](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L24)

#### workspace?

> `optional` **workspace?**: `object`

##### workspace.getConfiguration()

> **getConfiguration**(`section`): `any`

###### Parameters

###### section

`string`

###### Returns

`any`

---

### vscodeApi

> **vscodeApi**: `object`

Defined in: [monaco/src/lsp-extension.ts:18](https://github.com/salesforce/agentscript/blob/main/packages/monaco/src/lsp-extension.ts#L18)

#### VSCodeLanguageClientBrowser

> **VSCodeLanguageClientBrowser**: `object`

##### VSCodeLanguageClientBrowser.BrowserMessageReader

> **BrowserMessageReader**: `any`

##### VSCodeLanguageClientBrowser.BrowserMessageWriter

> **BrowserMessageWriter**: `any`
