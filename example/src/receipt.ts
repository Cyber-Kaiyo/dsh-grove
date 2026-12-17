export function receiptLabel(totalCents: number) {
  return 'Total ' + (totalCents / 100).toFixed(2)
}
