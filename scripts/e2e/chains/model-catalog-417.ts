// Throwaway chain for #6331: sign in, make a Bot, then the 417-model scenario.
import { createBotScenario, finishBotSetupScenario } from '../bot-chat-scenarios.ts'
import { chain } from '../chain.ts'
import { signInScenarios } from '../sign-in-scenarios.ts'
import modelCatalog417 from '../channel/model-catalog-417.ts'

chain('model-catalog-417', [
  ...signInScenarios,
  createBotScenario,
  finishBotSetupScenario,
  modelCatalog417,
])
