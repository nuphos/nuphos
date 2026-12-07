import { t } from '../../i18n'

import { Field } from './shared'

import type { BindState } from './use-bind-state'

export function TeableForm({ st }: { st: BindState }) {
  const {
    teableLabel,
    setTeableLabel,
    teableToken,
    setTeableToken,
    teableBaseUrl,
    setTeableBaseUrl,
  } = st

  return (
    <>
      <Field label={t('Label')} hint={t('A friendly name to identify this Teable account.')}>
        <input
          type="text"
          value={teableLabel}
          onChange={(e) => setTeableLabel(e.target.value)}
          placeholder="Acme Teable"
          className="w-full h-9 px-2.5 rounded-md bg-surface-sunken border border-line-control focus:border-line-focus outline-none text-[12.5px] font-mono placeholder:text-tertiary text-main"
        />
      </Field>
      <Field
        label={t('Personal access token')}
        hint={t(
          'Create a Read-only personal access token in Teable under Settings > Developer tools > Personal access tokens, limited to the spaces your Bots need. Encrypted before storage.',
        )}
      >
        <input
          type="password"
          value={teableToken}
          onChange={(e) => setTeableToken(e.target.value)}
          placeholder={t('Teable personal access token')}
          className="w-full h-9 px-2.5 rounded-md bg-surface-sunken border border-line-control focus:border-line-focus outline-none text-[12.5px] font-mono placeholder:text-tertiary text-main"
        />
      </Field>
      <Field
        label={t('Base URL (optional)')}
        hint={t('Leave empty for Teable Cloud, set it for self-hosted.')}
      >
        <input
          type="url"
          value={teableBaseUrl}
          onChange={(e) => setTeableBaseUrl(e.target.value)}
          placeholder="https://app.teable.ai/api"
          className="w-full h-9 px-2.5 rounded-md bg-surface-sunken border border-line-control focus:border-line-focus outline-none text-[12.5px] font-mono placeholder:text-tertiary text-main"
        />
      </Field>
    </>
  )
}
