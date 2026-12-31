import { PlanillaLoading } from '../_components/planilla-skeleton'
import { AccountSkeleton } from './_components/account-skeleton'

export default function SupplierAccountsLoading() {
  return (
    <PlanillaLoading label="Cargando la cuenta corriente…">
      <AccountSkeleton />
    </PlanillaLoading>
  )
}
