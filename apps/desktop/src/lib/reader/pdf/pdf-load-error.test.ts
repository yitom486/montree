import { describe, expect, it } from 'vitest'
import {
  classifyPdfOpenError,
  classifyPdfReadError,
  isPdfPasswordError,
  PDF_PASSWORD_INCORRECT,
  PDF_PASSWORD_NEED,
  resolvePdfViewerPhase,
} from '@/lib/reader/pdf/pdf-load-error'

describe('classifyPdfReadError', () => {
  it('优先使用错误对象上的 message', () => {
    expect(classifyPdfReadError({ code: 'FILE_READ_ERROR', message: '文件不存在' })).toEqual({
      kind: 'read',
      message: '文件不存在',
    })
  })

  it('无 message 时给出默认文案', () => {
    expect(classifyPdfReadError(undefined).message).toBe('无法读取该 PDF 文件')
  })
})

describe('classifyPdfOpenError', () => {
  it('将需要密码的 PasswordException 归为密码输入', () => {
    const error = { name: 'PasswordException', code: PDF_PASSWORD_NEED, message: 'No password given' }
    expect(classifyPdfOpenError(error)).toEqual({
      kind: 'password-needed',
      message: '请输入密码后打开。',
    })
  })

  it('将密码错误的 PasswordException 归为重新输入', () => {
    const error = { name: 'PasswordException', code: PDF_PASSWORD_INCORRECT, message: 'Incorrect Password' }
    expect(classifyPdfOpenError(error, { hadPassword: true })).toEqual({
      kind: 'password-incorrect',
      message: '密码不正确，请重新输入。',
    })
  })

  it('仅有 PasswordException 名称且已提交过密码时视为密码错误', () => {
    expect(classifyPdfOpenError({ name: 'PasswordException' }, { hadPassword: true }).kind).toBe(
      'password-incorrect',
    )
  })

  it('损坏或非 PDF 给出解析失败文案', () => {
    const error = new Error('Invalid PDF structure.')
    error.name = 'InvalidPDFException'
    expect(classifyPdfOpenError(error)).toEqual({
      kind: 'parse',
      message: '无法解析该 PDF，文件可能已损坏或不是有效的 PDF。',
    })
  })

  it('其它打开失败保留原始 message', () => {
    expect(classifyPdfOpenError(new Error('worker failed'))).toEqual({
      kind: 'parse',
      message: 'worker failed',
    })
  })
})

describe('resolvePdfViewerPhase', () => {
  it('读盘中显示加载', () => {
    expect(
      resolvePdfViewerPhase({
        isBinaryLoading: true,
        hasDocument: false,
        loadError: { kind: 'read', message: '文件不存在' },
      }),
    ).toBe('loading')
  })

  it('读盘或解析失败显示错误页', () => {
    expect(
      resolvePdfViewerPhase({
        isBinaryLoading: false,
        hasDocument: false,
        loadError: { kind: 'parse', message: 'PDF 加载失败' },
      }),
    ).toBe('error')
  })

  it('加密文档显示密码框而不是转圈', () => {
    const error = { kind: 'password-needed' as const, message: '请输入密码后打开。' }
    expect(isPdfPasswordError(error)).toBe(true)
    expect(
      resolvePdfViewerPhase({
        isBinaryLoading: false,
        hasDocument: false,
        loadError: error,
      }),
    ).toBe('password')
  })

  it('尚无文档且没有错误时继续显示加载', () => {
    expect(
      resolvePdfViewerPhase({
        isBinaryLoading: false,
        hasDocument: false,
        loadError: null,
      }),
    ).toBe('loading')
  })

  it('文档已打开时进入正文', () => {
    expect(
      resolvePdfViewerPhase({
        isBinaryLoading: false,
        hasDocument: true,
        loadError: null,
      }),
    ).toBe('ready')
  })
})
