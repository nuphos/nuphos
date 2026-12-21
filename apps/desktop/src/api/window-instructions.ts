import type {
  CreateInstructionInput,
  Instruction,
  InstructionListing,
  InstructionScope,
  UpdateInstructionInput,
} from '../types/instructions'

export type WindowInstructionsApi = {
  atlasListInstructions(teamId: string): Promise<InstructionListing>
  atlasCreateInstruction(teamId: string, input: CreateInstructionInput): Promise<Instruction>
  atlasUpdateInstruction(
    teamId: string,
    instructionId: string,
    input: UpdateInstructionInput,
  ): Promise<Instruction>
  atlasSetInstructionScope(
    teamId: string,
    scope: InstructionScope,
    enabled: boolean,
  ): Promise<InstructionListing>
  atlasDeleteInstruction(teamId: string, instructionId: string): Promise<void>
}
