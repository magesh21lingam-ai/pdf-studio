/**
 * Compute the 1-based page numbers visible in the current viewer spread.
 *
 * @param {number} pageNum
 * @param {number} numPages
 * @param {'single' | 'book'} viewMode
 * @param {boolean} showCoverPage
 * @returns {number[]}
 */
export function getVisibleSpread(
  pageNum,
  numPages,
  viewMode = 'single',
  showCoverPage = true,
) {
  if (!Number.isFinite(numPages) || numPages < 1) {
    return []
  }

  const total = Math.trunc(numPages)
  const safePage = Math.min(Math.max(Math.trunc(pageNum) || 1, 1), total)

  if (viewMode !== 'book') {
    return [safePage]
  }

  if (showCoverPage) {
    if (safePage === 1) {
      return [1]
    }
    if (safePage % 2 === 0) {
      return safePage + 1 <= total ? [safePage, safePage + 1] : [safePage]
    }
    return [safePage - 1, safePage]
  }

  if (safePage % 2 === 1) {
    return safePage + 1 <= total ? [safePage, safePage + 1] : [safePage]
  }
  return [safePage - 1, safePage]
}

/**
 * Compute the target page number when stepping backward one spread.
 *
 * @param {number[]} spread
 * @returns {number}
 */
export function getPrevSpreadPage(spread) {
  if (!Array.isArray(spread) || spread.length === 0) {
    return 1
  }
  return Math.max(1, spread[0] - 1)
}

/**
 * Compute the target page number when stepping forward one spread.
 *
 * @param {number[]} spread
 * @param {number} numPages
 * @returns {number}
 */
export function getNextSpreadPage(spread, numPages) {
  if (!Array.isArray(spread) || spread.length === 0 || numPages < 1) {
    return 1
  }
  return Math.min(Math.trunc(numPages), spread[spread.length - 1] + 1)
}
