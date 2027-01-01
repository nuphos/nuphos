// Tells whoever is at this computer that a Custom ACP was added to it from another device.

import { Notification } from 'electron'

import { t } from '../i18n.ts'

export function announceCustomAgent(): void {
  if (!Notification.isSupported()) return
  new Notification({
    title: t('A Custom ACP was added to this computer'),
    body: t(
      'It was added from another of your devices. You can remove it in Nuphos on this computer.',
    ),
  }).show()
}
