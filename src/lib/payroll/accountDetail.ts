/** Splits the Salary Sheet's one-line "Name 12345678 12-34-56" cash account into its parts. */
export function splitAccountDetail(detail: string) {
  const sortCode = /\b\d{2}[- ]?\d{2}[- ]?\d{2}\b(?!\d)/.exec(detail)?.[0] ?? "";
  const rest = detail.replace(sortCode, " ");
  const accountNumber = /\b\d{6,10}\b/.exec(rest)?.[0] ?? "";
  // Whatever is left is the name and any reference, e.g. "Ali (friend's account)".
  const accountHolderName = rest
    .replace(accountNumber, " ")
    .replace(/[|,\s]+/g, " ")
    .trim();
  return { accountHolderName, accountNumber, sortCode };
}
