import type { Section } from './types'

/** Count unread tasks, independently of the temporary attention state of an open task. */
export function countUnreadTasks(sections: Section[]): number {
  return sections
    .flatMap((section) => (section.title === 'Tasks' ? section.items : []))
    .filter((item) => item.task && !item.bot && item.unread && item.dot !== 'waiting').length
}
