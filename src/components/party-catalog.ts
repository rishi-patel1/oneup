import type { NoteRule, StructuralModifier } from '../game/engine';

export const PARTY_MODIFIERS: { id: StructuralModifier; name: string; icon: string; description: string }[] = [
  { id: 'standard', name: 'Classic grid', icon: '▦', description: 'The familiar segment rules, with your chosen notes challenge.' },
  { id: 'blackout', name: 'Blackout', icon: '■', description: 'Blocked cells stay empty and split horizontal and vertical segments.' },
  { id: 'parity', name: 'Odd / Even', icon: 'O·E', description: 'O cells contain odd numbers. E cells contain even numbers.' },
  { id: 'twins', name: 'Linked twins', icon: '=', description: 'Cells with the same T label must contain the same number.' },
  { id: 'consecutive', name: 'One apart', icon: '±1', description: 'Cells with the same C label have numbers that differ by exactly one.' },
  { id: 'forbidden', name: 'Forbidden number', icon: '≠', description: 'A crossed-out number cannot be entered in that cell.' },
  { id: 'rising', name: 'Rising path', icon: '↗', description: 'Numbers increase through each P path, following its numbered steps.' },
  { id: 'sums', name: 'Sum pairs', icon: 'Σ', description: 'Cells with the same S label add up to the total in the rule key.' },
];

export const NOTE_RULES: { id: NoteRule; name: string; description: string }[] = [
  { id: 'normal', name: 'Normal notes', description: 'Keep as many candidates as you like.' },
  { id: 'none', name: 'Pencil Down', description: 'Solve without pencil notes.' },
  { id: 'single', name: 'Single note', description: 'One candidate per cell. A new note replaces the old one.' },
];

export function modifierName(id: StructuralModifier | null | undefined) {
  return PARTY_MODIFIERS.find(modifier => modifier.id === id)?.name ?? 'Mystery challenge';
}
