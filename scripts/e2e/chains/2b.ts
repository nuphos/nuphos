// Temporary: only what the check needs.
import { chain } from '../chain.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'
import { submenuReopenScenario } from '../submenu-reopen-scenario.ts'

chain('2b', [...signInScenarios, submenuReopenScenario])
