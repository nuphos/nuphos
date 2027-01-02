import clsx from 'clsx'
import { AlertTriangle, ArrowUpRight, Box, Loader2, Users } from 'lucide-react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { t } from '../../i18n'

import {
  atVcpuLimit,
  changePlanText,
  date,
  money,
  planDetail,
  statusTone,
} from './billingPresentation'

import type { OpenBilling } from './billing'
import type { BoxRow } from './billingPresentation'
import type { BillingSummary, BoxPlan, BoxUsage } from '../../api/device-types'
import type { ReactNode } from 'react'

export const CARD =
  'flex flex-col gap-2.5 rounded-[10px] border border-white/[0.09] bg-surface-sunken p-5 text-[13px]'
export const LIST = 'divide-y divide-white/[0.09] rounded-lg border border-white/[0.09] text-[13px]'
export function Pill({
  tone,
  children,
}: {
  tone: 'success' | 'warning' | 'muted'
  children: string
}) {
  return (
    <span
      className={clsx(
        'rounded-full px-2 py-0.5 text-[11px] font-medium capitalize',
        tone === 'success' && 'bg-success/10 text-success',
        tone === 'warning' && 'bg-warning/10 text-warning',
        tone === 'muted' && 'bg-surface-sunken text-tertiary',
      )}
    >
      {children}
    </span>
  )
}
/** Opens Checkout for `vcpus`, or the portal; disabled with "Opening…" while any billing page is on its way. */
export function BillingButton({
  billing,
  vcpus,
  className,
  children,
}: {
  billing: OpenBilling
  vcpus?: number
  className?: string
  children: ReactNode
}) {
  return (
    <Button
      size="sm"
      className={className}
      disabled={billing.opening !== null}
      onClick={() => billing.open(vcpus)}
    >
      {billing.opening === (vcpus ?? 0) ? (
        <>
          <Loader2 size={13} className="animate-spin" />
          {t('Opening…')}
        </>
      ) : (
        <>
          {children}
          <ArrowUpRight size={13} />
        </>
      )}
    </Button>
  )
}
const askToUpgrade = (admin: string | null, plan: string) =>
  admin
    ? t('Pause one of your computers, or ask {name} to upgrade to {plan}.', { name: admin, plan })
    : t('Pause one of your computers, or ask a team administrator to upgrade to {plan}.', { plan })

/** Red once the plan is used up; amber while only the next computer doesn't fit. */
export function LimitCallout({
  plans,
  billing,
  isAdmin,
  usage,
  message,
  admin,
}: {
  /** Null until read: the team may or may not be on the largest plan. */
  plans: BoxPlan[] | null
  billing: OpenBilling
  isAdmin: boolean
  usage: BoxUsage
  message: string
  /** Who a member asks to upgrade; null until known. */
  admin: string | null
}) {
  const next = plans?.find(({ vcpus }) => vcpus > (usage.limitVcpus ?? 0))
  const canUpgrade = !plans || next !== undefined
  const atLimit = atVcpuLimit(usage.usedVcpus, usage.limitVcpus)

  return (
    <section
      className={clsx(
        'flex flex-col gap-2.5 rounded-[10px] border p-4 text-[13px]',
        atLimit
          ? 'border-status-danger/35 bg-status-danger/[0.08]'
          : 'border-warning/35 bg-warning/[0.08]',
      )}
    >
      <p
        className={clsx(
          'flex items-center gap-2 font-semibold',
          atLimit ? 'text-status-danger' : 'text-warning',
        )}
      >
        <AlertTriangle size={16} />
        {message}
      </p>
      <p className="text-secondary">
        {canUpgrade
          ? t(
              "Your running computers use {used} of {limit} vCPU. They keep running; starting or resuming a computer that doesn't fit is refused until you pause a computer or upgrade.",
              { used: usage.usedVcpus ?? '', limit: usage.limitVcpus ?? '' },
            )
          : t(
              "Your running computers use {used} of {limit} vCPU. They keep running; starting or resuming a computer that doesn't fit is refused until you pause a computer.",
              { used: usage.usedVcpus ?? '', limit: usage.limitVcpus ?? '' },
            )}
      </p>
      {canUpgrade &&
        (isAdmin && usage.billingUrl ? (
          <div className="flex items-center gap-3">
            <BillingButton billing={billing}>
              {next ? t('Upgrade to {plan}', { plan: next.name }) : t('Change plan')}
            </BillingButton>
            {next && (
              <span className="text-[12px] text-tertiary">
                {next.name} · {planDetail(next)}
              </span>
            )}
          </div>
        ) : (
          <p className="text-[12px] text-tertiary">
            {next ? askToUpgrade(admin, next.name) : changePlanText(admin)}
          </p>
        ))}
    </section>
  )
}

