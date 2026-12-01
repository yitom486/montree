import type { RosettaBookInfo } from '@yitom/contracts'

export interface RosettaBookInfoWithCheckpoint extends RosettaBookInfo {
  pendingImport?: { donePages: number; totalPages: number }
}
