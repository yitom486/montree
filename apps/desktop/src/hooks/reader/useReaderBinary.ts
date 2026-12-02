import { useBinaryDocumentOpen, type BinaryDocumentOpenState } from '@/hooks/reader/useBinaryDocumentOpen'

export function useReaderBinary(filePath?: string): BinaryDocumentOpenState {
  return useBinaryDocumentOpen(filePath)
}