export function InUse({
  usage,
  rows,
  blocked,
}: {
  usage: BoxUsage
  rows: BoxRow[]
  blocked: boolean
}) {
  const used = usage.usedVcpus ?? 0
  const limit = usage.limitVcpus ?? 0
  const atLimit = atVcpuLimit(usage.usedVcpus, usage.limitVcpus)

  return (
    <>
      <div className="flex items-center justify-between text-[13px]">
        <h2 className="font-semibold text-main">{t('In use now')}</h2>
        <span className="text-tertiary">
          <span
            className={clsx(
              'font-semibold',
              atLimit && 'text-status-danger',
              !atLimit && (blocked ? 'text-warning' : 'text-main'),
            )}
          >
            {usage.usedVcpus ?? '—'}
          </span>{' '}
          {t('of {limit} vCPU running', { limit })}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-sunken">
        <div
          className={clsx(
            'h-full rounded-full',
            atLimit && 'bg-status-danger',
            !atLimit && (blocked ? 'bg-warning' : 'bg-action-primary'),
          )}
          style={{ width: `${String(Math.min(100, limit ? (used / limit) * 100 : 0))}%` }}
        />
      </div>
      {rows.length > 0 && (
        <ul className={LIST}>
          {rows.map((row) => (
            <li key={row.key} className="flex h-10 items-center gap-2.5 px-3.5">
              {row.teammates ? (
                <Users size={15} className="text-tertiary" />
              ) : (
                <Box size={15} className="text-secondary" />
              )}
              <span className={row.teammates ? 'text-secondary' : 'font-medium text-main'}>
                {row.name}
              </span>
              <span className="flex items-center gap-1.5 text-[12px] text-secondary">
                <span
                  className={clsx(
                    'h-1.5 w-1.5 rounded-full',
                    row.running ? 'bg-success' : 'bg-line-control',
                  )}
                />
                {row.running ? t('Running') : t('Paused · {n} vCPU when running', { n: row.vcpus })}
              </span>
              <span
                className={clsx('ml-auto', row.running ? 'font-medium text-main' : 'text-tertiary')}
              >
                {t('{n} vCPU', { n: row.running ? row.vcpus : 0 })}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[12px] text-tertiary">
        {t('Paused computers use no vCPU. {free} vCPU free.', { free: Math.max(0, limit - used) })}
      </p>
    </>
  )
}

/** The plans on sale, the team's current one marked; the portal changes it. */
export function PlansTable({ plans, current }: { plans: BoxPlan[]; current: number | null }) {
  return (
    <div className="overflow-hidden rounded-lg border border-white/[0.09] text-[13px]">
      <div className="flex px-3.5 py-2 text-[11px] font-medium text-tertiary">
        <span className="w-40">{t('Plan')}</span>
        <span className="flex-1">{t('Running vCPU')}</span>
        <span>{t('Price')}</span>
      </div>
      {plans.map(({ name, vcpus, usdPerMonth }) => (
        <div
          key={vcpus}
          className={clsx(
            'flex h-10 w-full items-center border-t border-white/[0.09] px-3.5',
            vcpus === current && 'bg-action-primary/[0.08]',
          )}
        >
          <span className="flex w-40 items-center gap-2">
            <span className="font-medium text-main">{name}</span>
            {vcpus === current && (
              <span className="rounded-full bg-state-selected px-2 py-0.5 text-[11px] text-primary">
                {t('Current')}
              </span>
            )}
          </span>
          <span className="flex-1 text-secondary">{t('Up to {n} vCPU', { n: vcpus })}</span>
          <span className="font-medium text-main">
            ${usdPerMonth}{' '}
            <span className="text-[12px] font-normal text-tertiary">{t('/ month')}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

export function Invoices({ invoices }: { invoices: BillingSummary['invoices'] }) {
  if (invoices.length === 0) return null

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[13px] font-semibold text-main">{t('Recent invoices')}</h2>
      <ul className={LIST}>
        {invoices.map(({ number, created, total, currency, status, url }) => (
          <li key={number ?? created} className="flex h-9 items-center gap-3 px-3.5">
            <span className="w-28 text-tertiary">{date(created)}</span>
            <span className="w-20 text-main">{money(total, currency)}</span>
            {status && <Pill tone={statusTone(status)}>{status}</Pill>}
            {url && (
              <button
                type="button"
                className="ml-auto flex items-center gap-1 text-secondary hover:text-main"
                onClick={() => void api.appOpenExternal(url)}
              >
                {t('View')}
                <ArrowUpRight size={13} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
