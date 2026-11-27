/**
 * pdf-inspector OCR 外部运行时 pin（PDFium + ONNX Runtime + PP-OCRv6 Small 模型）。
 * 与 Rust 侧 oar-ocr-v0.7.0 manifest 对齐；哈希为发布时实测/官方 SHA256SUMS。
 * 上游发新版时同步更新此处 + 本地冒烟（win/mac）。
 */

export const INSPECTOR_OCR_REVISION = 'oar-ocr-v0.7.0'

export type InspectorOcrPlatform = 'win32-x64' | 'darwin-arm64' | 'linux-x64'

/** 主进程传入 process.platform/process.arch；渲染端无 Node，不直接读 process */
export function resolveInspectorPlatform(
  platform: string,
  arch: string,
): InspectorOcrPlatform | null {
  if (platform === 'win32' && arch === 'x64') return 'win32-x64'
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'linux' && arch === 'x64') return 'linux-x64'
  return null
}

export interface InspectorNativeLib {
  url: string
  sha256: string
  /** 落盘后的库文件名（用于本地检测与环境变量路径） */
  libFile: string
  /** 压缩包内实际库文件名（与 libFile 不同时指定，如 PyPI wheel 中的版本化文件名） */
  archiveLibFile?: string
}

/** Firecrawl PDFium native-v7988（SHA256 取官方 SHA256SUMS） */
export const INSPECTOR_PDFIUM: Record<InspectorOcrPlatform, InspectorNativeLib> = {
  'win32-x64': {
    url: 'https://github.com/firecrawl/pdfium-rs/releases/download/native-v7988/firecrawl-pdfium-win-x64.tgz',
    sha256: '6f398552d8021a89078f64466557251a204999177287b876be49877eb8750d50',
    libFile: 'pdfium.dll',
  },
  'darwin-arm64': {
    url: 'https://github.com/firecrawl/pdfium-rs/releases/download/native-v7988/firecrawl-pdfium-mac-arm64.tgz',
    sha256: '4168356c2e62ad5e79553e2e9162f5c99949759d90cb83876a50311f0c32b9b3',
    libFile: 'libpdfium.dylib',
  },
  'linux-x64': {
    url: 'https://github.com/firecrawl/pdfium-rs/releases/download/native-v7988/firecrawl-pdfium-linux-x64.tgz',
    sha256: '6248189e07bbc33cdeb31976c539a88614307c8a19f3276dbd018efbe5b4a2a2',
    libFile: 'libpdfium.so',
  },
}

/**
 * ONNX Runtime 1.27.0（官方 PyPI cp312 分平台 wheel，SHA256 取官方索引并实测核对）。
 * 注：microsoft/onnxruntime GitHub 仓库于 2026-11 离线返回 404，故改走官方 PyPI 分发包；
 * 三个 wheel 内的 C API 动态库均无 Python 运行时依赖。
 */
export const INSPECTOR_ORT: Record<InspectorOcrPlatform, InspectorNativeLib> = {
  'win32-x64': {
    url: 'https://files.pythonhosted.org/packages/4f/88/8ec9db1a4d126bb8b758992beb40d1249df171917d75f44a327eb5f20dda/onnxruntime-1.27.0-cp312-cp312-win_amd64.whl',
    sha256: '20c321cf187ba496e648acf6b4cf90b4d398b0d17c2a77fdaeba365b908cc1c1',
    libFile: 'onnxruntime.dll',
  },
  'darwin-arm64': {
    url: 'https://files.pythonhosted.org/packages/c3/b7/dd3a524ed93a820dff1af902d0412957ab12499953333e9daa01af5bc480/onnxruntime-1.27.0-cp312-cp312-macosx_14_0_arm64.whl',
    sha256: 'a14c2ce45312def86b77aea651f46565e45960cf5f0721bfdff449165086ab76',
    libFile: 'libonnxruntime.dylib',
    archiveLibFile: 'libonnxruntime.1.27.0.dylib',
  },
  'linux-x64': {
    url: 'https://files.pythonhosted.org/packages/26/81/24dd9b31b0fb912ee19ca53ac1c9764bfd79d58a2ccef564eb693be831a5/onnxruntime-1.27.0-cp312-cp312-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl',
    sha256: '7c65a7438632d55dfbc8a02ee60bd6cf7dd9d1ba05a43d4b851452f32338e194',
    libFile: 'libonnxruntime.so',
    archiveLibFile: 'libonnxruntime.so.1.27.0',
  },
}

export interface InspectorModelFile {
  url: string
  sha256: string
  size: number
  /** oar ModelStore 识别的文件名，原样存放 */
  file: string
}

/** PP-OCRv6 Small（oar-ocr-v0.7.0 manifest 原样搬运，与 Rust 侧校验一致） */
export const INSPECTOR_MODELS: InspectorModelFile[] = [
  {
    url: 'https://github.com/GreatV/oar-ocr/releases/download/v0.7.0/pp-ocrv6_small_det.onnx',
    sha256: 'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e',
    size: 9880512,
    file: 'pp-ocrv6_small_det.onnx',
  },
  {
    url: 'https://github.com/GreatV/oar-ocr/releases/download/v0.7.0/pp-ocrv6_small_rec.onnx',
    sha256: '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634',
    size: 21159378,
    file: 'pp-ocrv6_small_rec.onnx',
  },
  {
    url: 'https://github.com/GreatV/oar-ocr/releases/download/v0.7.0/ppocrv6_dict.txt',
    sha256: 'b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d',
    size: 74947,
    file: 'ppocrv6_dict.txt',
  },
]
