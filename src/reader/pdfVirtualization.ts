export interface PdfPageSize {
  width: number;
  height: number;
}

export interface PdfPageLayout {
  tops: number[];
  heights: number[];
  totalHeight: number;
}

export interface PdfPageRange {
  first: number;
  last: number;
}

export const PDF_PAGE_GAP = 28;
export const PDF_SURFACE_PADDING = 36;

export function buildPdfPageLayout(
  sizes: Array<PdfPageSize | null>,
  fallback: PdfPageSize,
  scale: number,
  gap = PDF_PAGE_GAP,
  padding = PDF_SURFACE_PADDING
): PdfPageLayout {
  const tops: number[] = [];
  const heights: number[] = [];
  let top = padding;
  for (const size of sizes) {
    const height = Math.max(1, (size?.height || fallback.height) * scale);
    tops.push(top);
    heights.push(height);
    top += height + gap;
  }
  return {
    tops,
    heights,
    totalHeight: sizes.length ? top - gap + padding : padding * 2,
  };
}

export function visiblePdfPageRange(
  layout: PdfPageLayout,
  scrollTop: number,
  viewportHeight: number,
  pagesAbove = 2,
  pagesBelow = 3
): PdfPageRange {
  if (!layout.tops.length) return { first: 0, last: -1 };
  const top = Math.max(0, scrollTop);
  const bottom = top + Math.max(1, viewportHeight);
  let low = 0;
  let high = layout.tops.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (layout.tops[mid] + layout.heights[mid] < top) low = mid + 1;
    else high = mid;
  }
  const firstVisible = Math.min(layout.tops.length - 1, low);
  let lastVisible = firstVisible;
  while (
    lastVisible + 1 < layout.tops.length &&
    layout.tops[lastVisible + 1] < bottom
  ) {
    lastVisible += 1;
  }
  return {
    first: Math.max(0, firstVisible - pagesAbove),
    last: Math.min(layout.tops.length - 1, lastVisible + pagesBelow),
  };
}

/** Return the 1-based page with the largest vertical intersection in the viewport. */
export function mostVisiblePdfPage(
  layout: PdfPageLayout,
  scrollTop: number,
  viewportHeight: number
): number {
  if (!layout.tops.length) return 1;
  const top = Math.max(0, scrollTop);
  const bottom = top + Math.max(1, viewportHeight);
  let bestPage = 1;
  let bestVisible = -1;
  for (let index = 0; index < layout.tops.length; index += 1) {
    if (layout.tops[index] >= bottom) break;
    const visible = Math.max(
      0,
      Math.min(layout.tops[index] + layout.heights[index], bottom) -
        Math.max(layout.tops[index], top)
    );
    if (visible > bestVisible) {
      bestVisible = visible;
      bestPage = index + 1;
    }
  }
  return bestPage;
}
