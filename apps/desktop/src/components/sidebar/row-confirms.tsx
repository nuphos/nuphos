import { useArchiveBotConfirm } from './archive-bot-confirm'
import { useGroupPhotoChange } from './group-photo-change'
import { useLeaveTaskConfirm } from './leave-task-confirm'

/** The questions a row's menu asks before acting, the pickers it opens, and their dialogs. */
export function useRowConfirms(teamId: string, archiveChat: (sessionId: string) => Promise<void>) {
  const archiveBot = useArchiveBotConfirm(archiveChat)
  const leaveTask = useLeaveTaskConfirm(teamId)
  const groupPhoto = useGroupPhotoChange(teamId)

  return {
    menuProps: {
      confirmArchiveBot: archiveBot.confirm,
      confirmLeaveTask: leaveTask.confirm,
      changeGroupPhoto: groupPhoto.change,
    },
    dialogs: (
      <>
        {archiveBot.dialog}
        {leaveTask.dialog}
        {groupPhoto.dialog}
      </>
    ),
  }
}
