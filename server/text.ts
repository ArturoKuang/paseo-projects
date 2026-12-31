/** The first line of a reply that says something, without Markdown marks. */
export function summaryOf(text: string): string {
  const lines = text.split("\n");
  // A heading says little on its own, so it is the summary only when there is nothing else.
  const body = lines.filter((l) => !/^\s*(#|```|\|)/.test(l) && l.trim());
  const line = (body.length > 0 ? body : lines)
    // An underscore inside a name such as thread_list stays.
    .map((l) => l.replace(/^[#>*\-\s]+|[*`]|(?<!\w)_+|_+(?!\w)/g, "").trim())
    .find((l) => l.length > 0);
  return (line ?? "").slice(0, 200);
}
