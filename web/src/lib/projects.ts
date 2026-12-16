export interface Project {
  id: string;
  name: string;
  code: string | null;
  customer: { name: string; contact?: string | null; phone?: string | null; email?: string | null };
  address: string;
  gps: { lat: number; lng: number } | null;
  startDate: string | null;
  dueDate: string | null;
  description: string | null;
  budget: number | null;
  conditions: string | null;
  requirements: string | null;
  requiredMaterials: { name: string; qty: number; unit: string }[];
  managerId: string | null;
  managerName: string | null;
  status: 'planned' | 'active' | 'completed' | 'cancelled';
  deadline: 'neutral' | 'warning' | 'overdue' | 'done';
  daysLeft: number | null;
  completedAt: string | null;
  people?: number;
  openTasks?: number;
}

export interface ProjectDetail extends Project {
  assignments: Assignment[];
  taskCounts: Record<string, number>;
  fileCounts: Record<string, number>;
  canEdit: boolean;
  canAssign: boolean;
  canManageDocuments: boolean;
}

export interface Assignment {
  id: string;
  projectId: string;
  projectName?: string | null;
  userId: string;
  userName: string | null;
  from: string;
  to: string;
  note: string | null;
}

export interface Collision {
  kind: 'assignment' | 'leave';
  from: string;
  to: string;
  projectName?: string;
  leaveType?: string;
}

export const PROJECT_STATUS: Record<string, string> = { planned: 'Plánovaná', active: 'Probíhá', completed: 'Dokončená', cancelled: 'Zrušená' };
export const DEADLINE_LABEL: Record<string, string> = { neutral: 'V termínu', warning: 'Blíží se termín', overdue: 'Po termínu', done: 'Dokončeno' };
export const LEAVE_LABEL: Record<string, string> = { vacation: 'Dovolená', sick: 'Nemoc', doctor: 'Lékař', unpaid: 'Neplacené volno', other: 'Jiná nepřítomnost' };

export function deadlineText(p: Pick<Project, 'deadline' | 'daysLeft'>) {
  if (p.deadline === 'done') return 'Dokončeno';
  if (p.daysLeft == null) return 'Bez termínu';
  if (p.daysLeft < 0) return `${-p.daysLeft} d po termínu`;
  if (p.daysLeft === 0) return 'Termín dnes';
  return `zbývá ${p.daysLeft} d`;
}

export function collisionText(c: Collision) {
  const d = (x: string) => new Date(x).toLocaleDateString('cs-CZ', { timeZone: 'UTC' });
  return c.kind === 'leave' ? `${LEAVE_LABEL[c.leaveType ?? 'other']} ${d(c.from)} – ${d(c.to)}` : `${c.projectName ?? 'Jiná stavba'} ${d(c.from)} – ${d(c.to)}`;
}

/** yyyy-mm-dd v UTC (plán pracuje s celými dny v UTC). */
export function isoDay(d: Date) {
  return d.toISOString().slice(0, 10);
}
