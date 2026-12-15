import { File, FileQuestion, Lock, RefreshCw, WifiOff } from 'lucide-react'

import { SessionLinkLabel } from '../components/agent/SessionLinkLabel'
import { EmptyState } from '../components/EmptyState'
import { Button } from '../components/ui/button'
import { t } from '../i18n'

import type { LucideIcon } from 'lucide-react'

const NON_RETRYABLE_CODES = new Set([
  'forbidden_path',
  'invalid_path',
  'runtime_mismatch',
  'not_found',
  'file_not_found',
  'not_a_file',
  'not_a_directory',
])

/** Deterministic policy, path, and missing-file rejections will not succeed on retry. */
export function isRetryableRuntimeFileError(errorCode?: string): boolean {
  return !errorCode || !NON_RETRYABLE_CODES.has(errorCode)
}

/** Shows a project-relative path inside /workspace, or the basename alone for other paths. */
export function displayFileLabel(filePath: string): string | null {
  const trimmed = filePath.replace(/\/+$/, '')

  if (!trimmed || trimmed === '/workspace') return null
  if (trimmed.startsWith('/workspace/')) return trimmed.slice('/workspace/'.length)

  return trimmed.split('/').filter(Boolean).at(-1) ?? null
}

function describeError(
  errorCode: string | undefined,
  isDirectory: boolean,
): { icon: LucideIcon; title: string; message: string; retryable: boolean } {
  if (
    errorCode === 'forbidden_path' ||
    errorCode === 'invalid_path' ||
    errorCode === 'runtime_mismatch'
  ) {
    return {
      icon: Lock,
      title: t("You can't open this file here"),
      message: t(
        "It's outside what this Task or Bot is allowed to share. Ask it to attach a copy, then open the new link.",
      ),
      retryable: false,
    }
  }
  if (errorCode === 'not_found' || errorCode === 'file_not_found') {
    return {
      icon: FileQuestion,
      title: t('This file is gone'),
      message: t('It was moved or deleted on the computer.'),
      retryable: false,
    }
  }
  if (errorCode === 'not_a_file' || errorCode === 'not_a_directory') {
    return {
      icon: File,
      title: t('Nothing to preview here'),
      message:
        errorCode === 'not_a_file'
          ? t('This item is a folder, not a file.')
          : t('This item is a file, not a folder.'),
      retryable: false,
    }
  }

  return {
    icon: WifiOff,
    title: t("Can't reach the computer"),
    message: isDirectory
      ? t("Couldn't load this folder. Check that the computer is online, then try again.")
      : t("Check that it's online, then try again."),
    retryable: true,
  }
}

/** A preview failure belongs to its file and source, not to unrelated chats. */
export function RuntimeFilesError({
  teamId,
  errorCode,
  filePath,
  isDirectory = false,
  source,
  onRetry,
  onOpenConversation,
}: {
  teamId: string
  error: string
  errorCode?: string
  filePath: string
  isDirectory?: boolean
  source: { label: string; sessionId: string } | null
  onRetry: () => void
  onOpenConversation: (sessionId: string) => void
}) {
  const { icon, title, message, retryable } = describeError(errorCode, isDirectory)
  const fileLabel = displayFileLabel(filePath)
  const sourceButton = source ? (
    <Button
      variant={retryable ? 'ghost' : 'primary'}
      size="sm"
      className="max-w-full"
      onClick={() => onOpenConversation(source.sessionId)}
    >
      <SessionLinkLabel teamId={teamId} sessionId={source.sessionId} />
    </Button>
  ) : undefined

  return (
    <EmptyState
      icon={icon}
      title={title}
      description={
        <>
          <p>{message}</p>
          {fileLabel && (
            <p className="mt-2">
              <span className="inline-block max-w-full truncate rounded bg-state-selected px-2 py-0.5 font-mono text-[12px] text-secondary">
                {fileLabel}
              </span>
            </p>
          )}
        </>
      }
      primaryAction={
        retryable ? { label: t('Try again'), icon: RefreshCw, onClick: onRetry } : undefined
      }
      actions={sourceButton}
    />
  )
}
