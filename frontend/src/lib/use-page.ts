import { useState } from "react";

interface PageResult {
  data: { items: readonly unknown[]; total: number } | undefined;
  isPlaceholderData: boolean;
}

/**
 * The offset of a paged list. It starts again when `list` names another list, and `settle` steps
 * back when the page that is shown is gone because its last rows were deleted.
 */
export function usePage(size: number, list = "") {
  const [page, setPage] = useState({ list, offset: 0 });
  const offset = page.list === list ? page.offset : 0;
  const setOffset = (next: number) => setPage({ list, offset: next });
  const settle = ({ data, isPlaceholderData }: PageResult) => {
    if (!data || isPlaceholderData || offset === 0 || data.items.length > 0) return;
    setOffset(Math.max(0, Math.ceil(data.total / size) - 1) * size);
  };
  return { offset, setOffset, settle };
}
