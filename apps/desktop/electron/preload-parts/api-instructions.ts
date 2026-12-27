import { ipcRenderer } from 'electron'

import type {
  CreateInstructionInput,
  InstructionScope,
  UpdateInstructionInput,
} from '../../src/types/instructions'

export const instructionsApi = {
  atlasListInstructions: (teamId: string) => ipcRenderer.invoke('atlas:listInstructions', teamId),
  atlasCreateInstruction: (teamId: string, input: CreateInstructionInput) =>
    ipcRenderer.invoke('atlas:createInstruction', teamId, input),
  atlasUpdateInstruction: (teamId: string, instructionId: string, input: UpdateInstructionInput) =>
    ipcRenderer.invoke('atlas:updateInstruction', teamId, instructionId, input),
  atlasSetInstructionScope: (teamId: string, scope: InstructionScope, enabled: boolean) =>
    ipcRenderer.invoke('atlas:setInstructionScope', teamId, scope, enabled),
  atlasDeleteInstruction: (teamId: string, instructionId: string) =>
    ipcRenderer.invoke('atlas:deleteInstruction', teamId, instructionId),
}
