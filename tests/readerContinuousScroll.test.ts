import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPdfPageLayout,
  mostVisiblePdfPage,
  visiblePdfPageRange,
} from "../src/reader/pdfVirtualization.ts";

test("PDF page layout preserves per-page positions and total scroll height", () => {
  const layout = buildPdfPageLayout(
    [{ width: 600, height: 800 }, { width: 600, height: 1000 }, null],
    { width: 600, height: 800 },
    1
  );
  assert.equal(layout.tops[0], 36);
  assert.equal(layout.tops[1], 864);
  assert.equal(layout.heights[1], 1000);
  assert.equal(layout.tops[2], 1892);
  assert.equal(layout.totalHeight, 2728);
});

test("PDF visible range keeps two pages above and three below the viewport", () => {
  const layout = buildPdfPageLayout(
    Array.from({ length: 800 }, () => ({ width: 600, height: 800 })),
    { width: 600, height: 800 },
    1
  );
  assert.deepEqual(visiblePdfPageRange(layout, layout.tops[299] + 100, 300), {
    first: 297,
    last: 302,
  });
  assert.ok(layout.totalHeight > 800 * 800);
});

test("PDF current page is the page with the largest viewport intersection", () => {
  const layout = buildPdfPageLayout(
    Array.from({ length: 3 }, () => ({ width: 600, height: 800 })),
    { width: 600, height: 800 },
    1
  );
  assert.equal(mostVisiblePdfPage(layout, layout.tops[1] - 100, 500), 2);
  assert.equal(mostVisiblePdfPage(layout, layout.tops[2], 700), 3);
});
