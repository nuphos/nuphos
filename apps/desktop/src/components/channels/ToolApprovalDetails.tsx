import { t } from '../../i18n'
import { CodeSection } from '../agent/panel/CommandTerminalView'

/** What a tool approval asks about: why the agent runs the call, and what it was given, in full as the Task panel shows it. */
export function ToolApprovalDetails({
  description,
  input,
}: {
  description?: string
  input?: unknown
}) {
  if (!description && input === undefined) return null

  return (
    <div className="mt-2 flex flex-col gap-2">
      {description && <p className="break-words text-[13px] text-secondary">{description}</p>}
      {input !== undefined && <CodeSection label={t('Input')} value={input} />}
    </div>
  )
}
