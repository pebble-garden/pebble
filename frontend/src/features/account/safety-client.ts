import { z } from 'zod'
import { MAX_PAGE_SIZE } from '../../../../shared/api'
import { BlockListSchema, BlockStateSchema, type Block } from '../../../../shared/blocks'
import { ReportReceiptSchema, type SubmitReport } from '../../../../shared/reports'
import { authorizedRequest } from '../../auth/authorizedRequest'

const blockPath = (userId: string) => `/api/blocks/${encodeURIComponent(userId)}`
const blocksPage = (cursor: string | null, signal?: AbortSignal) =>
  authorizedRequest(`/api/blocks?limit=${MAX_PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, BlockListSchema, { signal })

// Blocks and reports. Every call rejects with `ApiRequestError`.
export const safetyClient = {
  /** Everyone the user has blocked, most recent first. Reads the list page by page to its end. */
  async blocks(signal?: AbortSignal) {
    const blocks: Block[] = []
    let cursor: string | null = null
    do {
      const page = await blocksPage(cursor, signal)
      blocks.push(...page.items)
      cursor = page.nextCursor
    } while (cursor)
    return blocks
  },
  /** Whether the user has blocked this person. It never tells whether that person has blocked the user. */
  blockState: (userId: string, signal?: AbortSignal) => authorizedRequest(blockPath(userId), BlockStateSchema, { signal }),
  block: (userId: string) => authorizedRequest(blockPath(userId), BlockStateSchema, { method: 'PUT' }),
  /** Succeeds when the person is not blocked, too. */
  unblock: (userId: string) => authorizedRequest(blockPath(userId), z.null(), { method: 'DELETE' }),
  /**
   * Sends a report. Sending the same report again under the same `requestId` is safe: it gets
   * the first receipt back. `report_limit` (429) means the user has sent too many for now.
   */
  report: (report: SubmitReport) => authorizedRequest('/api/reports', ReportReceiptSchema, { body: report }),
  /** The receipt of a report the user sent; `not_found` (404) when none arrived under that id. */
  receipt: (requestId: string) => authorizedRequest(`/api/reports/${encodeURIComponent(requestId)}`, ReportReceiptSchema),
}
