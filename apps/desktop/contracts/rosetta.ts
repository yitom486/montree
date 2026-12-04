import type { RosettaBookInfo } from '@montree/contracts'

export interface RosettaBookInfoWithCheckpoint extends RosettaBookInfo {
  pendingImport?: { donePages: number; totalPages: number }
}
