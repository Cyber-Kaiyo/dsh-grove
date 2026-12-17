Birch 审阅报告

src/cart.ts：`line_total` 的命名不符合约定；建议将其重命名为 `lineTotal`，并显式标注返回类型 `number`。
src/receipt.ts：`receiptLabel` 没有显式标注返回类型；建议补上 `: string`。

共同约定：导出的函数都应使用 camelCase 命名，并显式标注返回类型。
